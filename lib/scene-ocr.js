/**
 * Frame-level OCR: read the whole game picture, or only the part that changed.
 *
 * The subtitle-band pipeline (`mode = 'band'`) reads one fixed slice of the
 * capture and stacks several moments into one RapidOCR call. That is cheap and
 * precise for dialogue, but it can never see a prompt in the middle of the
 * picture, an item description, or a note on a wall. The two frame modes trade
 * that cheapness for coverage:
 *
 *   - `full`   — OCR the cropped game picture on every triggered pass. Highest
 *                coverage, highest cost; it is the first thing to try when
 *                checking whether the middle of the screen is worth reading.
 *   - `change` — diff the new picture against the last successfully read one,
 *                OCR only the changed regions (cropped from the *original*
 *                pixels, never from a mask), and fall back to a full frame every
 *                `sweepSec` seconds, after a scene cut, or when the player crop
 *                moves. This is the everyday mode.
 *
 * Only the local RapidOCR engine speaks `/ocr-scene`; the cloud and system
 * engines keep their existing band calls. A browser window cannot be read
 * full-frame until a player crop exists, otherwise the address bar and the page
 * chrome would be fed back as "dialogue" — `sceneFrameGate` decides that.
 *
 * Pure on purpose: no fs, no timers, no config. `index.js` owns capture and
 * recording; this module owns the decisions, the de-duplication and the shape
 * checks, so a regression shows up in a unit test instead of in a review of the
 * next session.
 */

/** The three values `ocrFrameMode` accepts. */
export const OCR_FRAME_MODES = ['band', 'full', 'change']

/** Human labels, shared by the status line and the settings page hints. */
export const OCR_FRAME_MODE_LABELS = {
  band: '字幕条带',
  full: '游戏画面全域',
  change: '变化区域',
}

/** Default full sweep interval for `change`, in seconds. */
export const DEFAULT_FRAME_SWEEP_SEC = 20
/** Upper bound accepted for `ocrFrameSweepSec`; 0 disables the sweep. */
export const MAX_FRAME_SWEEP_SEC = 300

/**
 * Position de-duplication grid. A line keeps its identity while its centre
 * stays in the same cell of this grid; two identical buttons on opposite sides
 * of a menu are two lines, the same objective text staying put is one.
 */
export const BUCKET_COLS = 6
export const BUCKET_ROWS = 6

/** Process names whose window is a browser: their chrome is not game text. */
const BROWSER_PROCESS = /^(?:msedge|chrome|chromium|firefox|brave|vivaldi|opera|iexplore|safari)(?:\.exe)?$/i

/**
 * Coerce a stored value into a mode.
 *
 * Legacy rows have no field at all and must mean today's behaviour (`band`);
 * a typo means the same thing instead of silently disabling OCR.
 *
 * @param {unknown} value
 * @returns {'band'|'full'|'change'}
 */
export function normalizeOcrFrameMode(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return OCR_FRAME_MODES.includes(text) ? text : 'band'
}

/** @param {unknown} value @returns {boolean} true for an exact known mode. */
export function isOcrFrameMode(value) {
  return OCR_FRAME_MODES.includes(String(value === undefined || value === null ? '' : value).trim().toLowerCase())
}

/**
 * Is this process a browser? Read the same list `reviewOcrRegion` uses, so the
 * gate and the clue-eligibility filter cannot drift apart.
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isBrowserProcess(name) {
  return BROWSER_PROCESS.test(String(name === undefined || name === null ? '' : name).trim())
}

/**
 * Which part of the capture a frame pass would read.
 *
 * A native game window is itself the game: reading it whole is safe. A browser
 * window also contains chrome, so the frame modes wait for a crop — the player
 * box the sampler confirmed, or the player's own `captureRect`. Until then the
 * band pipeline keeps running, which is what the previous builds already did.
 *
 * Screen mode needs no crop: the player explicitly chose the whole desktop, the
 * frame modes are opt-in, and a stray taskbar/browser line is reported through
 * the `rejected` counters instead of silently disabling the feature. (Requiring
 * a crop here would make a fullscreen game unable to use the new modes at all.)
 *
 * @param {{sourceMode?: string, processName?: string, cropActive?: boolean}} input
 * @returns {{ok: boolean, reason: string}}
 */
