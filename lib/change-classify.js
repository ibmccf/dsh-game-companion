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
 * The row profile cannot see two shapes the watch meets every session: a small
 * patch that flips completely (an item appearing, a lever snapping down) changes
 * too few cells to reach `PARTIAL_WAKE`, and a thin repaint spread over the whole
 * frame covers neither a row nor the dialogue band. `blockStats` therefore also
 * measures where the changed cells clumped and how much of the grid moved at all,
 * and `classifyChange2` reports both next to the old kind.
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

/**
 * 单个 3x2 探测块里变化格到这个比例，就算「局部块突变」：屏幕某处整块换了样子
 * （道具出现/消失、机关触发、道具栏翻页），而零散噪点铺不满一整块。
 * 3x2 块是 6 格，0.34 要求 3 格（2/6 = 0.333 刚好不够）——取 0.34 而不是 1/3，
 * 就是为了卡掉「一块里两格小闪动」这种半吊子变化。
 */
export const LOCAL_CUT_SHARE = 0.34

/**
 * 整屏变化格到这个比例就算「显著变化面积」，不要求连成一片：整屏粒子、
 * 光照突变、文字整体换色按行看都是窄条，按面积看却已经不小。
 * 0.04 在 24x14 网格上约 13 格，只有 PARTIAL_WAKE 的 10% 的四成——
 * 它回答的是「面积够不够大」，不是单独拿来唤醒。
 */
export const AREA_CUT_SHARE = 0.04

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
 * Did one grid cell change by more than the tolerance?
 *
 * One predicate for every shape derived from the grid: if the row profile and
 * the block statistics judged the same cell differently, the timeline could call
 * one screen a cut for one rule and quiet for the other.
 *
 * @param {string} before `rrggbb` cell from the previous grid
 * @param {string} after `rrggbb` cell from this grid
 * @param {number} tolerance per-channel byte difference still treated as unchanged
 * @returns {boolean}
 */
function cellChanged(before, after, tolerance) {
  if (before === after) return false
  const [ar, ag, ab] = cellRgb(before)
  const [br, bg, bb] = cellRgb(after)
  return Math.abs(ar - br) > tolerance || Math.abs(ag - bg) > tolerance || Math.abs(ab - bb) > tolerance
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
    if (cellChanged(before[index], after[index], tolerance)) {
      counts[Math.floor(index / width)] += 1
    }
  }
  return counts
}

/**
 * Shares are reported to three decimals, like `extent`/`bandShare` in
 * `classifyChange`: a caller comparing a printed 0.333 against a 0.34 threshold
 * must not be told the screen hit a rule its own number says it missed.
 *
 * @param {number} hit changed cells inside the area
 * @param {number} total cells in the area
 * @returns {number} share in 0–1, rounded to three decimals
 */
function roundedShare(hit, total) {
  if (!(total > 0)) return 0
  return Number((hit / total).toFixed(3))
}

/**
 * Where the changed cells clumped, and how much of the grid changed at all.
 *
 * `rowCountsFromCells` answers "how tall is the change"; it cannot answer "is it
 * concentrated" or "how much of the frame moved". A block is 3x2 probe cells by
 * default — six cells, the smallest patch that still fits a real UI event — and
 * each block divides by its own cell count, so the clipped blocks at the right
 * and bottom edges are not permanently harder to fill than the inner ones.
 *
 * Unusable grids (not arrays, or a length that does not match cols x rows) get
 * zeroes instead of throwing or returning null: the sampler calls this from a
 * timed loop, and one bad frame must not break the watch. The zeroed result
 * reports no blocks at all, so it cannot be mistaken for "compared and nothing
 * moved".
 *
 * @param {string[]} before previous `rrggbb` probe grid
 * @param {string[]} after current `rrggbb` probe grid
 * @param {number} cols grid columns
 * @param {number} rows grid rows
 * @param {object} [options]
 * @param {number} [options.tolerance] per-channel byte difference treated as unchanged
 * @param {number} [options.blockCols] block width in cells
 * @param {number} [options.blockRows] block height in cells
 * @returns {{cols: number, rows: number, changed: number[], blocks: {c: number, r: number, changed: number, share: number}[], maxBlockShare: number, areaShare: number}}
 */
