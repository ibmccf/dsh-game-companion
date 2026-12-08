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
 * The gate and legacy sidecar helpers are pure. The native Ollama transport
 * reads one saved frame and sends it to the local daemon on demand.
 *
 * @module dsh-game-companion/lib/vision-client
 */

import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'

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
 * Counters for the small-VLM channels, shaped for the status line.
 *
 * Why this exists: on 2026-12-08 the channel made 129 calls and produced zero
 * captions, and the status line said "最近一次描述 无" — indistinguishable from
 * "never called". A counter of attempts-versus-successes would have said
 * "129 / 0" at a glance. Kept as a pure reducer so the counting cannot drift from
 * what the decision log records.
 */
export const VISION_STATS_EMPTY = Object.freeze({ calls: 0, ok: 0, timeout: 0, skipped: 0, lastError: '', lastAt: 0 })

/**
 * Fold one outcome into the counters.
 *
 * - `ok`      an attempt that produced a caption
 * - `timeout` an attempt that ran out of its (now configurable) budget
 * - `error`   an attempt that failed for any other reason; its reason is kept
 * - `skipped` a refusal before the request (budget, stale frame, after a wake)
 *
 * @param {object} [stats] previous counters
 * @param {{status: 'ok'|'timeout'|'error'|'skipped', reason?: string, at?: number}} [outcome]
 * @returns {{calls: number, ok: number, timeout: number, skipped: number, lastError: string, lastAt: number}}
 */