export function sceneFrameGate({ sourceMode = '', processName = '', cropActive = false } = {}) {
  if (cropActive === true) return { ok: true, reason: 'crop' }
  const mode = String(sourceMode)
  const proc = String(processName === undefined || processName === null ? '' : processName).trim()
  if (mode === 'window') {
    if (proc !== '' && !isBrowserProcess(proc)) return { ok: true, reason: 'game-window' }
    return { ok: false, reason: proc === '' ? 'window-crop-required' : 'browser-crop-required' }
  }
  if (mode === 'screen') return { ok: true, reason: 'screen' }
  return { ok: false, reason: 'unknown-source' }
}

/**
 * Stable identity of the crop a reference picture was taken with.
 * A changed key means every pixel moved: the next pass must read the full frame.
 *
 * @param {number[]|null|undefined} rect capture pixels
 * @returns {string}
 */
export function sceneCropKey(rect) {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every((value) => Number.isFinite(Number(value)))) return 'full'
  return rect.map((value) => Math.round(Number(value))).join(',')
}

/**
 * Which grid cell a line's centre sits in, as `col.row`.
 *
 * @param {number[]|null|undefined} box normalised [x1,y1,x2,y2]
 * @param {{cols?: number, rows?: number}} [options]
 * @returns {string} '' when the box is missing or malformed
 */
export function positionBucket(box, { cols = BUCKET_COLS, rows = BUCKET_ROWS } = {}) {
  if (!Array.isArray(box) || box.length !== 4) return ''
  if (!box.every((value) => Number.isFinite(Number(value)))) return ''
  const [x1, y1, x2, y2] = box.map(Number)
  const cx = Math.min(0.999999, Math.max(0, (x1 + x2) / 2))
  const cy = Math.min(0.999999, Math.max(0, (y1 + y2) / 2))
  const col = Math.min(Math.max(1, Math.round(cols)) - 1, Math.floor(cx * Math.max(1, Math.round(cols))))
  const row = Math.min(Math.max(1, Math.round(rows)) - 1, Math.floor(cy * Math.max(1, Math.round(rows))))
  return col + '.' + row
}

/** Strip punctuation and spaces the same way the recorder's text keys do. */
function normalizeKeyText(text) {
  return String(text === undefined || text === null ? '' : text).replace(/[\s\p{P}\p{S}]/gu, '')
}

/**
 * "Text + position" liveness tracker for frame passes.
 *
 * A static UI label must be reported once, not on every pass — that is the
 * whole reason frame OCR is usable at all. But the same text may legitimately
 * come back: a subtitle disappears and reappears, a tooltip is reopened. The
 * rule is therefore *presence*, not time:
 *
 *   - seen in the previous pass and still in the same cell  -> suppressed;
 *   - not seen in the previous pass (gone, new, or moved)   -> emitted.
 *
 * Text is compared with punctuation stripped; the cell comes from
 * `positionBucket`, so the same word at two places on screen is two lines.
 *
 * @param {{cols?: number, rows?: number, ttlMs?: number, maxEntries?: number}} [options]
 */
export function createSceneDedupe({ cols = BUCKET_COLS, rows = BUCKET_ROWS, ttlMs = 300_000, maxEntries = 800 } = {}) {
  /** key -> {lastPass, lastAt} */
  const seen = new Map()
  let pass = 0

  function keyOf(line) {
    if (line === null || typeof line !== 'object') return ''
    const text = normalizeKeyText(line.text)
    if (text.length === 0) return ''
    return text + '\u0001' + positionBucket(line.box, { cols, rows })
  }

  function prune(now) {
    if (seen.size <= maxEntries) return
    for (const [key, state] of seen) {
      if (now - state.lastAt > ttlMs) seen.delete(key)
    }
    if (seen.size <= maxEntries) return
    const oldest = [...seen.entries()].sort((left, right) => left[1].lastAt - right[1].lastAt)
    for (const [key] of oldest.slice(0, seen.size - maxEntries)) seen.delete(key)
  }

  /**
   * Filter one pass.
   *
   * @param {{text?: string, box?: number[]|null}[]} lines
   * @param {number} at epoch ms
   * @returns {object[]} the lines worth recording this pass, input order kept
   */
  function filter(lines, at) {
    const now = Number.isFinite(Number(at)) ? Number(at) : Date.now()
    if (!Array.isArray(lines) || lines.length === 0) {
      pass += 1
      return []
    }
    pass += 1
    const emitted = []
    const keys = new Set()
    for (const line of lines) {
      const key = keyOf(line)
      if (key === '') continue
      // The same line twice in one pass is one line (regions can overlap).
      if (keys.has(key)) continue
      keys.add(key)
      const state = seen.get(key)
      const presentLastPass = state !== undefined && state.lastPass === pass - 1
      if (state === undefined || !presentLastPass) emitted.push(line)
      seen.set(key, { lastPass: pass, lastAt: now })
    }
    prune(now)
    return emitted
  }

  function reset() {
    seen.clear()
    pass = 0
  }

  function snapshot() {
    return { tracked: seen.size, pass }
  }

  return { filter, reset, snapshot }
}

