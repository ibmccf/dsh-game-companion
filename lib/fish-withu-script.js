/**
 * Fish with U (鱼你一起) script translation.
 *
 * The companion's six trailing tags (吓/困/吃/乐/尬/疑) are the interface the
 * model already knows; her public language wants an `emotion` parameter and
 * inline `〔cue〕` body instructions. This module is the whole translation, kept
 * pure so a session review can replay it offline.
 *
 * Three constraints come from her syntax manual (dsh-fish-withu docs/SCRIPT.md):
 *
 *  - `emotion` must be one of the seven words she accepts
 *    (happy/sad/angry/fearful/disgusted/surprised/calm). A value she does not
 *    know is forwarded to the speech API as-is, and a voice that does not
 *    support it fails the whole synthesis — so `puzzled` (尬) and `curious`
 *    (疑) must stay unsent and be carried by a cue instead.
 *  - A cue is hidden from the bubble but still counts toward her
 *    `bubbleMaxChars` (26 by default), so a watch line is shaped shorter before
 *    the cue is added; a puzzle line is not shortened at all, because losing
 *    half a hint is worse than letting her split it into two bubbles.
 *  - `#` and `>` never survive the bubble cleaner (`cleanPetText`), so a
 *    `<#pause#>` cannot be inserted here. The plan rejects pauses for exactly
 *    that reason.
 *
 * @module dsh-game-companion/lib/fish-withu-script
 */
import { graphemeLength } from './pet-contract.js'

/** The only emotion words her service and MiniMax voices accept. */
export const FISH_WITHU_EMOTIONS = Object.freeze([
  'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm',
])

/**
 * dsh-pet animation name → her script.
 *
 * Keyed by the animation the six tags already produce (`lib/pet-tag.js`), so the
 * table cannot drift from the tag whitelist without the alignment test failing.
 *
 * `emotion: ''` means "send none": her enum has no puzzled/curious, and pushing
 * a near-synonym would change the voice rather than describe the scene.
 * `tone` is only used when the tone switch is on: it is an audible interjection,
 * not a bubble ornament.
 */
export const FISH_WITHU_SCRIPT = Object.freeze({
  被吓一跳: { emotion: 'surprised', cue: '〔＞＜〕', tone: '(喘气)' },
  哈欠连天: { emotion: 'calm', cue: '〔闭眼〕', tone: '(叹气)' },
  吃白饭: { emotion: 'happy', cue: '〔微笑〕', tone: '' },
  悠闲哼歌: { emotion: 'happy', cue: '〔得意〕', tone: '(轻笑)' },
  女仆屈膝礼仪: { emotion: '', cue: '〔冷汗〕', tone: '(清嗓子)' },
  东张西望: { emotion: '', cue: '〔圈圈眼〕', tone: '' },
})

/**
 * A puzzle hint's gesture: glasses (reading the clue) then a raised index finger
 * (making the point). Two tokens in one cue, which her parser accepts.
 */
export const FISH_WITHU_PUZZLE_CUE = '〔眼镜 竖食指〕'

/** Her standalone emotion word → her script emotion word, where they overlap. */
const EMOTION_FALLBACK = Object.freeze({
  happy: 'happy',
  sad: 'sad',
  angry: 'angry',
  fearful: 'fearful',
  disgusted: 'disgusted',
  surprised: 'surprised',
  calm: 'calm',
})

/** The script row for one dsh-pet animation name, or null. */
function rowOf(animation) {
  return typeof animation === 'string' && Object.hasOwn(FISH_WITHU_SCRIPT, animation)
    ? FISH_WITHU_SCRIPT[animation]
    : null
}

/**
 * The marker text that goes in front of a bubble, or ''.
 *
 * @param {object} [options]
 * @param {string|null} [options.animation] dsh-pet animation name
 * @param {'fish'|'puzzle'|'fact'} [options.marker]
 * @param {boolean} [options.wantScript] master switch
 * @param {boolean} [options.wantTone] interjection switch
 * @param {boolean} [options.first] first bubble of a multi-bubble reply
 * @returns {string}
 */
export function fishWithuPrefix({
  animation = null,
  marker = 'fish',
  wantScript = true,
  wantTone = false,
  first = true,
} = {}) {
  if (!wantScript || !first) return ''
  if (marker === 'puzzle') return FISH_WITHU_PUZZLE_CUE
  if (marker !== 'fish') return ''
  const row = rowOf(animation)
  if (row === null) return ''
  const tone = wantTone && row.tone ? row.tone : ''
  return (row.cue || '') + tone
}

