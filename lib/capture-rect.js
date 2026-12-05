/**
 * Validity guard for the static `captureRect` pixel crop.
 *
 * `captureRect` is a fixed `x,y,w,h` inside the captured window, so it is only
 * correct for the window size it was measured against. If the player resizes the
 * window (or the page layout moves), the same numbers silently crop the wrong
 * slice — the frame keeps arriving, just wrong. This helper turns that silent
 * failure into a visible one: the rect is dropped and the caller gets a note to
 * show in `game_watch status`.
 *
 * Pure on purpose: the plugin reads config and state, this decides.
 */

/**
 * Parse `'x,y,w,h'`; returns null for anything unusable.
 * @param {unknown} value
 * @returns {number[]|null}
 */
export function parseRect(value) {
  if (typeof value !== 'string') return null
  const match = /^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$/.exec(value)
  if (match === null) return null
  const rect = match.slice(1).map((part) => Number(part))
  if (!rect.every(Number.isFinite)) return null
  if (rect[2] <= 8 || rect[3] <= 8) return null
  return rect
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
 * Decide whether the configured crop is still usable.
 *
 * @param {object} input
 * @param {unknown} input.rectString `captureRect` config value
 * @param {{width:number,height:number}|null} input.size capture size now
 * @param {{width:number,height:number}|null} input.anchor size the rect was first used at
 * @param {number} [input.tolerance] allowed size drift in pixels (default 4)
 * @returns {{rect:number[]|null, anchor:{width:number,height:number}|null, status:'off'|'active'|'stale-size'|'out-of-bounds'|'unknown-size', note:string}}
 */
export function resolveCaptureRect(input = {}) {
  const anchor = normalizeSize(input.anchor)
  const rect = parseRect(input.rectString)
  if (rect === null) return { rect: null, anchor, status: 'off', note: '' }

  const size = normalizeSize(input.size)
  if (size === null) {
    // No measured size yet (agent not started): keep the rect, but do not call it
    // verified.
    return {
      rect,
      anchor,
      status: 'unknown-size',
      note: '捕获尺寸未知，captureRect 暂未校验',
    }
  }

  const tolerance = Number.isFinite(input.tolerance) ? Math.max(0, Math.round(input.tolerance)) : 4
  if (anchor === null) {
    if (!inside(rect, size)) {
      return {
        rect: null,
        anchor: size,
        status: 'out-of-bounds',
        note: 'captureRect ' + rect.join(',') + ' 超出当前窗口 ' + describeSize(size) + '，已停用（用整帧）',
      }
    }
    return { rect, anchor: size, status: 'active', note: '' }
  }

  const sameSize = Math.abs(size.width - anchor.width) <= tolerance
    && Math.abs(size.height - anchor.height) <= tolerance
  if (!sameSize) {
    return {
      rect: null,
      anchor,
      status: 'stale-size',
      note: '窗口尺寸变了（captureRect 按 ' + describeSize(anchor) + ' 量的，现在是 '
        + describeSize(size) + '），已停用、改用整帧；请重新量一次',
    }
  }
  if (!inside(rect, size)) {
    return {
      rect: null,
      anchor,
      status: 'out-of-bounds',
      note: 'captureRect ' + rect.join(',') + ' 超出当前窗口 ' + describeSize(size) + '，已停用（用整帧）',
    }
  }
  return { rect, anchor, status: 'active', note: '' }
}