/**
 * Plan one frame pass: full frame, or changed regions?
 *
 * The order matters. A sweep that is already due beats everything (a static
 * screen still needs coverage); then the reasons a change diff cannot be
 * trusted: no baseline, the crop moved, a scene cut. Only then diff.
 *
 * @param {object} input
 * @param {string} [input.mode] 'full' forces a full read (change mode plans)
 * @param {number} [input.now]
 * @param {number} [input.lastSweepAt] epoch ms of the last full pass
 * @param {number} [input.sweepSec] 0 disables the timed sweep
 * @param {boolean} [input.sweepDue] a timer explicitly asked for a sweep
 * @param {boolean} [input.hasReference]
 * @param {string} [input.cropKey]
 * @param {string} [input.referenceCropKey]
 * @param {boolean} [input.cutSinceReference]
 * @returns {{full: boolean, reason: string}}
 */
export function planScenePass({
  mode = 'change',
  now = 0,
  lastSweepAt = 0,
  sweepSec = DEFAULT_FRAME_SWEEP_SEC,
  sweepDue = false,
  hasReference = false,
  cropKey = 'full',
  referenceCropKey = 'full',
  cutSinceReference = false,
} = {}) {
  if (mode === 'full') return { full: true, reason: 'mode-full' }
  if (sweepDue === true) return { full: true, reason: 'sweep' }
  if (hasReference !== true) return { full: true, reason: 'first' }
  if (String(cropKey) !== String(referenceCropKey)) return { full: true, reason: 'crop-change' }
  if (cutSinceReference === true) return { full: true, reason: 'cut' }
  const sweepMs = Math.max(0, Number(sweepSec) || 0) * 1000
  const since = Number(now) - Number(lastSweepAt)
  if (sweepMs > 0 && Number(lastSweepAt) > 0 && since >= sweepMs) return { full: true, reason: 'sweep' }
  return { full: false, reason: 'change' }
}

/** Clamp one normalised box; returns null when it cannot be trusted. */
function normalizeBox(box) {
  if (!Array.isArray(box) || box.length !== 4) return null
  const values = box.map(Number)
  if (!values.every((value) => Number.isFinite(value))) return null
  const [x1, y1, x2, y2] = values
  const clamp = (value) => Math.min(1, Math.max(0, value))
  const left = clamp(Math.min(x1, x2))
  const right = clamp(Math.max(x1, x2))
  const top = clamp(Math.min(y1, y2))
  const bottom = clamp(Math.max(y1, y2))
  return right > left && bottom > top ? [left, top, right, bottom] : null
}

/**
 * Validate and normalize an `/ocr-scene` answer.
 *
 * Byte-level trust is not the goal here — a malformed image or a wrong engine
 * version answers with something else entirely, and the caller must not feed a
 * `lines: "..."` into the recorder. Text is trimmed, boxes clamped, low-score
 * readings dropped (same 0.5 floor the band path uses).
 *
 * @param {unknown} payload JSON body from the service
 * @param {{minScore?: number, maxLines?: number}} [options]
 * @returns {{lines: {text: string, score: number, box: number[]|null, y: number|null}[], regions: number[][], full: boolean, ms: number, w: number, h: number}}
 */
