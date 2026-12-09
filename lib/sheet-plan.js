/**
 * Contact-sheet geometry policy and the two-image wake attachment plan.
 *
 * Why a policy function instead of one more constant: the sheet composer picks
 * its column count from the frame count (`cols = count <= 4 ? 2 : 3`), so a
 * nine-cell sheet always shrinks every cell to a third of the sheet width even
 * when the dialogue band is the only thing worth reading. Choosing columns from
 * the *legibility target* instead keeps each cell large and, when the target
 * cannot be met at any width, drops the extra cells rather than shipping text
 * nobody can read.
 *
 * Pure functions: no I/O, no config reads, so every policy decision is
 * unit-testable against the same `sheetLegibility` arithmetic the composer uses.
 */
import { GLYPH_SHARE, sheetLegibility } from './legibility.js'

/**
 * Column-count rule in force today: two columns up to four frames, three above.
 * Kept here so the skeleton can express both the old and the proposed rule and a
 * test can pin the switch's "off" side to the old one.
 *
 * @param {number} count frames on the sheet
 * @returns {number} columns
 */
export function sheetColumnsByCount(count) {
  const frames = Math.max(2, Math.floor(Number(count) || 2))
  return frames <= 4 ? 2 : 3
}

/**
 * Glyph height the proposed policy aims for, in px.
 *
 * The readability *floor* is `MIN_GLYPH_PX` (11) and stays where it is: it
 * answers "can any text be made out". 16 answers "can a CJK subtitle be read
 * without guessing", which is what the 2026-12-08 review needed and did not get
 * (a 3-column sheet of 1280-wide frames leaves about 12.7 px of glyph).
 */
export const SHEET_TARGET_GLYPH_PX = 16

/** Long edge the composer caps the sheet at (host-side downscale is the reason). */
export const SHEET_DEFAULT_MAX_EDGE = 1500

/** Widest gate on how many columns a sheet may use. */
export const SHEET_MAX_COLUMNS = 3

/**
 * Every column count worth considering for `count` frames, ascending.
 *
 * @param {number} count frames on the sheet
 * @param {number} [maxColumns] widest allowed
 * @returns {number[]} 1..min(count, maxColumns)
 */
export function sheetColumnCandidates(count, maxColumns = SHEET_MAX_COLUMNS) {
  const frames = Math.max(2, Math.floor(Number(count) || 2))
  const widest = Math.max(1, Math.min(frames, Math.floor(Number(maxColumns) || SHEET_MAX_COLUMNS)))
  const candidates = []
  for (let cols = 1; cols <= widest; cols += 1) candidates.push(cols)
  return candidates
}

/**
 * Pick the sheet's column count from a legibility target.
 *
 * The widest column count that still reaches `targetGlyphPx` wins, so more
 * moments fit on one picture as long as they stay readable. When even one column
 * cannot reach the target the widest cell is returned with `reason:'below-target'`
 * — the caller can then lower the target, grow `maxEdge`, or attach a
 * full-resolution detail frame (item P0-3).
 *
 * @param {object} [input]
 * @param {number} [input.count] frames to place (2–9; clamped)
 * @param {number} [input.frameWidth] source frame width, px
 * @param {number} [input.frameHeight] source frame height, px
 * @param {number} [input.maxEdge] sheet long-edge cap, px
 * @param {number} [input.bandTop] dialogue band top as a share of the frame
 * @param {number} [input.bandBottom] dialogue band bottom as a share of the frame
 * @param {number} [input.glyphShare] subtitle line height as a share of the frame
 * @param {number} [input.targetGlyphPx] glyph height to reach, px
 * @param {number} [input.maxColumns] widest allowed column count
 * @param {number} [input.prefer] explicit column count to force (1..maxColumns)
 * @returns {{cols: number, rows: number, cellWidth: number, cellHeight: number, glyphPx: number, known: boolean, readable: boolean, targetGlyphPx: number, maxEdge: number, reason: string, candidates: {cols: number, glyphPx: number, meetsTarget: boolean}[]}}
 */
