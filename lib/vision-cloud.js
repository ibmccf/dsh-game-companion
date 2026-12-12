/**
 * OpenAI-compatible cloud vision client for the action-caption branch.
 *
 * Hard rules (dev plan section 4.2, cloud constraints):
 *   - Only ever sends the already-composited strip image (<= 2 MB), never a raw
 *     frame, a full screen or a full window.
 *   - Refuses to send without explicit consent, and refuses screen-mode captures
 *     without a crop unless the player explicitly allowed uncropped strips.
 *   - The API key is never stored in profile config: it is read from the named
 *     environment variable (or a Host credential resolver), mirroring asrApiKeyEnv.
 *   - https only, fixed /chat/completions path, response byte cap, no streaming,
 *     no retries: a 429/timeout is classified and dropped, never resent.
 *
 * This module returns the model's raw content string; JSON extraction and field
 * validation live with the caller (action-caption), which owns the prompt.
 *
 * @module dsh-game-companion/lib/vision-cloud
 */

export const CLOUD_MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const CLOUD_MAX_RESPONSE_BYTES = 256 * 1024

const KEY_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

/** Normalise the flat actionCaptionCloud* settings. */
export function cloudSettings(raw = {}) {
  const keyEnv = typeof raw.actionCaptionCloudKeyEnv === 'string' ? raw.actionCaptionCloudKeyEnv.trim() : ''
  return {
    url: typeof raw.actionCaptionCloudUrl === 'string' ? raw.actionCaptionCloudUrl.trim() : '',
    model: typeof raw.actionCaptionCloudModel === 'string' ? raw.actionCaptionCloudModel.trim() : '',
    keyEnv: KEY_ENV_NAME.test(keyEnv) ? keyEnv : '',
    timeoutMs: clampInt(raw.actionCaptionCloudTimeoutMs, 15000, 1000, 60000),
    consent: raw.actionCaptionCloudConsent === true,
    allowUncropped: raw.actionCaptionCloudAllowUncropped === true,
  }
}

/**
 * Resolve the request endpoint from the configured base URL.
 * Only https, no credentials/query/fragment, final path ends with the fixed
 * /chat/completions suffix (added when the base omits it). Returns null when unusable.
 */
export function cloudEndpoint(url) {
  if (typeof url !== 'string' || url.trim() === '') return null
  let parsed
  try { parsed = new URL(url.trim()) } catch { return null }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
  let path = parsed.pathname.replace(/\/+$/, '')
  if (!path.endsWith('/chat/completions')) path += '/chat/completions'
  return parsed.origin + path
}

/**
 * Extract the first JSON object from model text: direct parse first, then one
 * repair pass (strip code fences, take the outermost {...} span).
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const unfenced = text.replace(/```(?:json)?/gi, '')
  const candidates = [text.trim(), unfenced.trim()]
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start !== -1 && end > start) candidates.push(unfenced.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* try the next repair candidate */ }
  }
  return null
}

async function readBoundedBody(response) {
  if (typeof response?.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > CLOUD_MAX_RESPONSE_BYTES) return { tooLarge: true }
    return { text: new TextDecoder().decode(buffer) }
  }
  if (typeof response?.text === 'function') {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > CLOUD_MAX_RESPONSE_BYTES) return { tooLarge: true }
    return { text }
  }
  return { tooLarge: true }
}

function fail(status) { return { ok: false, status } }

/**
 * @param {object} [options]
 * @param {Function} [options.fetchImpl]
 * @param {object} [options.env]
 * @param {Function} [options.resolveKey] Host credential resolver override
 * @param {Function} [options.logger] receives {status, bytes, usage?} only, never the request body
 */
