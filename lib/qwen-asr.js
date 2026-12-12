import { QWEN_ASR_ENGINE, validateCloudWav } from './cloud-asr.js'

/**
 * 千问AI平台（platform.qianwenai.com）的 Qwen-ASR：默认走 Qwen-Audio-ASR
 * 的 DashScope 同步接口。
 *
 * Why this engine exists next to the OpenAI-compatible `http-api`: the Qwen
 * non-realtime ASR API accepts **instant hotwords** as part of the recognition
 * request (`parameters.vocabulary`), so the plugin's existing hotword list —
 * names confirmed on screen, per-video spellings — can steer the transcription.
 * A generic `/audio/transcriptions` endpoint has no such field.
 *
 * The request follows the documented "DashScope synchronous" shape:
 *
 *   POST {baseUrl}/services/aigc/multimodal-generation/generation
 *   { model, input: { messages: [{ role: 'user', content: [
 *       { type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,…' } } ] }] },
 *     parameters: { format: 'wav', sample_rate: 16000,
 *                   vocabulary: { '名字': 4, … } } }
 *
 * The base URL is configurable because the platform may move the MaaS host; the
 * documented default is `https://maas.qianwenaiapi.com/api/v1`.
 */

export { QWEN_ASR_ENGINE }

export const QWEN_ASR_DEFAULT_MODEL = 'qwen-audio-3.1-asr-flash'
export const QWEN_ASR_DEFAULT_BASE_URL = 'https://maas.qianwenaiapi.com/api/v1'
export const QWEN_ASR_KEY_ENV = 'DASHSCOPE_API_KEY'
export const QWEN_ASR_DEFAULT_TIMEOUT_MS = 12_000
/** The Qwen docs recommend starting at weight 4 for normal hotwords. */
export const QWEN_HOTWORD_WEIGHT = 4
/** Per-request instant-hotword cap from the Qwen docs. */
export const QWEN_HOTWORD_LIMIT = 50
/** Same character rule the Qwen console states for one hotword entry. */
const HOTWORD_MAX_CHARS = 15

/** A normalised base URL, or an error explaining what is wrong. */
export function normalizeQwenBaseUrl(value) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  if (text === '') throw new Error('千问云 ASR 地址不能为空。')
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error('千问云 ASR 地址不是合法 URL：' + text.slice(0, 120))
  }
  if (url.protocol !== 'https:') throw new Error('千问云 ASR 只接受 https 地址。')
  return text.replace(/\/+$/, '')
}

/**
 * Turn the plugin's hotword strings into Qwen's instant-hotword map.
 *
 * Rules come from the Qwen docs: a real word, at most 15 characters, weight
 * 1–5 (4 is the documented starting point), at most 50 entries per request.
 * Invalid or duplicate entries are dropped silently — a bad hotword must never
 * fail the transcription.
 *
 * @param {Iterable<string>} words
 * @returns {Record<string, number>}
 */
export function buildQwenVocabulary(words = []) {
  const vocabulary = {}
  for (const raw of Array.isArray(words) ? words : []) {
    const word = String(raw === undefined || raw === null ? '' : raw).trim()
    if (word === '' || [...word].length > HOTWORD_MAX_CHARS || Object.prototype.hasOwnProperty.call(vocabulary, word)) continue
    vocabulary[word] = QWEN_HOTWORD_WEIGHT
    if (Object.keys(vocabulary).length >= QWEN_HOTWORD_LIMIT) break
  }
  return vocabulary
}

function qwenKeyHelp() {
  return '千问云 ASR 需要千问AI平台 API Key：请在 platform.qianwenai.com 控制台获取后保存到 DSH 凭据库，或设置 DASHSCOPE_API_KEY 环境变量。'
}

/** The DSH credential reference (POSIX-style name) that holds this key. */
export const QWEN_ASR_CREDENTIAL_REF = 'DASHSCOPE_API_KEY'

function credentialsOf(ctx) {
  try {
    return ctx && typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  } catch {
    return undefined
  }
}

