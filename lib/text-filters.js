/**
 * What counts as "not story text" on the captured screen.
 *
 * Two independent filters, and they fail in opposite directions:
 *
 * - `isFormatNoise` — pure shapes: timecodes, "1080P", URLs, bare numbers. These
 *   can never be dialogue, so dropping them is safe.
 * - `isHostUi` — the Harness's own chrome (sidebar labels, the pet's config
 *   panel, task badges). Full-desktop capture reads it, and feeding "38 轮 145
 *   步·251 tok/s" to the model as a subtitle is how it once started commenting on
 *   its own token counter.
 *
 * There is deliberately no "watermark" word list: OCR mangles watermarks
 * (bilibili -> LiliLili), so a list cannot keep up — the repeat counter in the
 * plugin covers that case instead.
 *
 * Kept in one module so the bench can measure the same filter the plugin runs.
 *
 * @module dsh-game-companion/lib/text-filters
 */

/** Format-only noise that can never be a dialogue line. */
export const NOISE_LINE_RES = [
  /^\d{1,2}\s*[:：]\s*\d{2}(\s*[:：]\s*\d{2})?(\s*\/\s*\d{1,2}\s*[:：]\s*\d{2}(\s*[:：]\s*\d{2})?)?$/,
  /^\d{1,3}\s*[xX×]$/,
  /^(HD|SD|FHD|4K|UHD|1080P|720P)$/i,
  /^https?:\/\//i,
  /^[\d\s.,:：;；|/\\-]+$/,
]

/**
 * The harness's own interface words.
 *
 * Full-desktop capture sees DSH itself; none of this is ever game text.
 */
export const HOST_UI_RE = /DSH|盯屏|default-workspace|完全权限|调用指令|任务浮窗|新建会话|插件市场|自动化任务|本会话|缓存命中|深度求索|手动播报|通知播报|恢复默认|桌宠配置|采样间隔|变化阈值|识别引擎|上下文注入|费用明细|新建任务|工作区内修改/

/**
 * Lines that are pure puzzle material: numbers, symbols, Roman numerals.
 *
 * These are the lines `NOISE_LINE_RES` throws away because they can never be
 * dialogue — but in a puzzle game `2413` on screen is the whole point. Only used
 * by horror-puzzle mode, and only for *whole lines*: a sentence that happens to
 * contain a number stays in the subtitle channel.
 *
 * Kept separate from `NOISE_LINE_RES` so the existing pollution metric and the
 * watch-mode behaviour do not move at all.
 */
export const CLUE_LINE_RES = [
  /^\s*\d{2,8}\s*$/,                                       // a code / plate number
  /^\s*\d{1,3}(\s*[\s,，、/|-]\s*\d{1,3}){1,7}\s*$/,       // a short sequence of numbers
  /^\s*[零一二三四五六七八九十百千]{2,10}\s*$/,              // written-out number
  /^\s*(?=[MDCLXVI]{2,})[MDCLXVI]+\s*$/,                   // Roman numerals
  /^\s*[△▲▽▼○●□■◇◆★☆✦✧✕✖✚✜☥☾☽⚝⚹\d\s]{2,16}\s*$/,   // symbols, optionally with digits
]

/**
 * @param {string} text
 * @returns {boolean} true when the whole line is puzzle material, not dialogue
 */
export function isClueLine(text) {
  const line = String(text === undefined || text === null ? '' : text)
  if (line.trim() === '') return false
  return CLUE_LINE_RES.some((re) => re.test(line))
}

/**
 * @param {string} text
 * @returns {boolean} true when the line is a shape no dialogue can take
 */
export function isFormatNoise(text) {
  return NOISE_LINE_RES.some((re) => re.test(String(text)))
}

/**
 * @param {string} text
 * @returns {boolean} true when the line is the host's own interface
 */
export function isHostUi(text) {
  return HOST_UI_RE.test(String(text))
}
