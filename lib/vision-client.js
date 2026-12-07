/**
 * The small VLM as an optional capability behind a gate.
 *
 * Why a gate: one caption costs seconds of a local GPU and a frame the player may
 * already have scrolled past. The watcher samples every 1.5 s, so an ungated call
 * would turn watching the screen into a stream of guesses. The gate therefore
 * answers one question - is this moment worth a look - and every refusal carries a
 * reason instead of disappearing: a companion that went quiet on purpose must stay
 * distinguishable from a broken one.
 *
 * Why normalization runs before the switch is trusted: enabled true with an empty
 * model looks like a working feature while every request would fail. Normalizing
 * turns that half-configuration off and names it (missing-model), so no call site
 * has to remember which combinations are meaningful.
 *
 * Everything here is pure: no file reads, no timers, no fetch. The HTTP call
 * belongs to index.js so this module stays testable in a single process.
 *
 * @module dsh-game-companion/lib/vision-client
 */

/**
 * Defaults, and the values the normalizer returns to when a setting is unusable.
 *
 * maxPer10Min 6 is a spending guard, not a quality target: six looks in ten
 * minutes resolves a puzzle beat and is few enough that the player never feels
 * narrated at. timeoutMs 4000 keeps one slow frame from stalling the sampler;
 * beyond it the caption is skipped, not retried.
 */
export const VISION_DEFAULTS = Object.freeze({
  enabled: false,
  model: '',
  maxPer10Min: 6,
  timeoutMs: 4000,
  port: 8768,
})

/** The only three moments worth spending a caption on. */
export const VISION_TRIGGERS = Object.freeze(['clue-scan', 'no-text-change', 'player-ask'])

/** A frame older than this is no longer "the screen"; captioning it would guess. */
export const MAX_FRAME_AGE_MS = 8000

/** Width of the sliding window maxPer10Min counts calls in. */
export const BUDGET_WINDOW_MS = 10 * 60 * 1000

/**
 * Read one boolean switch.
 *
 * A settings form can hand back 'true' or 'on' rather than a boolean, and a string
 * that is not one of those must stay false: this is the one place where a typo may
 * not turn a GPU on.
 *
 * @param {unknown} value raw config value
 * @returns {boolean}
 */
function toEnabled(value) {
  if (value === true) return true
  if (value === false || value === undefined || value === null) return false
  if (typeof value !== 'string') return false
  const text = value.trim().toLowerCase()
  return text === 'true' || text === '1' || text === 'on' || text === 'yes'
}

/**
 * Read one numeric setting, or its default plus a warning.
 *
 * Numbers arrive as strings from the settings page, so numeric strings are
 * accepted. Everything else - non-numeric text, a boolean, a value out of range -
 * goes back to the default instead of being clamped: a half-value (port 70000
 * becoming 65535, a negative budget becoming 0 and silently muting the model) is
 * harder to explain to the player than "that setting was ignored". The warning
 * names the field that was ignored.
 *
 * @param {unknown} raw raw config value
 * @param {{fallback: number, min: number, max: number, warning: string}} spec what a usable value looks like
 * @param {string[]} warnings collected warning codes
 * @returns {number}
 */
function readSetting(raw, spec, warnings) {
  if (raw === undefined || raw === null) return spec.fallback
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    warnings.push(spec.warning)
    return spec.fallback
  }
  if (typeof raw === 'string' && raw.trim() === '') return spec.fallback
  const number = Number(raw)
  if (!Number.isFinite(number)) {
    warnings.push(spec.warning)
    return spec.fallback
  }
  const rounded = Math.floor(number)
  if (rounded < spec.min || rounded > spec.max) {
    warnings.push(spec.warning)
    return spec.fallback
  }
  return rounded
}

/**
 * Normalize the stored switch into the six fields every caller uses.
 *
 * Missing values take the defaults; a missing model with the switch on turns the
 * switch back off and leaves missing-model in the warnings.
 *
 * @param {object|null} [input] the stored config, possibly half-filled
 * @returns {{enabled: boolean, model: string, maxPer10Min: number, timeoutMs: number, port: number, warnings: string[]}}
 */