/**
 * Presence facts for the settings page: never the value. `source` is the DSH
 * provider's layer id: `file` (saved into the credential store), `env`,
 * `project-env`, `user-env`, or empty while unconfigured.
 */
export async function qwenCredentialState(ctx) {
  const credentials = credentialsOf(ctx)
  if (!credentials || typeof credentials.describe !== 'function') {
    return { configured: false, stored: false, writable: false, source: '', masked: '' }
  }
  try {
    const info = await credentials.describe(QWEN_ASR_CREDENTIAL_REF)
    const source = typeof info?.source === 'string' ? info.source : ''
    return {
      configured: info?.configured === true,
      stored: source === 'file',
      writable: info?.writable === true,
      source,
      masked: typeof info?.masked === 'string' ? info.masked : '',
    }
  } catch {
    return { configured: false, stored: false, writable: false, source: '', masked: '' }
  }
}

/**
 * Store the key in the DSH credential store (the provider-managed layer that
 * outranks environment fallbacks). The settings page never writes it into the
 * plugin configuration.
 */
export async function storeQwenCloudKey(ctx, value) {
  const key = String(value === undefined || value === null ? '' : value).trim()
  if (key === '') throw new Error('API Key 不能为空。')
  const credentials = credentialsOf(ctx)
  if (!credentials || typeof credentials.set !== 'function') {
    throw new Error('当前 DSH 没有可写的凭据库：请先在 DSH 设置里启用凭据存储。')
  }
  await credentials.set(QWEN_ASR_CREDENTIAL_REF, key)
}

/** Remove the stored key; an environment fallback may apply again afterwards. */
export async function clearQwenCloudKey(ctx) {
  const credentials = credentialsOf(ctx)
  if (!credentials || typeof credentials.unset !== 'function') {
    throw new Error('当前 DSH 没有可写的凭据库：无法清除已保存的 Key。')
  }
  await credentials.unset(QWEN_ASR_CREDENTIAL_REF)
}

/**
 * Resolve the key. Precedence follows the credential store's own doctrine: a
 * key saved into the DSH credential store (`source: 'file'`) wins, then the
 * legacy plaintext config value (kept readable for profiles saved before the
 * store existed), then the store's environment fallbacks.
 */
async function resolveQwenKey(ctx, apiKey, keyEnv) {
  const ref = String(keyEnv || '').trim() || QWEN_ASR_KEY_ENV
  const credentials = credentialsOf(ctx)
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const info = typeof credentials.describe === 'function' ? await credentials.describe(ref) : undefined
      if (info?.source === 'file') {
        const hit = await credentials.resolve(ref)
        const stored = typeof hit?.value === 'string' ? hit.value.trim() : ''
        if (stored !== '') return stored
      }
    } catch {
      /* fall through to the legacy value and environment */
    }
  }
  const typed = String(apiKey === undefined || apiKey === null ? '' : apiKey).trim()
  if (typed !== '') return typed
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const hit = await credentials.resolve(ref)
      const value = typeof hit?.value === 'string' ? hit.value.trim() : ''
      if (value !== '') return value
    } catch {
      /* fall through to the environment */
    }
  }
  const value = String(process.env[ref] || '').trim()
  if (value === '') throw new Error(qwenKeyHelp())
  return value
}

/**
 * Metadata-only readiness probe (no audio uploaded): a stored/credential/env
 * key or the legacy plaintext value all count.
 */
export async function hasQwenCloudKey(ctx, apiKey = '', keyEnv = QWEN_ASR_KEY_ENV) {
  if (String(apiKey === undefined || apiKey === null ? '' : apiKey).trim() !== '') return true
  const ref = String(keyEnv || '').trim() || QWEN_ASR_KEY_ENV
  const credentials = credentialsOf(ctx)
  if (credentials && typeof credentials.describe === 'function') {
    try {
      const described = await credentials.describe(ref)
      if (described?.configured === true) return true
    } catch {
      /* fall through */
    }
  }
  return String(process.env[ref] || '').trim() !== ''
}

