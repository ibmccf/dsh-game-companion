/**
 * Explicit end-of-session phrases — the streamer saying "that's it for today".
 *
 * A wrap-up wake already fires when a title screen follows an ending, but the
 * 2026-12-07 run showed the goodbye can come *before* the title, or arrive while
 * the wrap-up was already spent: 14:40:36 said 「我们下游戏再见拜拜」 and the last
 * notice had gone out at 14:40:18. Nothing looked for the sentence itself.
 *
 * Only phrases that mean "this session is over" belong here. 「再见」 alone does
 * not: the same run had an in-game 「那再见了」 that was an ordinary farewell
 * between characters, and treating it as a stream ending would have closed the
 * session 4 minutes early.
 *
 * @module dsh-game-companion/lib/farewell
 */

/** A farewell is a short utterance, not a paragraph of dialogue. */
const FAREWELL_MAX_CHARS = 40

/** Longest framing allowed around the phrase ("那我们下游戏再见吧"). */
const FAREWELL_MARKERS = Object.freeze([
  { re: /下[个次]?游戏|下播|关播|收播|关直播间|收台/u, label: '下游戏' },
  { re: /(谢谢|感谢|多谢)[^。！？!?]{0,8}?(观看|收看|陪伴|支持)/u, label: '谢谢观看' },
  { re: /(今天|这次|本场|今晚)[^。！？!?]{0,4}?(播到底|到这里|到这儿|播到这|收工|结束)/u, label: '本场结束' },
  { re: /see\s+you\s+next\s+time|thanks\s+for\s+watching|that'?s\s+all\s+for\s+today/i, label: 'see you' },
])

/**
 * Find an explicit session-ending phrase in one OCR/ASR line.
 *
 * @param {unknown} text
 * @returns {{label: string, matched: string} | null}
 */
export function farewellMarkerOf(text) {
  const raw = String(text === undefined || text === null ? '' : text).normalize('NFKC')
  const line = raw.replace(/\s+/gu, ' ').trim()
  if (line === '' || line.length > FAREWELL_MAX_CHARS) return null
  for (const entry of FAREWELL_MARKERS) {
    const hit = line.match(entry.re)
    if (hit !== null) return { label: entry.label, matched: hit[0] }
  }
  return null
}

/** Boolean convenience wrapper. */
export function isFarewellLine(text) {
  return farewellMarkerOf(text) !== null
}
