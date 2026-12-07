/**
 * Generic completion markers — the end of a run, not the vocabulary of one game.
 *
 * The 2026-12-07 review of 《黑暗小红帽》 found the single worst miss of the run:
 * the screen said `TRUE END 3 「狼一样的男人」` and the companion answered as if
 * it had been sent back to a save/load screen. Nothing in the pipeline knew that
 * an ending card had appeared, so the wake was treated as an ordinary cut.
 *
 * What belongs in this module is only what every game shares: the words a build
 * prints when a run is over. Story words (a character, a place, "mother",
 * "grandmother") must never live here — those are the game's content, not the
 * medium's convention, and a list of them would be wrong for the next game.
 *
 * Two kinds of marker:
 *   - Latin cards:  END / TRUE END / BAD END 2 / ENDING / FIN / CLEAR / COMPLETE /
 *                   EPILOGUE / GAME OVER …
 *   - CJK cards:    结局 / 結局 / 真结局 / 终幕 / 终章 / 完结 / 通关 /
 *                   エンディング / エンド / クリア / エピローグ …
 *
 * A custom *ending name* ("迷途的森林") is deliberately not detectable here: it is
 * invented per game. Its structural neighbours are (narration → black screen →
 * return to title), which the segment tracker already sees; this module only
 * answers "does this line look like a completion card".
 *
 * Pure and dependency free so it can be replayed offline.
 *
 * @module dsh-game-companion/lib/ending-marker
 */

/** Longest line that can still be a completion card rather than dialogue. */
const CARD_MAX_CHARS = 28

/** Ending-card adjectives that qualify an END token. */
const QUALIFIERS = 'TRUE|TURE|BAD|GOOD|NORMAL|HAPPY|GREAT|PERFECT|SAD|DARK|DEAD|ANOTHER|ALTERNATIVE|FALSE'

/** Maps an adjective to the canonical label reported to the wake. */
const QUALIFIER_LABEL = Object.freeze({
  TRUE: 'TRUE END',
  TURE: 'TRUE END',
  BAD: 'BAD END',
  GOOD: 'GOOD END',
  NORMAL: 'NORMAL END',
  HAPPY: 'HAPPY END',
  GREAT: 'GREAT END',
  PERFECT: 'PERFECT END',
  SAD: 'SAD END',
  DARK: 'DARK END',
  DEAD: 'DEAD END',
  ANOTHER: 'ANOTHER END',
  ALTERNATIVE: 'ALTERNATIVE END',
  FALSE: 'FALSE END',
})

/** Standalone Latin tokens that mean "the run is over". */
const LATIN_BASE_RE = /(?:^|[^A-Z0-9])(END|ENDING|FIN|FINALE|FINIS|CLEAR|CLEARED|COMPLETE|COMPLETED|CONGRATULATIONS|EPILOGUE)[\s_-]*([0-9]*)(?=$|[^A-Z0-9])/

/** Qualified Latin cards, checked before the bare token. */
const LATIN_QUALIFIED_RE = new RegExp(
  '(?:^|[^A-Z0-9])(' + QUALIFIERS + ')[\\s_-]*END[\\s_-]*([0-9]*)(?=$|[^A-Z0-9])',
)

/**
 * CJK cards, most specific first.
 *
 * Each entry matches only inside a short line, so a dialogue sentence that
 * happens to contain 「结局」 is not turned into an ending card by itself.
 */
const CJK_MARKERS = Object.freeze([
  { re: /(?:真结局|真實結局|真結局|真实结局|完美结局|トゥルーエンド)/u, label: 'TRUE END' },
  { re: /(?:坏结局|壞結局|好结局|普通结局|隐藏结局|隱藏結局|悲惨结局|悲慘結局|バッドエンド|グッドエンド)/u, label: 'END' },
  { re: /(?:结局达成|結局達成|全结局|全結局)/u, label: 'ALL ENDS' },
  { re: /(?:结局|結局|终幕|終幕|终章|終章|完结|完結|通关|通關|エンディング|エンド|クリア|エピローグ)/u, label: 'ENDING' },
])

/**
 * Find a completion marker in one OCR/ASR line.
 *
 * @param {unknown} text
 * @returns {{marker: string, matched: string} | null}
 */
export function endingMarkerOf(text) {
  const raw = String(text === undefined || text === null ? '' : text).normalize('NFKC')
  const line = raw.replace(/\s+/gu, ' ').trim()
  if (line === '') return null
  // An ending card is a short card. A long line may quote the word inside dialogue.
  if (line.length > CARD_MAX_CHARS) return null
  const upper = line.toUpperCase()
  const qualified = upper.match(LATIN_QUALIFIED_RE)
  if (qualified !== null) {
    const canonical = QUALIFIER_LABEL[qualified[1]] || 'END'
    const digits = qualified[2] === '' ? '' : ' ' + qualified[2]
    return { marker: canonical + digits, matched: qualified[0].trim() }
  }
  const base = upper.match(LATIN_BASE_RE)
  if (base !== null) {
    const digits = base[2] === '' ? '' : ' ' + base[2]
    return { marker: base[1] + digits, matched: base[0].trim() }
  }
  for (const entry of CJK_MARKERS) {
    const hit = line.match(entry.re)
    if (hit === null) continue
    // A card sits alone on its line. 「这就是你的结局吗」 carries the word in the
    // middle of dialogue and must not be mistaken for one; ≤2 chars of framing on
    // either side keeps 「+ 结局」 and 「真结局」 while rejecting sentences.
    const before = line.slice(0, hit.index).trim()
    const after = line.slice(hit.index + hit[0].length).trim()
    if (before.length <= 2 && after.length <= 2) return { marker: entry.label, matched: hit[0] }
  }
  return null
}

/**
 * Boolean convenience wrapper.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isEndingCard(text) {
  return endingMarkerOf(text) !== null
}
