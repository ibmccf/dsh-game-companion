/**
 * Shape-aware change classification for the sampler.
 *
 * `changedRatio` answers "how much of the screen moved" with a single number.
 * That is enough to decide *whether* to save a frame, but not enough to decide
 * whether the motion deserves a wake-up: a subtitle line appearing, a scene cut
 * and a one-frame flash all read as "the picture changed". The companion needs
 * the difference, because subtitles are already covered by OCR while a cut is
 * the one moment a watcher should speak up.
 *
 * The shape used here is deliberately coarse: how many grid cells changed in
 * each row of the capture. That vertical profile separates the three cases and
 * is cheap on both capture paths — the native agent counts rows in C# while it
 * already diffs the grid, and the probe path derives the same profile from the
 * 24x14 colour grid. No pixels are kept between samples.
 *
 * Pure computation, no I/O, so every threshold here is unit-testable.
 *
 * @module dsh-game-companion/lib/change-classify
 */

/** Below this share of changed cells the screen is simply idle (noise, cursor). */
export const IDLE_RATIO = 0.004

/** Share of changed cells that must sit inside the dialogue band for a subtitle. */
export const OVERLAY_SHARE = 0.85

/** A change this large is a scene cut no matter where it sits. */
export const CUT_RATIO = 0.75

/** ...and this one is a cut when it also covers most of the capture's height. */
export const CUT_EXTENT = 0.7

/** Above this ratio the whole frame is new even if the change is thin. */
export const CUT_MIN_RATIO = 0.45

/**
 * `back` at or below this means "the picture came back to what it was two
 * samples ago", i.e. the sample in between was a flash, not a new scene.
 */
export const FLASH_BACK = 0.02

/**
 * A `partial` change smaller than this stays on the timeline but does not wake
 * the model: a walking sprite, a blinking "next" arrow or a cursor in a text box
 * is scene life, not an event worth interrupting the player for.
 */
export const PARTIAL_WAKE = 0.1

function clamp01(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(1, Math.max(0, number))
}

/**
 * Grid rows covered by a band given as vertical fractions.
 *
 * Rows are inclusive and always inside the grid, so an out-of-range config can
 * never produce a band that matches nothing.
 *
 * @param {number} bandTop fraction of the capture height (0 at the top)
 * @param {number} bandBottom fraction of the capture height
 * @param {number} rows grid rows
 * @returns {{first: number, last: number}} inclusive row index range
 */
export function bandRows(bandTop, bandBottom, rows) {
  const count = Math.max(1, Math.round(Number(rows) || 1))
  const top = clamp01(bandTop)
  const bottom = clamp01(bandBottom)
  const low = Math.min(top, bottom)
  const high = Math.max(top, bottom)
  const first = Math.min(count - 1, Math.max(0, Math.floor(low * count)))
  const last = Math.min(count - 1, Math.max(first, Math.ceil(high * count) - 1))
  return { first, last }
}

/** Parse one `rrggbb` cell from the probe grid. */
function cellRgb(hex) {
  const text = String(hex)
  return [
    parseInt(text.slice(0, 2), 16),
    parseInt(text.slice(2, 4), 16),
    parseInt(text.slice(4, 6), 16),
  ]
}

/**
 * Changed cells per row, derived from two probe grids (`rrggbb` strings).
 *
 * Same tolerance rule as `changedRatio`, so a row profile and the ratio always
 * describe the same set of cells.
 *
 * @param {string[]} before
 * @param {string[]} after
 * @param {number} cols
 * @param {number} rows
 * @param {number} [tolerance] per-channel byte difference treated as unchanged
 * @returns {number[]|null} one count per row, or null when the grids do not line up
 */
export function rowCountsFromCells(before, after, cols, rows, tolerance = 12) {
  const width = Math.max(1, Math.round(Number(cols) || 1))
  const height = Math.max(1, Math.round(Number(rows) || 1))
  if (!Array.isArray(before) || !Array.isArray(after)) return null
  if (before.length !== width * height || after.length !== width * height) return null
  const counts = new Array(height).fill(0)
  for (let index = 0; index < before.length; index += 1) {
    const a = before[index]
    const b = after[index]
    if (a === b) continue
    const [ar, ag, ab] = cellRgb(a)
    const [br, bg, bb] = cellRgb(b)
    if (Math.abs(ar - br) > tolerance || Math.abs(ag - bg) > tolerance || Math.abs(ab - bb) > tolerance) {
      counts[Math.floor(index / width)] += 1
    }
  }
  return counts
}

