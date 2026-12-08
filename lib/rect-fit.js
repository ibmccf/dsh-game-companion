/**
 * Validation for a model-written `captureRect`.
 *
 * Why this is its own module: every rule here is a sentence the model can be
 * told ("面积 15%–95%、宽高比 0.5–2.6、差得不够大就别写"), and a rule that only
 * exists inside the capture loop cannot be tested without a screen. Keeping the
 * arithmetic pure means the reject reasons are unit-tested, and the caller only
 * decides what to do with them.
 *
 * All rectangles are `[x, y, w, h]` fractions of the capture (0–1). Pixels are
 * refused on purpose: a pixel rect is anchored to one window size, while the
 * fractions survive a resize, a DPI change and a zoom step.
 *
 * @module dsh-game-companion/lib/rect-fit
 */

/** 面积、宽高比与抖动的默认阈值，和 Host schema 的默认值一致。 */
export const RECT_LIMITS = Object.freeze({
  minArea: 0.15,
  maxArea: 0.95,
  aspectMin: 0.5,
  aspectMax: 2.6,
  minIoU: 0.85,
})

function round4(value) {
  return Number(Number(value).toFixed(4))
}

/**
 * 读一个阈值，坏值回落到默认。
 *
 * 单独写这个是因为 `Number(null)` 是 0 而不是 NaN：直接把 null 交给 `Number.isFinite`
 * 会把「没填」读成「上限为 0」，于是每一帧都被判 too-large。
 *
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function pickLimit(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

/**
 * 两个比例的框的交并比。
 *
 * 非法输入返回 0：调用方拿它和 `minIoU` 比较，0 表示"和现在的框毫无关系"，
 * 对写入决策来说就是"该写"，不会把坏数据变成"不用写"。
 *
 * @param {number[]|null} a
 * @param {number[]|null} b
 * @returns {number} 0–1
 */
export function intersectionOverUnion(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 4 || b.length !== 4) return 0
  const [ax, ay, aw, ah] = a.map(Number)
  const [bx, by, bw, bh] = b.map(Number)
  if (![ax, ay, aw, ah, bx, by, bw, bh].every((n) => Number.isFinite(n))) return 0
  if (aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return 0
  const left = Math.max(ax, bx)
  const top = Math.max(ay, by)
  const right = Math.min(ax + aw, bx + bw)
  const bottom = Math.min(ay + ah, by + bh)
  const overlap = Math.max(0, right - left) * Math.max(0, bottom - top)
  const union = aw * ah + bw * bh - overlap
  return union > 0 ? overlap / union : 0
}

/**
 * 把 `"0.14,0.28,0.73,0.45"` 或 `[0.14, 0.28, 0.73, 0.45]` 读成四个数。
 *
 * 全角逗号、空格、换行都当分隔符：模型复述自己上一句时经常混着写。读不成四个
 * 有限的数就是 null，交给调用方回 `bad-rect`。
 *
 * @param {string|number[]} raw
 * @returns {number[]|null}
 */
export function parseFractionRect(raw) {
  let values
  if (Array.isArray(raw)) values = raw.map(Number)
  else if (typeof raw === 'string') values = raw.split(/[,，\s]+/).filter((part) => part !== '').map(Number)
  else return null
  if (values.length !== 4 || !values.every((n) => Number.isFinite(n))) return null
  return values
}

/**
 * 检查一个候选框，返回是否接受以及拒绝理由。
 *
 * 顺序是有意的：先结构化（能不能读成四个数），再范围（像不像比例），再几何
 * （在不在画面里、面积、宽高比），最后才比较抖动。这样模型收到的第一个理由
 * 就是最该改的那一条。
 *
 * @param {object} input
 * @param {string|number[]} input.rect
 * @param {number[]|null} [input.current] 当前生效的框
 * @param {object} [input.limits] 覆盖 RECT_LIMITS
 * @returns {{ok: boolean, reason: string, rect?: number[]}}
 */
export function validateCaptureRect(input = {}) {
  const limits = { ...RECT_LIMITS, ...(input.limits && typeof input.limits === 'object' ? input.limits : {}) }
  const parsed = parseFractionRect(input.rect)
  if (parsed === null) return { ok: false, reason: 'bad-rect' }
  const [x, y, w, h] = parsed
  // 宽高不是正数先拦下：这比"看起来像像素"更根本，模型要改的是框本身。
  if (w <= 0 || h <= 0) return { ok: false, reason: 'bad-size' }
  // 超过 1.5 基本可以断定是像素（或是把 0–100 当成了比例）。
  if (parsed.some((n) => n > 1.5)) return { ok: false, reason: 'not-fractions' }
  if (x < 0 || y < 0 || x + w > 1.0001 || y + h > 1.0001) return { ok: false, reason: 'out-of-bounds' }
  const area = w * h
  const minArea = pickLimit(limits.minArea, RECT_LIMITS.minArea)
  const maxArea = pickLimit(limits.maxArea, RECT_LIMITS.maxArea)
  if (area < minArea) return { ok: false, reason: 'too-small' }
  if (area > maxArea) return { ok: false, reason: 'too-large' }
  const aspect = w / h
  const aspectMin = pickLimit(limits.aspectMin, RECT_LIMITS.aspectMin)
  const aspectMax = pickLimit(limits.aspectMax, RECT_LIMITS.aspectMax)
  if (aspect < aspectMin) return { ok: false, reason: 'too-tall' }
  if (aspect > aspectMax) return { ok: false, reason: 'too-wide' }
  const candidate = [round4(x), round4(y), round4(w), round4(h)]
  const current = Array.isArray(input.current) && input.current.length === 4 ? input.current : null
  const minIoU = pickLimit(limits.minIoU, RECT_LIMITS.minIoU)
  if (current !== null && intersectionOverUnion(candidate, current) >= minIoU) {
    return { ok: false, reason: 'jitter', rect: current }
  }
  return { ok: true, reason: 'ok', rect: candidate }
}