export function chooseSheetColumns({
  count = 2,
  frameWidth = 0,
  frameHeight = 0,
  maxEdge = SHEET_DEFAULT_MAX_EDGE,
  bandTop = 0.55,
  bandBottom = 0.9,
  glyphShare = GLYPH_SHARE,
  targetGlyphPx = SHEET_TARGET_GLYPH_PX,
  maxColumns = SHEET_MAX_COLUMNS,
  prefer = undefined,
} = {}) {
  const frames = Math.max(2, Math.floor(Number(count) || 2))
  const target = Number.isFinite(Number(targetGlyphPx)) ? Number(targetGlyphPx) : SHEET_TARGET_GLYPH_PX
  const edge = Number(maxEdge) > 0 ? Number(maxEdge) : SHEET_DEFAULT_MAX_EDGE
  const candidates = sheetColumnCandidates(frames, maxColumns).map((cols) => {
    const legible = sheetLegibility({
      frameWidth,
      frameHeight,
      cols,
      rows: Math.ceil(frames / cols),
      maxEdge: edge,
      bandTop,
      bandBottom,
      glyphShare,
      minGlyphPx: target,
    })
    return { cols, glyphPx: legible.glyphPx, cellWidth: legible.cellWidth, cellHeight: legible.cellHeight, known: legible.known, meetsTarget: legible.known && legible.glyphPx >= target }
  })

  const forced = Math.floor(Number(prefer))
  const chosen =
    Number.isFinite(forced) && candidates.some((item) => item.cols === forced)
      ? candidates.find((item) => item.cols === forced)
      : candidates.find((item) => item.cols === 2 && item.meetsTarget)
        ?? [...candidates].reverse().find((item) => item.meetsTarget)
        ?? [...candidates].sort((a, b) => b.glyphPx - a.glyphPx || Math.abs(a.cols - 2) - Math.abs(b.cols - 2))[0]

  const reason = candidates.some((item) => item.cols === chosen.cols && item.meetsTarget)
    ? Number.isFinite(forced) && forced === chosen.cols
      ? 'forced'
      : 'meets-target'
    : 'below-target'

  return {
    cols: chosen.cols,
    rows: Math.ceil(frames / chosen.cols),
    cellWidth: chosen.cellWidth,
    cellHeight: chosen.cellHeight,
    glyphPx: chosen.glyphPx,
    known: chosen.known,
    readable: chosen.known && chosen.glyphPx >= target,
    targetGlyphPx: target,
    maxEdge: edge,
    reason,
    candidates: candidates.map(({ cols, glyphPx, meetsTarget }) => ({ cols, glyphPx, meetsTarget })),
  }
}

/**
 * Plan what one wake / one look should hand the model.
 *
 * Today a wake attaches exactly one PNG (the newest saved frame). The proposed
 * shape attaches two: one contact sheet that keeps the ordering of the last few
 * moments, plus one full-resolution frame of the moment that changed most, so
 * text and faces survive. `wakeSheet` and `sheetColumnsPolicy` are the switches
 * declared in `index.js`; with both at their defaults this returns the single
 * image in use today.
 *
 * @param {object} [input]
 * @param {number} [input.count] how many moments the sheet would show
 * @param {boolean} [input.wakeSheet] switch: attach a contact sheet at all
 * @param {boolean} [input.detailFrame] switch: also attach the full-resolution moment
 * @param {'count'|'legibility'} [input.policy] column policy
 * @returns {{mode: 'single'|'sheet'|'sheet+detail', images: number, sheet: object|null, detail: {role: string}|null, reason: string}}
 */
export function planWakeImages({
  count = 2,
  wakeSheet = false,
  detailFrame = true,
  policy = 'count',
  ...geometry
} = {}) {
  if (wakeSheet !== true) {
    return { mode: 'single', images: 1, sheet: null, detail: null, reason: 'switch-off' }
  }
  const frames = Math.max(2, Math.floor(Number(count) || 2))
  const sheet =
    policy === 'legibility'
      ? chooseSheetColumns({ ...geometry, count: frames })
      : { cols: sheetColumnsByCount(frames), rows: Math.ceil(frames / sheetColumnsByCount(frames)), reason: 'count-rule' }
  const detail = detailFrame === true ? { role: 'largest-change' } : null
  return {
    mode: detail === null ? 'sheet' : 'sheet+detail',
    images: detail === null ? 1 : 2,
    sheet,
    detail,
    reason: detail === null ? 'sheet-only' : 'sheet-and-detail',
  }
}