export function bumpVisionStats(stats, outcome = {}) {
  const source = stats !== null && typeof stats === 'object' ? stats : VISION_STATS_EMPTY
  const status = String(outcome?.status ?? '')
  const at = Number.isFinite(Number(outcome?.at)) ? Number(outcome.at) : 0
  const next = {
    calls: Number(source.calls) || 0,
    ok: Number(source.ok) || 0,
    timeout: Number(source.timeout) || 0,
    skipped: Number(source.skipped) || 0,
    lastError: typeof source.lastError === 'string' ? source.lastError : '',
    lastAt: Number(source.lastAt) || 0,
  }
  // 只有四种已知结果才记账。未知状态原样返回：宁可少记一笔，也不要让
  // 一个写错的调用点把「调用数」抬高，那正是这个计数器要避免的失真。
  if (status !== 'ok' && status !== 'timeout' && status !== 'error' && status !== 'skipped') return next
  if (status === 'skipped') {
    next.skipped += 1
    return next
  }
  next.calls += 1
  next.lastAt = at
  if (status === 'ok') next.ok += 1
  else if (status === 'timeout') {
    next.timeout += 1
    next.lastError = 'timeout'
  } else if (status === 'error') {
    next.lastError = String(outcome?.reason ?? 'error').slice(0, 80)
  }
  return next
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
  // 取舍：年龄给不出数字时按“旧”处理——宁可少看一眼，也不拿一张可能早已过去的
  // 画面去猜。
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

const MAX_OLLAMA_FRAME_BYTES = 4 * 1024 * 1024
const MAX_OLLAMA_REPLY_BYTES = 256 * 1024
const MAX_OLLAMA_PROMPT_BYTES = 4 * 1024
const OLLAMA_OPTIONS = Object.freeze({ num_ctx: 2048, num_predict: 96, temperature: 0.2 })
/** Keep the weights resident between wakes; a cold load costs about a minute. */
const OLLAMA_KEEP_ALIVE = '30m'
const OLLAMA_MODEL_NAME = /^(?:[\w][\w.-]*\/){0,2}[\w][\w.-]*(?::[\w][\w.-]*)?$/i
const OLLAMA_HOSTED_NAME = /(?:^|[/:._-])(?:cloud|hosted)(?:$|[/:._-])/i

const ollamaFailure = (reason) => ({ ok: false, caption: '', reason })
const ollamaAbortReason = (signal) => signal.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted'

/** Shared name/port validation: a hosted alias must never receive frame bytes. */
function ollamaTarget(model, port) {
  const name = typeof model === 'string' ? model.trim() : ''
  if (!name) return { reason: 'missing-model' }
  if (OLLAMA_HOSTED_NAME.test(name)) return { reason: 'nonlocal-model' }
  if (name.length > 256 || !OLLAMA_MODEL_NAME.test(name)) return { reason: 'bad-model' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { reason: 'bad-port' }
  return { name, port }
}

/** A 1×1 PNG: warming the model with an image also warms its vision encoder. */
const WARM_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aakUAAAAASUVORK5CYII='

/**
 * Ask the local Ollama daemon whether this model exists and can see.
 *
 * Metadata only (no weights, no image), so the configuration page's self-check
 * stays fast even while a game is running.
 *
 * @param {{model: string, port: number, signal?: AbortSignal}} input
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
export async function probeOllamaModel(input = {}) {
  const target = ollamaTarget(input?.model, input?.port)
  if (target.reason) return { ok: false, reason: target.reason }
  const signal = input?.signal ?? AbortSignal.timeout(4000)
  if (!(signal instanceof AbortSignal)) return { ok: false, reason: 'bad-signal' }
  try {
    const show = await ollamaPost(target.port, '/api/show', { model: target.name }, signal)
    if (show.reason) return { ok: false, reason: show.reason }
    if (show.json?.remote_model || show.json?.remote_host) return { ok: false, reason: 'nonlocal-model' }
    if (!Array.isArray(show.json?.capabilities) || !show.json.capabilities.includes('vision')) {
      return { ok: false, reason: 'not-vision' }
    }
    return { ok: true, reason: 'ok' }
  } catch {
    return { ok: false, reason: signal.aborted ? 'timeout' : 'offline' }
  }
}

/** Load the weights into memory before a wake path needs them (cold starts cost ~a minute). */
export async function warmOllamaModel(input = {}) {
  const target = ollamaTarget(input?.model, input?.port)
  if (target.reason) return { ok: false, reason: target.reason }
  const signal = input?.signal ?? AbortSignal.timeout(120_000)
  if (!(signal instanceof AbortSignal)) return { ok: false, reason: 'bad-signal' }
  try {
    const show = await ollamaPost(target.port, '/api/show', { model: target.name }, signal)
    if (show.reason) return { ok: false, reason: show.reason }
    if (show.json?.remote_model || show.json?.remote_host) return { ok: false, reason: 'nonlocal-model' }
    if (!Array.isArray(show.json?.capabilities) || !show.json.capabilities.includes('vision')) {
      return { ok: false, reason: 'not-vision' }
    }
    const warm = await ollamaPost(target.port, '/api/chat', {
      model: target.name,
      messages: [{ role: 'user', content: 'ok', images: [WARM_PNG] }],
      stream: false,
      think: false,
      keep_alive: OLLAMA_KEEP_ALIVE,
      options: { num_ctx: 512, num_predict: 1 },
    }, signal)
    if (warm.reason) return { ok: false, reason: warm.reason }
    return { ok: true, reason: 'ok' }
  } catch {
    return { ok: false, reason: signal.aborted ? ollamaAbortReason(signal) : 'offline' }
  }
}

/** Use a direct socket on loopback. node:http does not follow redirects. */
async function ollamaPost(port, path, payload, signal) {
  const body = JSON.stringify(payload)
  const response = await new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method: 'POST',
      agent: false,
      signal,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, resolve)
    request.once('error', reject)
    request.end(body)
  })
  const { statusCode } = response
  if (statusCode >= 300 && statusCode < 400) {
    response.destroy()
    return { reason: 'redirect' }
  }
  if (statusCode !== 200) {
    response.destroy()
    if (statusCode === 404) return { reason: 'no-model' }
    if (statusCode === 408 || statusCode === 504) return { reason: 'timeout' }
    return { reason: `http-${statusCode}` }
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response) {
    bytes += chunk.length
    if (bytes > MAX_OLLAMA_REPLY_BYTES) return { reason: 'response-too-large' }
    chunks.push(chunk)
  }
  try {
    return { json: JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) }
  } catch {
    return { reason: 'bad-response' }
  }
}

