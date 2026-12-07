/**
 * Guard for the `captureRect` crop.
 *
 * The player moves and resizes the game window while playing. Position needs no
 * bookkeeping: the sampler re-reads the target's client rect on every tick, so a
 * moved window is followed for free. A crop measured in pixels is the only part
 * that goes stale, because those numbers were only correct at the size they were
 * measured against.
 *
 * Two forms are accepted:
 *   - `x,y,w,h` pixels, measured against the capture size at first use;
 *   - `x,y,w,h` fractions of the capture between 0 and 1, e.g.
 *     `0.078,0.329,0.442,0.421`.
 *
 * A fraction is reinterpreted against the current size every frame, so it
 * follows a resize and a DPI change without re-measuring. A pixel crop is scaled
 * by the size ratio instead of being dropped, which keeps it over the same part
 * of the window; only an unusable result falls back to the whole frame, and then
 * a note says why.
 *
 * Pure on purpose: the plugin reads config and state, this decides.
 */

/** Integer parts only: a decimal means the player meant fractions. */
const INTEGER = /^\d+$/
/** Number with an optional fraction part: `0.5`, `.5`, `1`, `12`. */
const NUMBER = /^(?:\d+(?:\.\d+)?|\.\d+)$/
/** Rounding slack when a fraction ends exactly on the far edge. */
const EPSILON = 1e-9
/** A crop narrower or shorter than this is treated as unusable. */
const MIN_SIDE = 8

/**
 * Parse a rect string into its mode and raw values.
 *
 * `x,y,w,h` with all four parts between 0 and 1 is the fractional form, except
 * the integer spelling `0,0,1,1` which can only mean "the whole frame". Anything
 * else with integers is a pixel crop.
 *
 * @param {unknown} value
 * @returns {{mode:'absolute'|'fraction', values:number[]}|null}
 */
export function parseRectSpec(value) {
  if (typeof value !== 'string') return null
  const parts = value.split(',').map((part) => part.trim())
  if (parts.length !== 4 || !parts.every((part) => NUMBER.test(part))) return null
  const values = parts.map(Number)
  if (!values.every(Number.isFinite)) return null
  const [x, y, w, h] = values
  if (parts.every((part) => INTEGER.test(part))) {
    // Integers: a pixel crop, unless it is too small to be one. `0,0,1,1` is the
    // whole-frame fraction; a 2x2 px crop is useless either way.
    if (w > MIN_SIDE && h > MIN_SIDE) return { mode: 'absolute', values }
    if (w > 0 && h > 0 && values.every((part) => part <= 1)) return { mode: 'fraction', values }
    return null
  }
  if (w > 0 && h > 0 && values.every((part) => part <= 1)
    && x + w <= 1 + EPSILON && y + h <= 1 + EPSILON) return { mode: 'fraction', values }
  return null
}

/**
 * Parse `'x,y,w,h'`; returns null for anything unusable.
 * Kept for callers that only need the numbers.
 * @param {unknown} value
 * @returns {number[]|null}
 */
export function parseRect(value) {
  const spec = parseRectSpec(value)
  return spec === null ? null : spec.values
}

/** @param {unknown} size @returns {{width:number,height:number}|null} */
export function normalizeSize(size) {
  if (size === null || typeof size !== 'object') return null
  const width = Math.round(Number(size.width))
  const height = Math.round(Number(size.height))
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  return { width, height }
}

/** @param {{width:number,height:number}} size */
export function describeSize(size) {
  return size === null ? '?' : size.width + 'x' + size.height
}

/** @param {number[]} rect @param {{width:number,height:number}} size */
function inside(rect, size) {
  const [x, y, w, h] = rect
  return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= size.width && y + h <= size.height
}

/**
 * Map a fraction of the frame onto the current capture size.
 * @param {number[]} values
 * @param {{width:number,height:number}} size
 * @returns {number[]}
 */
function scaleFraction(values, size) {
  const [fx, fy, fw, fh] = values
  const x = Math.round(fx * size.width)
  const y = Math.round(fy * size.height)
  const w = Math.max(0, Math.min(Math.round(fw * size.width), size.width - x))
  const h = Math.max(0, Math.min(Math.round(fh * size.height), size.height - y))
  return [x, y, w, h]
}

/**
 * Keep a pixel rect over the same part of a resized window.
 * @param {number[]} rect
 * @param {{width:number,height:number}} anchor size the rect was measured at
 * @param {{width:number,height:number}} size size now
 * @returns {number[]}
 */