/**
 * Turn one sample's change into a kind the timeline can act on.
 *
 * - `none`    nothing worth recording (noise, cursor, a single stale cell)
 * - `overlay` the change is confined to the dialogue band: a subtitle, a prompt,
 *             a UI panel. Text, not a new scene — OCR covers it, so this must
 *             not cost a frame or a wake-up.
 * - `cut`     the picture was replaced: a scene change, a transition, a new room.
 * - `partial` something moved inside the scene (walking, a door, an item).
 * - `flash`   the picture came back to what it was two samples ago: a white
 *             flash, a menu blink, a screen-shake spike. Never a new scene.
 *
 * `rowCounts` may be null (a caller that only has the ratio). Then the decision
 * degrades to the old ratio-only rule and says so by returning `partial`/`cut`
 * without a shape, rather than inventing an overlay.
 *
 * @param {object} input
 * @param {number} input.ratio share of cells that changed, 0–1
 * @param {number[]|null} [input.rowCounts] changed cells per row
 * @param {number} [input.cols] grid columns (only needed with rowCounts)
 * @param {number} [input.rows] grid rows (defaults to rowCounts.length)
 * @param {number} [input.bandTop] dialogue band top, fraction of the capture
 * @param {number} [input.bandBottom] dialogue band bottom, fraction
 * @param {number|null} [input.back] ratio between the sample two steps back and this one
 * @param {number} [input.flashBack] `back` at or below this counts as a return
 * @returns {{kind: string, ratio: number, extent: number, bandShare: number, changedRows: number, cols: number, rows: number}}
 */
export function classifyChange({
  ratio = 0,
  rowCounts = null,
  cols = 24,
  rows = (Array.isArray(rowCounts) ? rowCounts.length : 14),
  bandTop = 0.55,
  bandBottom = 0.9,
  back = null,
  flashBack = FLASH_BACK,
} = {}) {
  const height = Math.max(1, Math.round(Number(rows) || 1))
  const width = Math.max(1, Math.round(Number(cols) || 1))
  const share = clamp01(ratio)
  const result = { kind: 'none', ratio: share, extent: 0, bandShare: 0, changedRows: 0, cols: width, rows: height }
  if (share < IDLE_RATIO) return result

  // A return to the previous scene outranks every shape rule: the odd sample out
  // was the flash, whatever it looked like.
  const returned = Number.isFinite(back) && Number(back) <= flashBack
  if (returned) return { ...result, kind: 'flash' }

  if (!Array.isArray(rowCounts) || rowCounts.length !== height) {
    // No shape available: keep the old behaviour rather than guess a category.
    return { ...result, kind: share >= CUT_MIN_RATIO ? 'cut' : 'partial' }
  }

  const band = bandRows(bandTop, bandBottom, height)
  let total = 0
  let inBand = 0
  let hit = 0
  for (let row = 0; row < height; row += 1) {
    const count = Math.max(0, Number(rowCounts[row]) || 0)
    total += count
    if (count > 0) hit += 1
    if (row >= band.first && row <= band.last) inBand += count
  }
  const bandShare = total === 0 ? 0 : inBand / total
  // A row counts as covered when at least a third of it moved; one changed cell
  // in every row must not read as a full-frame change.
  const covered = rowCounts.filter((count) => (Number(count) || 0) >= Math.max(1, width / 3)).length
  const extent = height === 0 ? 0 : covered / height

  let kind = 'partial'
  if (bandShare >= OVERLAY_SHARE && share < 0.5) kind = 'overlay'
  else if (share >= CUT_RATIO || (extent >= CUT_EXTENT && share >= CUT_MIN_RATIO)) kind = 'cut'

  return {
    kind,
    ratio: share,
    extent: Number(extent.toFixed(3)),
    bandShare: Number(bandShare.toFixed(3)),
    changedRows: hit,
    cols: width,
    rows: height,
  }
}

/**
 * Is this change worth interrupting the player for?
 *
 * The timeline keeps every kind — reading `game_events` later still shows the
 * subtitles and the small motions. Waking the model is the expensive, intrusive
 * decision, so it is reserved for a scene cut and for motion large enough to be
 * a real event inside the scene.
 *
 * @param {{kind: string, ratio: number}} change
 * @returns {boolean}
 */
export function shouldWake(change) {
  if (!change || typeof change.kind !== 'string') return false
  if (change.kind === 'cut') return true
  if (change.kind === 'partial') return Number(change.ratio) >= PARTIAL_WAKE
  return false
}

/** Short Chinese label for a kind, used by the timeline and the wake text. */
export function kindLabel(kind) {
  if (kind === 'cut') return '换镜'
  if (kind === 'overlay') return '文字变化'
  if (kind === 'flash') return '白闪'
  if (kind === 'partial') return '局部变化'
  return '变化'
}