/** Read a bounded snapshot even if the file grows after fstat. */
async function readOllamaFrame(framePath, signal) {
  const file = await open(framePath, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    signal.throwIfAborted()
    const info = await file.stat()
    if (!info.isFile() || info.size === 0) return { reason: 'bad-frame' }
    if (info.size > MAX_OLLAMA_FRAME_BYTES) return { reason: 'frame-too-large' }
    const data = Buffer.allocUnsafe(info.size + 1)
    let offset = 0
    while (offset < data.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_OLLAMA_FRAME_BYTES) return { reason: 'frame-too-large' }
    if (offset !== info.size) return { reason: 'bad-frame' }
    return { image: data.toString('base64', 0, offset) }
  } finally {
    await file.close()
  }
}

/**
 * Caption a saved frame with an installed, local Ollama vision model. Inspect
 * the model without a frame first: even a plain local name can alias a hosted
 * model in Ollama. This assumes the configured loopback service is Ollama.
 *
 * @param {{model: string, port: number, framePath: string, prompt: string, signal?: AbortSignal}} input
 * @returns {Promise<{ok: boolean, caption: string, reason: string}>}
 */
export async function requestOllamaCaption(input = {}) {
  const { model, port, framePath, prompt } = input ?? {}
  const signal = input?.signal ?? AbortSignal.timeout(45_000)
  if (!(signal instanceof AbortSignal)) return ollamaFailure('bad-signal')
  if (signal.aborted) return ollamaFailure(ollamaAbortReason(signal))
  const target = ollamaTarget(model, port)
  if (target.reason) return ollamaFailure(target.reason)
  const { name } = target
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > MAX_OLLAMA_PROMPT_BYTES) {
    return ollamaFailure('bad-prompt')
  }
  if (typeof framePath !== 'string' || !framePath.trim()) return ollamaFailure('bad-frame')

  try {
    const show = await ollamaPost(target.port, '/api/show', { model: name }, signal)
    if (show.reason) return ollamaFailure(show.reason)
    if (show.json?.remote_model || show.json?.remote_host) return ollamaFailure('nonlocal-model')
    // Fail closed if the endpoint cannot describe its model's capabilities.
    if (!Array.isArray(show.json?.capabilities)) return ollamaFailure('bad-response')
    if (!show.json.capabilities.includes('vision')) return ollamaFailure('not-vision')

    const frame = await readOllamaFrame(framePath, signal).catch(() => ({ reason: 'bad-frame' }))
    if (signal.aborted) return ollamaFailure(ollamaAbortReason(signal))
    if (frame.reason) return ollamaFailure(frame.reason)
    const chat = await ollamaPost(port, '/api/chat', {
      model: name,
      messages: [{ role: 'user', content: prompt, images: [frame.image] }],
      stream: false,
      think: false,
      keep_alive: OLLAMA_KEEP_ALIVE,
      options: OLLAMA_OPTIONS,
    }, signal)
    if (chat.reason) return ollamaFailure(chat.reason)
    if (chat.json?.remote_model || chat.json?.remote_host) return ollamaFailure('nonlocal-model')
    const content = chat.json?.message?.content
    if (typeof content !== 'string') return ollamaFailure('bad-response')
    const caption = content.trim()
    if (!caption) return ollamaFailure('empty')
    return { ok: true, caption, reason: 'ok' }
  } catch {
    return ollamaFailure(signal.aborted ? ollamaAbortReason(signal) : 'offline')
  }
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
  aborted: '这次看图已取消',
  'nonlocal-model': '已拦截远程模型，画面只发给本地模型',
  'not-vision': '选的模型不支持看图',
  'bad-model': '模型名格式不对',
  'bad-port': '本地服务端口无效',
  'bad-signal': '本地看图的取消信号无效',
  'bad-prompt': '看图提示为空或太长',
  'bad-frame': '找不到可读的画面',
  'frame-too-large': '画面太大，跳过这一张',
  redirect: '本地服务要求跳转，已跳过',
  'bad-response': '本地模型返回了无法读取的内容',
  'response-too-large': '本地模型的回复太长，已跳过',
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