function rescale(rect, anchor, size) {
  const sx = size.width / anchor.width
  const sy = size.height / anchor.height
  const x = Math.min(size.width, Math.round(rect[0] * sx))
  const y = Math.min(size.height, Math.round(rect[1] * sy))
  const w = Math.max(0, Math.min(Math.round(rect[2] * sx), size.width - x))
  const h = Math.max(0, Math.min(Math.round(rect[3] * sy), size.height - y))
  return [x, y, w, h]
}

/** A fractional crop: no anchor, because the numbers are size-independent. */
function resolveFraction(values, size) {
  if (size === null) {
    return { rect: null, anchor: null, status: 'unknown-size', note: '捕获尺寸未知，比例裁切下一帧再换算' }
  }
  const rect = scaleFraction(values, size)
  if (rect[2] < MIN_SIDE || rect[3] < MIN_SIDE) {
    return {
      rect: null,
      anchor: null,
      status: 'out-of-bounds',
      note: '比例裁切在 ' + describeSize(size) + ' 上只有 ' + rect[2] + '×' + rect[3] + ' 像素，太小了（用整帧）',
    }
  }
  return { rect, anchor: null, status: 'active', note: '' }
}

/** A pixel crop: correct at `anchor`, scaled (not dropped) after a resize. */
function resolvePixels(values, size, anchor, tolerance) {
  if (size === null) {
    // No measured size yet (agent not started): keep the rect, but do not call it
    // verified.
    return {
      rect: values,
      anchor,
      status: 'unknown-size',
      note: '捕获尺寸未知，captureRect 暂未校验',
    }
  }

  if (anchor === null) {
    if (!inside(values, size)) {
      // Not anchored: a rect that never fit was never measured, and rescaling it
      // later would just clamp a wrong number into a plausible-looking crop.
      return {
        rect: null,
        anchor: null,
        status: 'out-of-bounds',
        note: 'captureRect ' + values.join(',') + ' 超出当前窗口 ' + describeSize(size) + '，已停用（用整帧）',
      }
    }
    return { rect: values, anchor: size, status: 'active', note: '' }
  }

  const sameSize = Math.abs(size.width - anchor.width) <= tolerance
    && Math.abs(size.height - anchor.height) <= tolerance
  if (!sameSize) {
    const scaled = rescale(values, anchor, size)
    if (scaled[2] < MIN_SIDE || scaled[3] < MIN_SIDE) {
      return {
        rect: null,
        anchor,
        status: 'out-of-bounds',
        note: '窗口从 ' + describeSize(anchor) + ' 变成 ' + describeSize(size)
          + '，按比例缩放后只剩 ' + scaled[2] + '×' + scaled[3] + ' 像素，已停用（用整帧）',
      }
    }
    // `anchor` stays the size the numbers were measured at: the config still
    // holds those numbers, so every call must scale from the same reference.
    return {
      rect: scaled,
      anchor,
      status: 'active',
      scaled: true,
      note: '窗口从 ' + describeSize(anchor) + ' 变成 ' + describeSize(size)
        + '，captureRect 已按比例缩放为 ' + scaled.join(','),
    }
  }

  if (!inside(values, size)) {
    return {
      rect: null,
      anchor,
      status: 'out-of-bounds',
      note: 'captureRect ' + values.join(',') + ' 超出当前窗口 ' + describeSize(size) + '，已停用（用整帧）',
    }
  }
  return { rect: values, anchor, status: 'active', note: '' }
}

/**
 * Decide which rectangle, if any, this frame should be cropped to.
 *
 * @param {object} input
 * @param {unknown} input.rectString `captureRect` config value
 * @param {{width:number,height:number}|null} input.size capture size now
 * @param {{width:number,height:number}|null} input.anchor size a pixel rect was measured at
 * @param {number} [input.tolerance] allowed size drift in pixels (default 4)
 * @returns {{rect:number[]|null, anchor:{width:number,height:number}|null, status:'off'|'active'|'out-of-bounds'|'unknown-size', scaled?:true, note:string}}
 */
export function resolveCaptureRect(input = {}) {
  const spec = parseRectSpec(input.rectString)
  const anchor = normalizeSize(input.anchor)
  if (spec === null) return { rect: null, anchor, status: 'off', note: '' }

  const size = normalizeSize(input.size)
  if (spec.mode === 'fraction') return resolveFraction(spec.values, size)

  const tolerance = Number.isFinite(input.tolerance) ? Math.max(0, Math.round(input.tolerance)) : 4
  return resolvePixels(spec.values, size, anchor, tolerance)
}
