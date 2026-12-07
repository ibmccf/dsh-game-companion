/**
 * Locate the video/game box inside a coarse RGB grid of the window.
 *
 * The window is not always the game. Players watch playthroughs in a browser,
 * where a 1280-wide window holds a ~570-wide player plus navigation, title,
 * playlist and comments; the crop that was right for one page layout is wrong
 * after a tab switch, a zoom step or a scroll. Geometry cannot tell us where the
 * picture went, but content can: the page background is one flat colour, and the
 * player is the largest solid block that is not that colour.
 *
 * The grid arrives from the capture agent (`density`: 64x36 average RGB cells of
 * the current frame). Everything here is pure so the relocation policy is
 * testable without a screen.
 *
 * @module dsh-game-companion/lib/video-box
 */

/** Defaults tuned on a 1280x760 browser window holding a 566x320 player. */
export const BOX_DEFAULTS = Object.freeze({
  /** Per-channel distance from the page background that counts as content. */
  delta: 40,
  /** Border ring (cells) used to estimate the page background. */
  ring: 1,
  /** Smaller than this and it is a thumbnail, not the player. */
  minAreaShare: 0.05,
  /** Bigger than this and the "box" is the whole window: no crop needed. */
  maxAreaShare: 0.92,
  minAspect: 1.05,
  maxAspect: 2.6,
  /** Component cells / bounding-box cells: text rows and icons score low. */
  minFill: 0.5,
  /** Morphological opening, in cells: removes one-cell noise such as a divider. */
  open: 1,
})

const CHANNELS = 3

function pick(cells, index) {
  return [cells[index * CHANNELS], cells[index * CHANNELS + 1], cells[index * CHANNELS + 2]]
}

function median(values) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 0 ? Math.round((sorted[middle - 1] + sorted[middle]) / 2) : sorted[middle]
}

/**
 * Estimate the page background from the window's border ring.
 *
 * The nav bar and the outer margins are page background in every layout worth
 * relocating; a game that fills the window makes the ring part of the picture,
 * and then no single "background" exists and the detector should find nothing.
 *
 * @param {Uint8Array} cells `gw * gh * 3` bytes
 * @param {number} gw
 * @param {number} gh
 * @param {number} [ring]
 * @returns {number[]} `[r, g, b]`
 */
export function backgroundOf(cells, gw, gh, ring = BOX_DEFAULTS.ring) {
  const width = Math.max(1, Math.min(gw, ring))
  const height = Math.max(1, Math.min(gh, ring))
  const red = []
  const green = []
  const blue = []
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      const border = x < width || y < height || x >= gw - width || y >= gh - height
      if (!border) continue
      const [r, g, b] = pick(cells, y * gw + x)
      red.push(r)
      green.push(g)
      blue.push(b)
    }
  }
  return [median(red), median(green), median(blue)]
}

/**
 * One flag per cell: is this cell unlike the page background?
 * @param {Uint8Array} cells
 * @param {number} gw
 * @param {number} gh
 * @param {number[]} background
 * @param {number} [delta]
 * @returns {Uint8Array}
 */
export function contentMask(cells, gw, gh, background, delta = BOX_DEFAULTS.delta) {
  const mask = new Uint8Array(gw * gh)
  const [br, bg, bb] = background
  for (let index = 0; index < gw * gh; index += 1) {
    const [r, g, b] = pick(cells, index)
    const distance = Math.max(Math.abs(r - br), Math.abs(g - bg), Math.abs(b - bb))
    mask[index] = distance > delta ? 1 : 0
  }
  return mask
}

/** Erode with a 3x3 kernel (a cell survives only with all eight neighbours). */
function erode(mask, gw, gh) {
  const out = new Uint8Array(gw * gh)
  for (let y = 1; y < gh - 1; y += 1) {
    for (let x = 1; x < gw - 1; x += 1) {
      if (mask[y * gw + x] === 0) continue
      let solid = true
      for (let dy = -1; dy <= 1 && solid; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (mask[(y + dy) * gw + (x + dx)] === 0) { solid = false; break }
        }
      }
      if (solid) out[y * gw + x] = 1
    }
  }
  return out
}

/** Dilate with a 3x3 kernel. */
function dilate(mask, gw, gh) {
  const out = new Uint8Array(gw * gh)
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      if (mask[y * gw + x] === 0) continue
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy
        if (ny < 0 || ny >= gh) continue
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx
          if (nx < 0 || nx >= gw) continue
          out[ny * gw + nx] = 1
        }
      }
    }
  }
  return out
}

/**
 * Connected components (4-connectivity) of a cell mask.
 * @param {Uint8Array} mask
 * @param {number} gw
 * @param {number} gh
 * @returns {{count:number, x:number, y:number, w:number, h:number, fill:number}[]} boxes in cells
 */
export function components(mask, gw, gh) {
  const seen = new Uint8Array(gw * gh)
  const found = []
  for (let start = 0; start < gw * gh; start += 1) {
    if (mask[start] === 0 || seen[start] === 1) continue
    let count = 0
    let x0 = gw
    let y0 = gh
    let x1 = -1
    let y1 = -1
    const stack = [start]
    seen[start] = 1
    while (stack.length > 0) {
      const index = stack.pop()
      const x = index % gw
      const y = (index - x) / gw
      count += 1
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
      const neighbours = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]
      for (const [nx, ny] of neighbours) {
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue
        const next = ny * gw + nx
        if (mask[next] === 0 || seen[next] === 1) continue
        seen[next] = 1
        stack.push(next)
      }
    }
    const w = x1 - x0 + 1
    const h = y1 - y0 + 1
    found.push({ count, x: x0, y: y0, w, h, fill: count / Math.max(1, w * h) })
  }
  return found
}