/**
 * The grapheme budget to shape a bubble with, so the cue still fits afterwards.
 *
 * Every marker is bounded by her `bubbleMaxChars` (2026-12-10 review): a puzzle
 * line used to keep the companion's 32-glyph budget, the cue pushed it past her
 * 26-glyph bubble, and *she* split the hint into two bubbles — the exact split the
 * player asked us to stop doing. The words stay whole; a cue that no longer fits
 * is dropped by `fishWithUScript` below, never the other way round.
 *
 * @param {object} options
 * @param {number} options.limit the caller's cap (28 watch / 32 puzzle)
 * @param {number} options.petLimit her `bubbleMaxChars` (26 by default)
 * @param {string|null} [options.animation]
 * @param {'fish'|'puzzle'|'fact'} [options.marker]
 * @param {boolean} [options.wantScript]
 * @param {boolean} [options.wantTone]
 * @param {boolean} [options.first]
 * @returns {number}
 */
export function fishWithuLineLimit({
  limit,
  petLimit,
  animation = null,
  marker = 'fish',
  wantScript = true,
  wantTone = false,
  first = true,
} = {}) {
  const base = Math.max(8, Math.round(Number(limit) || 28))
  const room = Math.min(base, Math.max(8, Math.round(Number(petLimit) || 26)))
  // A puzzle hint keeps her whole bubble for words: the cue is a gesture, and a
  // gesture is the first thing to give up before a word of the clue is lost.
  if (marker === 'puzzle') return room
  const prefix = fishWithuPrefix({ animation, marker, wantScript, wantTone, first })
  return Math.max(8, room - graphemeLength(prefix))
}

/**
 * Translate one already-shaped bubble into her script.
 *
 * The text itself is never rewritten: the cue and the tone are only prepended.
 * A watch line that somehow no longer fits drops the tone, then the cue, and
 * keeps the words; a puzzle line keeps its cue even when that means she splits
 * the hint into two bubbles.
 *
 * @param {object} options
 * @param {string} options.text
 * @param {string|null} [options.animation]
 * @param {string|null} [options.emotion] the standalone emotion word we already have
 * @param {'fish'|'puzzle'|'fact'} [options.marker]
 * @param {number} [options.petLimit]
 * @param {boolean} [options.wantScript]
 * @param {boolean} [options.wantTone]
 * @param {boolean} [options.first]
 * @param {boolean} [options.enforceBudget] false hands the words over unchecked:
 *   the pet splits the line itself and the cue rides on its first bubble, so the
 *   net below must not silently drop the gesture for being "too long".
 * @returns {{ text: string, emotion: string|null, cue: string, tone: string, dropped: string }}
 */
export function fishWithUScript({
  text = '',
  animation = null,
  emotion = null,
  marker = 'fish',
  petLimit = 26,
  wantScript = true,
  wantTone = false,
  first = true,
  enforceBudget = true,
} = {}) {
  const body = String(text === undefined || text === null ? '' : text)
  const result = { text: body, emotion: null, cue: '', tone: '', dropped: '' }
  if (!wantScript) { result.dropped = 'disabled'; return result }
  if (body.trim() === '') { result.dropped = 'empty'; return result }
  if (!first) { result.dropped = 'segment'; return result }
  // A fact line is a HUD reading: no gesture, no tone, and no mood either.
  if (marker === 'fact') { result.dropped = 'fact'; return result }

  const row = rowOf(animation)
  // The animation row is authoritative; the standalone word is the fallback for
  // a line that reached us without an animation (e.g. a future path).
  const word = row !== null
    ? row.emotion
    : (emotion && Object.hasOwn(EMOTION_FALLBACK, String(emotion)) ? EMOTION_FALLBACK[String(emotion)] : '')
  result.emotion = FISH_WITHU_EMOTIONS.includes(word) ? word : null

  let cue = ''
  let tone = ''
  if (marker === 'puzzle') {
    cue = FISH_WITHU_PUZZLE_CUE
  } else if (row !== null) {
    cue = row.cue || ''
    if (wantTone && row.tone) tone = row.tone
  }

  // Safety net for every marker (2026-12-10): the words win, the gesture gives
  // way. A puzzle line used to force its cue, which pushed the text past her
  // bubbleMaxChars and made *her* split the hint into two bubbles.
  // Delegated lines skip it: she splits first, and her own split already counts
  // the cue inside the bubble budget.
  if (cue !== '' && enforceBudget) {
    const limit = Math.max(4, Math.round(Number(petLimit) || 26))
    const size = graphemeLength(body)
    if (tone !== '' && size + graphemeLength(cue + tone) > limit && size + graphemeLength(cue) <= limit) {
      tone = ''
    } else if (size + graphemeLength(cue + tone) > limit) {
      cue = ''
      tone = ''
      result.dropped = 'budget'
    }
  }

  result.cue = cue
  result.tone = tone
  result.text = cue + tone + body
  return result
}