export function normalizeVisionConfig(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const warnings = []
  const maxPer10Min = readSetting(source.maxPer10Min, {
    fallback: VISION_DEFAULTS.maxPer10Min,
    min: 0,
    max: 60,
    warning: 'bad-max-per-10-min',
  }, warnings)
  const timeoutMs = readSetting(source.timeoutMs, {
    fallback: VISION_DEFAULTS.timeoutMs,
    min: 250,
    max: 30000,
    warning: 'bad-timeout',
  }, warnings)
  const port = readSetting(source.port, {
    fallback: VISION_DEFAULTS.port,
    min: 1,
    max: 65535,
    warning: 'bad-port',
  }, warnings)
  const model = typeof source.model === 'string' ? source.model.trim() : ''
  let enabled = toEnabled(source.enabled)
  if (enabled && model === '') {
    // 取舍：开关开着却没模型，等于每次请求都白跑一次。直接关掉并留 warning，
    // 比等第一次请求失败再把错误塞进日志更早、更准。
    enabled = false
    warnings.unshift('missing-model')
  }
  return { enabled, model, maxPer10Min, timeoutMs, port, warnings }
}

/**
 * An OCR line is text only when it really carries a non-blank string.
 *
 * Lines reach this module in two shapes - plain strings from the scan path and
 * {text} objects from the OCR path - so both are read, and a blank line does not
 * count as "OCR saw something": an empty read is exactly the case the
 * no-text-change trigger exists for.
 *
 * @param {unknown} ocrLines
 * @returns {boolean}
 */
function hasOcrText(ocrLines) {
  if (!Array.isArray(ocrLines)) return false
  for (const line of ocrLines) {
    if (typeof line === 'string') {
      if (line.trim() !== '') return true
      continue
    }
    if (line !== null && typeof line === 'object' && typeof line.text === 'string' && line.text.trim() !== '') {
      return true
    }
  }
  return false
}

/** A number, or the fallback when the caller handed over junk. */
function finiteOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/**
 * Decide whether this moment is worth one caption request.
 *
 * The checks run cheapest-first: the switch is free, the budget is local, the
 * frame age is local, and only then does the trigger matter. That order is also
 * the answer priority - an expired budget wins over a stale frame because both
 * stop the call, but the budget is the reason the player's own settings chose.
 *
 * changeKind and now are accepted but not used: the sampler already knows the
 * change kind (it derived the trigger from it), and the call ledger lives with the
 * caller. Keeping them in the shape means a later rule does not change every call
 * site.
 *
 * @param {object} [input]
 * @param {object} [input.config] stored config; normalized here so a partial one still gates
 * @param {string} [input.trigger] clue-scan, no-text-change or player-ask
 * @param {Array<string|{text: string}>} [input.ocrLines] text OCR already read on this frame
 * @param {string} [input.changeKind] the sampler's change kind (logging only)
 * @param {number} [input.frameAgeMs] age of the newest frame
 * @param {number} [input.callsInWindow] caption calls already made inside BUDGET_WINDOW_MS
 * @param {number} [input.now] clock; reserved for a window kept in here
 * @returns {{use: boolean, reason: string}}
 */
export function shouldCaption(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const { config, trigger, ocrLines = [], frameAgeMs = 0, callsInWindow = 0 } = source
  const normalized = normalizeVisionConfig(config)
  if (!normalized.enabled) return { use: false, reason: 'off' }
  const calls = Math.max(0, finiteOr(callsInWindow, 0))
  if (calls >= normalized.maxPer10Min) return { use: false, reason: 'budget' }
  // 取舍：年龄给不出数字时按“旧”处理——宁可少看一眼，也不拿一张可能早已过去
  // 的画面去猜。
  const age = Number.isFinite(Number(frameAgeMs)) ? Math.max(0, Number(frameAgeMs)) : Infinity
  if (age > MAX_FRAME_AGE_MS) return { use: false, reason: 'stale' }
  if (trigger === 'no-text-change' && hasOcrText(ocrLines)) return { use: false, reason: 'has-text' }
  if (!VISION_TRIGGERS.includes(trigger)) return { use: false, reason: 'trigger-not-allowed' }
  return { use: true, reason: trigger }
}