/** Distance between two box centres, in cells. */
function centreDistance(a, b) {
  const ax = a.x + a.w / 2
  const ay = a.y + a.h / 2
  const bx = b.x + b.w / 2
  const by = b.y + b.h / 2
  return Math.hypot(ax - bx, ay - by)
}

/**
 * Find the picture box.
 *
 * @param {object} input
 * @param {Uint8Array} input.cells `gw * gh * 3` bytes of average RGB
 * @param {number} input.gw
 * @param {number} input.gh
 * @param {number[]|null} [input.previous] last accepted box as fractions
 * @param {number} [input.sourceWidth] captured frame width in pixels
 * @param {number} [input.sourceHeight] captured frame height in pixels
 * @param {object} [input.options] overrides for BOX_DEFAULTS
 * @returns {{x:number, y:number, w:number, h:number}|null} bounding box in cells
 */
export function findBox({ cells, gw, gh, previous = null, sourceWidth = gw, sourceHeight = gh, options = {} }) {
  if (!(cells instanceof Uint8Array)) return null
  if (!Number.isInteger(gw) || !Number.isInteger(gh)) return null
  if (gw < 8 || gh < 8 || cells.length !== gw * gh * CHANNELS) return null
  const settings = { ...BOX_DEFAULTS, ...options }
  const background = backgroundOf(cells, gw, gh, settings.ring)
  const mask = contentMask(cells, gw, gh, background, settings.delta)
  const opened = settings.open > 0 ? dilate(erode(mask, gw, gh), gw, gh) : mask
  const frameArea = gw * gh
  const cellAspect = sourceWidth > 0 && sourceHeight > 0 ? (sourceWidth / gw) / (sourceHeight / gh) : 1
  const candidates = components(opened, gw, gh).filter((box) => {
    const share = (box.w * box.h) / frameArea
    if (share < settings.minAreaShare || share > settings.maxAreaShare) return false
    if (box.fill < settings.minFill) return false
    const aspect = (box.w / box.h) * cellAspect
    if (aspect < settings.minAspect || aspect > settings.maxAspect) return false
    // A box glued to three or four edges is the window itself, not a picture.
    const edges = (box.x === 0 ? 1 : 0) + (box.y === 0 ? 1 : 0)
      + (box.x + box.w >= gw ? 1 : 0) + (box.y + box.h >= gh ? 1 : 0)
    return edges < 3
  })
  if (candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]

  const previousCells = previous === null
    ? null
    : { x: previous[0] * gw, y: previous[1] * gh, w: previous[2] * gw, h: previous[3] * gh }
  if (previousCells !== null) {
    // Prefer the candidate closest to the last accepted box: when a sidebar card
    // is as big as the player, continuity is the only discriminator.
    const near = candidates.filter((box) => centreDistance(box, previousCells) <= Math.max(3, gw * 0.25))
    if (near.length > 0) return near.reduce((best, box) => (box.w * box.h > best.w * best.h ? box : best))
  }
  return candidates.reduce((best, box) => (box.w * box.h > best.w * best.h ? box : best))
}

/**
 * Convert a cell box to fractions of the frame, using cell outer edges.
 * @param {{x:number,y:number,w:number,h:number}} box
 * @param {number} gw
 * @param {number} gh
 * @returns {number[]} `[fx, fy, fw, fh]`
 */
export function fractionsOf(box, gw, gh) {
  return [box.x / gw, box.y / gh, box.w / gw, box.h / gh]
}

/**
 * Share of the smaller rect covered by the other, for fraction rects.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} 0–1
 */
export function overlapShare(a, b) {
  const left = Math.max(a[0], b[0])
  const top = Math.max(a[1], b[1])
  const right = Math.min(a[0] + a[2], b[0] + b[2])
  const bottom = Math.min(a[1] + a[3], b[1] + b[3])
  const width = Math.max(0, right - left)
  const height = Math.max(0, bottom - top)
  const smaller = Math.min(a[2] * a[3], b[2] * b[3])
  return smaller <= 0 ? 0 : (width * height) / smaller
}

/** Two fraction rects that describe the same box within `tolerance` of the frame. */
export function sameBox(a, b, tolerance = 0.04) {
  if (!a || !b) return false
  return Math.abs(a[0] - b[0]) <= tolerance
    && Math.abs(a[1] - b[1]) <= tolerance
    && Math.abs(a[2] - b[2]) <= tolerance
    && Math.abs(a[3] - b[3]) <= tolerance
}

/**
 * Hysteresis for adopting a detected box.
 *
 * Two matching observations filter transient candidates. A detection that
 * agrees with the current box changes nothing.
 *
 * @param {object} input
 * @param {number[]|null} input.detected
 * @param {number[]|null} [input.confirmed]
 * @param {number[]|null} [input.pending]
 * @param {number} [input.tolerance]
 * @returns {{confirmed:number[]|null, pending:number[]|null, changed:boolean}}
 */
export function nextRelocation({ detected, confirmed = null, pending = null, tolerance = 0.04 }) {
  if (!detected) return { confirmed, pending: null, changed: false }
  if (confirmed && sameBox(detected, confirmed, tolerance)) {
    return { confirmed, pending: null, changed: false }
  }
  if (pending && sameBox(detected, pending, tolerance)) {
    return { confirmed: detected, pending: null, changed: true }
  }
  return { confirmed, pending: detected, changed: false }
}