export function parseSceneResponse(payload, { minScore = 0.5, maxLines = 120 } = {}) {
  const body = payload !== null && typeof payload === 'object' ? payload : {}
  const rawLines = Array.isArray(body.lines) ? body.lines : []
  const floor = Number.isFinite(Number(minScore)) ? Number(minScore) : 0.5
  const cap = Math.max(1, Math.round(Number(maxLines) || 120))
  const lines = []
  for (const item of rawLines) {
    if (item === null || typeof item !== 'object') continue
    const text = String(item.text === undefined || item.text === null ? '' : item.text).trim().slice(0, 200)
    if (text.length === 0) continue
    const score = Number.isFinite(Number(item.score)) ? Number(item.score) : 0
    if (score < floor) continue
    const y = Number.isFinite(Number(item.y)) ? Math.min(1, Math.max(0, Number(item.y))) : null
    lines.push({ text, score, box: normalizeBox(item.box), y })
    if (lines.length >= cap) break
  }
  const regions = []
  if (Array.isArray(body.regions)) {
    for (const region of body.regions) {
      if (!Array.isArray(region) || region.length !== 4) continue
      const values = region.map(Number)
      if (!values.every((value) => Number.isFinite(value))) continue
      const clamp = (value) => Math.min(1, Math.max(0, value))
      const [x, y, w, h] = values
      if (w <= 0 || h <= 0) continue
      regions.push([clamp(x), clamp(y), clamp(w), clamp(h)])
      if (regions.length >= 9) break
    }
  }
  return {
    lines,
    regions,
    full: body.full === true,
    ms: Number.isFinite(Number(body.ms)) ? Number(body.ms) : 0,
    w: Number.isFinite(Number(body.w)) ? Number(body.w) : 0,
    h: Number.isFinite(Number(body.h)) ? Number(body.h) : 0,
  }
}

/**
 * One decision-log row per frame pass.
 *
 * The row is what makes the three verification questions answerable after the
 * session: how many OCR calls ran, how often a pass actually swept the frame,
 * and how many lines survived recording versus how many were filtered (the
 * browser-chrome share). `rejected` keeps the reasons apart, so "the address bar
 * is coming back as text" is visible as host-chrome/window-title rather than
 * being folded into a single count.
 *
 * @param {object} input
 * @returns {object}
 */
export function scenePassDecision({
  mode = 'change',
  full = false,
  reason = '',
  regions = 0,
  lines = 0,
  kept = 0,
  filtered = 0,
  rejected = null,
  at = 0,
  ms = 0,
  w = 0,
  h = 0,
} = {}) {
  const row = {
    kind: 'ocr-frame',
    mode: normalizeOcrFrameMode(mode),
    full: full === true,
    reason: String(reason || ''),
    regions: Math.max(0, Math.round(Number(regions) || 0)),
    lines: Math.max(0, Math.round(Number(lines) || 0)),
    kept: Math.max(0, Math.round(Number(kept) || 0)),
    ms: Math.max(0, Math.round(Number(ms) || 0)),
    at: Number.isFinite(Number(at)) ? Number(at) : Date.now(),
  }
  if (filtered > 0) row.filtered = Math.max(0, Math.round(Number(filtered)))
  if (rejected !== null && typeof rejected === 'object') {
    const counts = {}
    for (const [key, value] of Object.entries(rejected)) {
      const count = Math.max(0, Math.round(Number(value) || 0))
      if (count > 0) counts[String(key)] = count
    }
    if (Object.keys(counts).length > 0) row.rejected = counts
  }
  if (w > 0) row.w = Math.round(Number(w))
  if (h > 0) row.h = Math.round(Number(h))
  return row
}

/**
 * Compact summary for `game_config status` and the settings page.
 *
 * @param {object} state watcher.sceneFrame
 * @returns {{mode: string, label: string, passes: number, fullPasses: number, changePasses: number, kept: number, lastReason: string, lastAt: number, lastMs: number, lastRegions: number, lastLines: number, dedupe: boolean}}
 */
export function sceneFrameSummary(state = {}) {
  const mode = normalizeOcrFrameMode(state.mode)
  const number = (value) => Math.max(0, Math.round(Number(value) || 0))
  return {
    mode,
    label: OCR_FRAME_MODE_LABELS[mode],
    passes: number(state.passes),
    fullPasses: number(state.fullPasses),
    changePasses: number(state.changePasses),
    kept: number(state.kept),
    lastReason: String(state.lastReason || ''),
    lastAt: number(state.lastAt),
    lastMs: number(state.lastMs),
    lastRegions: number(state.lastRegions),
    lastLines: number(state.lastLines),
    dedupe: state.dedupe !== false,
  }
}