/**
 * Shape the JSON body the sidecar's POST /caption expects.
 *
 * The image travels as a local path, not as bytes: the service runs beside the
 * plugin on the same machine, so a base64 body per caption would only cost memory
 * and latency. That is also why this function never reads the file - reading,
 * cropping and encoding stay the caller's job.
 *
 * maxTokens is capped: a caption is one or two sentences, and a runaway generation
 * cap would stall the watcher for as long as the model keeps talking.
 *
 * @param {object} [input]
 * @param {string} [input.framePath] absolute path of the saved PNG on this machine
 * @param {string} [input.mime] declared image type
 * @param {string} [input.prompt] what to ask the model
 * @param {number} [input.maxTokens] generation cap
 * @returns {{body: {image: string, mime: string, prompt: string, maxTokens: number}, headers: Record<string, string>}}
 */
export function buildCaptionRequest(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const image = typeof source.framePath === 'string' ? source.framePath.trim() : ''
  const mime = typeof source.mime === 'string' && source.mime.trim() !== ''
    ? source.mime.trim().toLowerCase()
    : 'image/png'
  const prompt = typeof source.prompt === 'string' ? source.prompt : ''
  const requested = Number(source.maxTokens)
  const maxTokens = Number.isFinite(requested) && requested > 0
    ? Math.min(1024, Math.max(16, Math.floor(requested)))
    : 120
  return {
    body: { image, mime, prompt, maxTokens },
    headers: { 'content-type': 'application/json' },
  }
}

/** Read a caption that may have arrived as text or as a number. */
function captionText(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** Clamp a confidence the model may have sent as 1.4, -2 or the string '0.8'. */
function clamp01(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(1, Math.max(0, number))
}

/**
 * Read one caption reply without trusting it.
 *
 * Two rules matter: an empty caption is a failure, not an empty success (the model
 * "answered" but there is nothing to say, and the caller must not log a blank
 * line); confidence is clamped because free-form JSON really does contain 1.4 and
 * "0.8". Regions are the model's own schema and pass through untouched - only
 * their container is validated, so a future region field cannot break the parser.
 *
 * Parsing the HTTP body is the caller's job, so a transport error never looks like
 * an empty caption.
 *
 * @param {unknown} json decoded object from the sidecar
 * @returns {{caption: string, confidence: number, regions: Array<object>, ok: boolean, reason: string}}
 */
export function parseCaptionResponse(json) {
  const source = json !== null && typeof json === 'object' && !Array.isArray(json) ? json : null
  const caption = source ? captionText(source.caption) : ''
  if (caption === '') return { caption: '', confidence: 0, regions: [], ok: false, reason: 'empty' }
  const confidence = clamp01(source.confidence)
  const regions = Array.isArray(source.regions) ? source.regions.slice() : []
  return { caption, confidence, regions, ok: true, reason: 'ok' }
}

/**
 * One short Chinese line for the degradation log, keyed by the reason the gate or
 * the parser returned.
 *
 * The gate is allowed to say no; what is not allowed is saying nothing, which is
 * why a refusal becomes a line a human can read later. An unknown reason still
 * gets the generic line, so a reason added elsewhere can never print undefined
 * into the log. Uses Object.hasOwn so a reason like "constructor" cannot reach
 * the prototype.
 */
const FALLBACK_LINES = Object.freeze({
  off: '开关没开，先不看图',
  'missing-model': '还没配模型，先不猜',
  budget: '这一阵看得够多了，先省着',
  stale: '画面太旧，看了也是猜',
  'has-text': 'OCR 已经读到字，不用再看图',
  'trigger-not-allowed': '这一下不归它看',
  empty: '看不清就先不猜',
  'no-model': '本地没有权重，先不猜',
  timeout: '模型没赶上，跳过这一张',
  offline: '服务没起来，跳过这一张',
})

/**
 * The log line for a refusal reason.
 *
 * @param {string} reason a reason from shouldCaption, normalizeVisionConfig, parseCaptionResponse or the HTTP layer
 * @returns {string} a short Chinese phrase, never empty
 */
export function fallbackLine(reason) {
  const key = String(reason === undefined || reason === null ? '' : reason).trim()
  return Object.hasOwn(FALLBACK_LINES, key) ? FALLBACK_LINES[key] : '看不清就先不猜'
}