export function blockStats(before, after, cols, rows, { tolerance = 12, blockCols = 3, blockRows = 2 } = {}) {
  const width = Math.max(1, Math.round(Number(cols) || 1))
  const height = Math.max(1, Math.round(Number(rows) || 1))
  const total = width * height
  const empty = { cols: width, rows: height, changed: [], blocks: [], maxBlockShare: 0, areaShare: 0 }
  if (!Array.isArray(before) || !Array.isArray(after)) return empty
  if (before.length !== total || after.length !== total) return empty

  // 容差兜底：null/NaN 会让 Math.abs(...) > tolerance 恒为 false，把整屏判成静止，
  // 这比「用错容差」更糟——它是沉默的。采样回调传来的字段未必干净，统一收敛到 12。
  const limit = tolerance === null || !Number.isFinite(Number(tolerance)) ? 12 : Math.max(0, Number(tolerance))
  const blockWidth = Math.max(1, Math.round(Number(blockCols) || 1))
  const blockHeight = Math.max(1, Math.round(Number(blockRows) || 1))

  const changed = []
  for (let index = 0; index < total; index += 1) {
    if (cellChanged(before[index], after[index], limit)) changed.push(index)
  }

  const blockColCount = Math.ceil(width / blockWidth)
  const blockRowCount = Math.ceil(height / blockHeight)
  const hits = new Array(blockColCount * blockRowCount).fill(0)
  for (const index of changed) {
    const row = Math.floor(index / width)
    const col = index - row * width
    hits[Math.floor(row / blockHeight) * blockColCount + Math.floor(col / blockWidth)] += 1
  }

  const blocks = []
  let maxBlockShare = 0
  for (let r = 0; r < blockRowCount; r += 1) {
    const blockHeightHere = Math.min(blockHeight, height - r * blockHeight)
    for (let c = 0; c < blockColCount; c += 1) {
      const blockWidthHere = Math.min(blockWidth, width - c * blockWidth)
      const hit = hits[r * blockColCount + c]
      // 边缘块比内部块小：分母必须用块内实际格数，否则 13 列网格的最后一列
      // 永远凑不满名义上的 3x2，永远不命中「局部突变」。
      const share = roundedShare(hit, blockHeightHere * blockWidthHere)
      // 对外报告的与判定用的是同一个（已四舍五入的）值，避免报告 0.333 却判定命中 0.34。
      if (share > maxBlockShare) maxBlockShare = share
      blocks.push({ c, r, changed: hit, share })
    }
  }

  return { cols: width, rows: height, changed, blocks, maxBlockShare, areaShare: roundedShare(changed.length, total) }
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
 * `classifyChange` plus the two shape criteria the row profile cannot see.
 *
 * `classifyChange` only knows how many cells changed per row, so two real events
 * slip through: a small patch flipping completely (a key appearing, a lever
 * snapping down) never reaches `PARTIAL_WAKE`, and a thin repaint spread over the
 * whole frame covers neither a row nor the dialogue band. `blockStats` answers
 * the missing questions — "is one 3x2 block mostly new?" and "how much of the
 * frame changed at all?" — and this wrapper reports them next to the old answer.
 *
 * The old fields pass through untouched: `kind` is still `classifyChange`'s call
 * and every existing caller keeps the old contract. The two flags are additive
 * evidence, not a replacement for `shouldWake` (unchanged). Missing or
 * mismatched grids leave both flags false and never throw — this runs inside the
 * capture loop, where one bad frame must not stop the watch.
 *
 * @param {object} input same fields as `classifyChange`, plus the grids
 * @param {string[]|null} [input.cellsBefore] previous `rrggbb` probe grid
 * @param {string[]|null} [input.cellsAfter] current `rrggbb` probe grid
 * @param {number} [input.tolerance] per-cell channel tolerance for the block statistics
 * @param {number} [input.blockCols] block width in cells
 * @param {number} [input.blockRows] block height in cells
 * @returns {{kind: string, ratio: number, extent: number, bandShare: number, changedRows: number, cols: number, rows: number, localShare: number, areaShare: number, localCut: boolean, areaCut: boolean}}
 */
export function classifyChange2(input = {}) {
  // input 可能来自反序列化的采样记录，可能是 null 或非对象；退化成默认值，
  // 而不是让一次分类炸掉整个采样循环。
  const source = input !== null && typeof input === 'object' ? input : {}
  const base = classifyChange(source)
  // 网格缺失/长度不符时 blockStats 返回零值（详见其 JSDoc），这里不再重复判错，
  // localShare/areaShare 也就自然为 0，两个布尔判据自然为 false。
  const stats = blockStats(source.cellsBefore, source.cellsAfter, base.cols, base.rows, {
    tolerance: source.tolerance,
    blockCols: source.blockCols,
    blockRows: source.blockRows,
  })
  return {
    ...base,
    localShare: stats.maxBlockShare,
    areaShare: stats.areaShare,
    localCut: stats.maxBlockShare >= LOCAL_CUT_SHARE,
    areaCut: stats.areaShare >= AREA_CUT_SHARE,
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
