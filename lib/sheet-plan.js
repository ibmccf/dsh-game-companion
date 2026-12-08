/**
 * Contact-sheet geometry policy and the two-image wake attachment plan.
 *
 * SKELETON ONLY — nothing calls this yet, so today's behaviour is unchanged.
 * The wiring steps, switch names and acceptance live in
 * `docs/P0_IMPLEMENTATION_PLAN.md` (items P0-1 and P0-3).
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
      : [...candidates].reverse().find((item) => item.meetsTarget) ?? candidates[0]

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