function extractQwenText(payload) {
  // 千问AI平台 Qwen-Audio-ASR sync shape: output.text (current accumulated text)
  if (typeof payload?.output?.text === 'string' && payload.output.text.trim() !== '') {
    return payload.output.text.trim()
  }
  // Alibaba Bailian / legacy DashScope shape: output.choices[].message.content[{text}]
  const dash = payload?.output?.choices?.[0]?.message?.content
  if (Array.isArray(dash)) {
    return dash.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('').trim()
  }
  if (typeof dash === 'string') return dash.trim()
  // OpenAI-compatible shape: choices[].message.content (string)
  const openai = payload?.choices?.[0]?.message?.content
  if (typeof openai === 'string') return openai.trim()
  return ''
}

/**
 * One utterance through the Qwen ASR synchronous API.
 *
 * @param {object} ctx plugin context (only used for DSH credentials)
 * @param {string} base64 canonical sidecar WAV (PCM16 mono 16 kHz)
 * @param {object} options
 * @param {string} [options.baseUrl] DashScope API base (https)
 * @param {string} [options.model] e.g. qwen-audio-3.1-asr-flash
 * @param {string} [options.apiKey] key typed on the settings page (wins)
 * @param {string} [options.keyEnv] fallback env/credential name (default DASHSCOPE_API_KEY)
 * @param {Record<string, number>} [options.vocabulary] instant hotwords
 * @param {AbortSignal} [options.signal]
 * @param {Function} [options.fetchImpl] test seam
 * @returns {Promise<{text: string, ms: number}>}
 */
export async function transcribeWithQwen(ctx, base64, {
  baseUrl = QWEN_ASR_DEFAULT_BASE_URL,
  model = QWEN_ASR_DEFAULT_MODEL,
  apiKey = '',
  keyEnv = QWEN_ASR_KEY_ENV,
  vocabulary = null,
  signal,
  fetchImpl = globalThis.fetch,
  timeoutMs = QWEN_ASR_DEFAULT_TIMEOUT_MS,
} = {}) {
  const wav = validateCloudWav(base64)
  const url = normalizeQwenBaseUrl(baseUrl) + '/services/aigc/multimodal-generation/generation'
  const name = String(model || '').trim() || QWEN_ASR_DEFAULT_MODEL
  const key = await resolveQwenKey(ctx, apiKey, keyEnv)
  const started = performance.now()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new DOMException('Qwen ASR timed out', 'TimeoutError')), Math.max(1, timeoutMs))
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const parameters = { format: 'wav', sample_rate: 16000 }
  const entries = vocabulary && typeof vocabulary === 'object' ? Object.entries(vocabulary) : []
  if (entries.length > 0) parameters.vocabulary = Object.fromEntries(entries)
  let response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      signal: requestSignal,
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        'X-DashScope-SSE': 'disable',
      },
      body: JSON.stringify({
        model: name,
        input: {
          messages: [{
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,' + wav.toString('base64') } }],
          }],
        },
        parameters,
      }),
    })
  } finally {
    clearTimeout(timeout)
  }
  if (!response || !response.ok) {
    const status = response ? response.status : 0
    const detail = status === 401 || status === 403 ? '请检查阿里云百炼 API Key。'
      : status === 402 ? '请检查阿里云百炼账户余额。'
      : status === 429 ? '请求过多，稍后再试。' : ''
    throw Object.assign(new Error(`千问云 ASR 返回 HTTP ${status || '?'}。${detail}`), { status })
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('千问云 ASR 返回了无效 JSON。')
  }
  if (payload && payload.error) {
    const message = typeof payload.error === 'string' ? payload.error : (payload.error.message || payload.error.code || '')
    throw new Error('千问云 ASR 报错：' + String(message).slice(0, 120))
  }
  if (payload && typeof payload.code === 'string' && payload.code !== '' && !extractQwenText(payload)) {
    throw new Error('千问云 ASR 报错：' + (String(payload.message || payload.code)).slice(0, 120))
  }
  const text = extractQwenText(payload)
  if (text === '') throw new Error('千问云 ASR 返回了空转写。')
  return { text, ms: Math.round(performance.now() - started) }
}
