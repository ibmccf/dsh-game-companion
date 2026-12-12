/**
 * The banter message, as one pure function.
 *
 * Shape it produces (line breaks are for reading; the message is one line):
 *
 *   [肥鱼实况·吐槽] 最近 30 秒的台词（带时间码）：[12:01:03] …… / [12:01:07] ……。
 *   你刚说过：……，不要重复这些梗或句式。
 *   <instruction>
 *   （把这句话以 🐟 开头。）
 *
 * Why the marker rule is appended here instead of living in the instruction: a
 * custom instruction that forgets it would still be sent, but the reply would
 * then not reach the pet at all (`petOnlyMarked` drops unmarked text), and the
 * failure is silent. Keeping it outside the configurable part removes the trap.
 *
 * @module dsh-game-companion/lib/banter
 */

/** The instruction used when the player has not written their own. */
export const DEFAULT_BANTER_INSTRUCTION =
  '前后若出现矛盾、预期落空或吹牛被打脸，优先吐这个反差。用一句吐槽回应，40 字以内，别复述原文，别剧透。'

/** Longest dialogue blob handed to the model. */
export const MATERIAL_LIMIT = 320
/** How many previous remarks are quoted back as "do not repeat". */
export const AVOID_LIMIT = 5
/** Longest single previous remark quoted back. */
export const AVOID_ITEM_CHARS = 40

/**
 * @param {object} input
 * @param {number} input.windowSec how many seconds the material covers
 * @param {string} input.material stamped dialogue lines joined with " / "
 * @param {string[]} [input.avoided] what the model said recently
 * @param {string} [input.instruction] the instruction; empty falls back to the default
 * @param {string} [input.marker] the pet marker, normally 🐟
 * @param {string} [input.extra] appended verbatim after the marker rule (e.g. the animation hint)
 * @returns {string}
 */
export function composeBanterMessage({
  windowSec,
  material = '',
  avoided = [],
  instruction = '',
  marker = '🐟',
  extra = '',
} = {}) {
  const body = String(material || '').trim().slice(0, MATERIAL_LIMIT)
  const said = (Array.isArray(avoided) ? avoided : [])
    .map((line) => String(line === undefined || line === null ? '' : line).trim())
    .filter((line) => line !== '')
    .slice(-AVOID_LIMIT)
    .map((line) => line.slice(0, AVOID_ITEM_CHARS))

  const head = '[肥鱼实况·吐槽] 最近 ' + Number(windowSec) + ' 秒的台词（带时间码）：' + body + '。'
  const avoid = said.length > 0
    ? '你刚说过：' + said.join(' / ') + '，不要重复这些梗或句式。'
    : ''
  const ask = String(instruction || '').trim() || DEFAULT_BANTER_INSTRUCTION
  const markerRule = marker ? '（把这句话以 ' + marker + ' 开头。）' : ''
  const tail = String(extra || '').trim()

  return head + avoid + ask + markerRule + tail
}