/**
 * Turn a sheet's frames into a timeline measured from the first cell, in seconds.
 *
 * A `frames:N` manifest used to list a wall clock per cell, which says *when* a
 * cell was taken but not how far apart the cells are: a burst of three changes
 * inside two seconds and one change every five seconds read the same. Anchoring
 * every cell to the first one turns the grid into a timeline, and the largest
 * offset is the whole stretch the manifest header states once.
 *
 * Pure: reads no clock, so tests pin `at` values directly. A frame without a
 * finite `at` contributes 0 s instead of moving the anchor.
 *
 * @param {{at?: number}[]} [frames] frames in sheet order, oldest first (may be empty)
 * @returns {{count: number, offsets: number[], spanSec: number}} `offsets[i]` is
 *   seconds from the first finite `at` (clamped at 0, non-finite `at` -> 0);
 *   `spanSec` is the largest offset, 0 for an empty sheet or a single instant
 */
export function sheetTimeline(frames = []) {
  const list = Array.isArray(frames) ? frames : []
  const times = list.map((frame) => {
    const at = frame !== null && typeof frame === 'object' ? frame.at : undefined
    return Number.isFinite(at) ? at : null
  })
  const anchor = times.find((at) => at !== null) ?? 0
  const offsets = times.map((at) => (at === null ? 0 : Math.max(0, (at - anchor) / 1000)))
  return { count: list.length, offsets, spanSec: offsets.reduce((largest, offset) => Math.max(largest, offset), 0) }
}

/**
 * Format one cell's offset as the signed `+2.5s` stamp on its manifest line.
 *
 * The stamp is always `+`: it is a distance from the first cell, not a time of
 * day. Tenths are kept below ten seconds, where a flicker inside one second is
 * exactly what the sheet exists to show, and dropped from ten seconds on so the
 * per-cell lines stay short and aligned. A non-finite or negative input formats
 * as 0 instead of leaking `NaN` into a line the model reads.
 *
 * @param {number} seconds seconds since the first cell
 * @returns {string} `+2.5s` below ten seconds, `+13s` from ten seconds on
 */
export function formatOffsetSeconds(seconds) {
  const value = Number(seconds)
  const sec = Number.isFinite(value) && value > 0 ? value : 0
  return sec < 10 ? '+' + sec.toFixed(1) + 's' : '+' + Math.round(sec) + 's'
}

/**
 * Format the whole-sheet span for prose: `4.2 秒`, `13 秒`.
 *
 * A span is read as a duration in Chinese (` 秒` after the number, never `s`),
 * and follows the same tenths rule as the cell offsets: tenths under ten
 * seconds, whole seconds from ten seconds on.
 *
 * @param {number} seconds seconds covered by the sheet
 * @returns {string} `4.2 秒` below ten seconds, `13 秒` from ten seconds on
 */
export function formatSpanSeconds(seconds) {
  const value = Number(seconds)
  const sec = Number.isFinite(value) && value > 0 ? value : 0
  return sec < 10 ? sec.toFixed(1) + ' 秒' : Math.round(sec) + ' 秒'
}

/**
 * The one-line manifest header above a contact sheet: how many cells it holds,
 * how long the stretch is, and which way time runs.
 *
 * The header is read before the per-cell lines, so it has to answer what the
 * picture cannot: one instant or a sequence? The span uses the same formatting
 * rule as the `+X.Xs` offsets it introduces (`formatSpanSeconds`), so the header
 * and the per-cell stamps can never disagree about whether tenths are shown.
 * Cell count is clamped to the 0..9 cells a sheet can physically hold.
 *
 * @param {object} [input]
 * @param {number} [input.count] cells on the sheet (floored, clamped to 0..9)
 * @param {number} [input.spanSec] seconds from the first cell to the last
 * @returns {string} e.g. `共 9 格 · 整段跨度 12 秒 · 编号 1→9 为时间顺序（+Xs = 相对第 1 格）`
 */
export function sheetManifestHeader({ count = 0, spanSec = 0 } = {}) {
  const rawCount = Number(count)
  const cells = Math.min(9, Math.max(0, Number.isFinite(rawCount) ? Math.floor(rawCount) : 0))
  const rawSpan = Number(spanSec)
  const span = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 0
  return '共 ' + cells + ' 格 · 整段跨度 ' + formatSpanSeconds(span) + ' · 编号 1→' + cells + ' 为时间顺序（+Xs = 相对第 1 格）'
}
