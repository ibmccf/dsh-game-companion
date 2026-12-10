const API_ORIGIN = 'https://api.deepseek.com'
const KEY_REF = 'DEEPSEEK_API_KEY'
const ALLOWED_PATHS = new Set(['/v1/tools/asr', '/chat/completions'])
const MAX_RESPONSE_BYTES = 256 * 1024
export const DEEPSEEK_KEY_HELP = '请在 DSH「设置 → 模型 → DeepSeek」配置官方 API Key（DEEPSEEK_API_KEY）。'

export async function hasDeepSeekCloudKey(ctx) {
  try {
    return (await ctx.get('credentials')?.describe(KEY_REF))?.configured === true
  } catch {
    return false
  }
}

async function readJson(response) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('DeepSeek 未返回响应内容。')
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) throw new Error('DeepSeek 响应超过大小限制。')
      text += decoder.decode(value, { stream: true })
    }
    try {
      return JSON.parse(text + decoder.decode())
    } catch {
      throw new Error('DeepSeek 返回了无效 JSON。')
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Official endpoints only. Resolve the saved key inside the Host for each request. */
export async function deepSeekRequest(ctx, path, { body, signal, json = false, fetchImpl = globalThis.fetch }) {
  if (!ALLOWED_PATHS.has(path)) throw new Error('不允许的 DeepSeek API 路径。')
  signal?.throwIfAborted()
  let hit
  try {
    hit = await ctx.get('credentials')?.resolve(KEY_REF)
  } catch {
    throw new Error('无法从 DSH 凭据服务读取 DeepSeek API Key。')
  }
  signal?.throwIfAborted()
  const key = typeof hit?.value === 'string' ? hit.value.trim() : ''
  if (!key || /[^\x21-\x7e]/u.test(key)) throw new Error(DEEPSEEK_KEY_HELP)
  let response
  try {
    response = await fetchImpl(API_ORIGIN + path, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(body) : body,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Error('无法连接 DeepSeek 官方 API。')
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    const detail = response.status === 401 || response.status === 403 ? '请检查官方 API Key。'
      : response.status === 402 ? '请检查 API 账户余额。'
      : response.status === 429 ? '请求过多，稍后再试。' : ''
    throw Object.assign(new Error(`DeepSeek API HTTP ${response.status}。${detail}`), { status: response.status })
  }
  return readJson(response)
}