export function createVisionCloud(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const env = options.env ?? process.env
  const resolveKey = typeof options.resolveKey === 'function' ? options.resolveKey : null
  const logger = typeof options.logger === 'function' ? options.logger : () => {}

  /**
   * Describe one composited strip. input: {imageBase64, bytes, prompt, signal,
   * capture:{captureMode, hasCaptureRect}, settings} where settings is a
   * cloudSettings()-shaped object (defaults: nothing configured, no consent).
   */
  async function describeStrip(input = {}) {
    const cfg = { ...cloudSettings({}), ...(input.settings ?? {}) }
    // Consent and crop gates run BEFORE any config/network work so a refused
    // send is refused even against a broken endpoint (zero outbound bytes).
    if (cfg.consent !== true) return fail('refused:consent')
    const capture = input.capture ?? {}
    if (capture.captureMode === 'screen' && capture.hasCaptureRect !== true && cfg.allowUncropped !== true) {
      return fail('refused:no-crop')
    }
    const endpoint = cloudEndpoint(cfg.url)
    const model = typeof cfg.model === 'string' ? cfg.model.trim() : ''
    let key = ''
    if (resolveKey !== null && cfg.keyEnv) {
      try { key = String(await resolveKey(cfg.keyEnv) ?? '').trim() } catch { key = '' }
    }
    if (!key && cfg.keyEnv) key = String(env?.[cfg.keyEnv] ?? '').trim()
    if (!endpoint || !model || !cfg.keyEnv || !key) return fail('unavailable:cloud-config')
    const imageBase64 = typeof input.imageBase64 === 'string' ? input.imageBase64 : ''
    if (!imageBase64) return fail('skipped:parse')
    const approxBytes = Number.isFinite(input.bytes) ? input.bytes : Math.floor(imageBase64.length * 3 / 4)
    if (approxBytes > CLOUD_MAX_IMAGE_BYTES) return fail('skipped:too-large')

    const timeoutMs = clampInt(cfg.timeoutMs, 15000, 1000, 60000)
    const signals = []
    if (input.signal) signals.push(input.signal)
    if (typeof AbortSignal?.timeout === 'function') signals.push(AbortSignal.timeout(timeoutMs))
    const signal = signals.length === 0 ? undefined
      : signals.length === 1 ? signals[0]
      : (typeof AbortSignal?.any === 'function' ? AbortSignal.any(signals) : signals[0])

    let response
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 160,
          stream: false,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: String(input.prompt ?? '') },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,' + imageBase64 } },
            ],
          }],
        }),
      })
    } catch (error) {
      const aborted = input.signal?.aborted === true
      const status = aborted ? 'skipped:aborted' : 'skipped:network'
      try { logger({ status, bytes: approxBytes }) } catch { /* logging must not break the caller */ }
      return fail(status)
    }
    const statusCode = Number(response?.status ?? 0)
    if (statusCode === 401 || statusCode === 403) {
      try { logger({ status: 'unavailable:cloud-auth', bytes: approxBytes, httpStatus: statusCode }) } catch { /* ignore */ }
      return fail('unavailable:cloud-auth')
    }
    if (!response?.ok) {
      try { logger({ status: 'skipped:network', bytes: approxBytes, httpStatus: statusCode }) } catch { /* ignore */ }
      return fail('skipped:network')
    }
    let body
    try { body = await readBoundedBody(response) } catch { return fail('skipped:network') }
    if (body.tooLarge) return fail('skipped:parse')
    let json
    try { json = JSON.parse(body.text) } catch { return fail('skipped:parse') }
    const message = json?.choices?.[0]?.message?.content
    const content = typeof message === 'string'
      ? message
      : Array.isArray(message)
        ? message.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
        : ''
    if (!content.trim()) return fail('skipped:parse')
    const usage = json?.usage && typeof json.usage === 'object' ? json.usage : undefined
    try { logger({ status: 'ok', bytes: approxBytes, ...(usage ? { usage } : {}) }) } catch { /* ignore */ }
    return { ok: true, content, bytes: approxBytes, ...(usage ? { usage } : {}) }
  }

  return { describeStrip }
}

export default createVisionCloud
