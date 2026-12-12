/**
 * Emotion tags that make the pet act, not just talk.
 *
 * The model writes one of these at the very end of a 🐟 line; the plugin strips it
 * before the bubble and turns it into a dsh-pet `/anim` call. Only names verified
 * against the running pet pack live here — an unverified name would fail every
 * time, silently, which is worse than not trying.
 *
 * Kept to six on purpose: a companion that mimes every sentence is exhausting.
 *
 * @module dsh-game-companion/lib/pet-tag
 */

/** tag → animation name accepted by dsh-pet /anim. */
export const TAG_ANIMATIONS = Object.freeze({
  吓: '被吓一跳',
  困: '哈欠连天',
  吃: '吃白饭',
  乐: '悠闲哼歌',
  尬: '女仆屈膝礼仪',
  疑: '东张西望',
})

/** Played when the model has nothing to say ("无"): thinking, or looking around. */
export const IDLE_ANIMATIONS = Object.freeze(['工作状态-思考冒泡', '东张西望'])

/**
 * Trailing parenthetical, 1–4 characters, ASCII or full-width brackets.
 *
 * The closing bracket may be followed by sentence punctuation. The 2026-12-07
 * 《黑暗小红帽》 review found the failure the strict end-anchor caused: the model
 * wrote 「……（疑）。」 — tag then full stop — so the bracket was not at the very
 * end, the tag stayed in the visible text, and the pet's TTS read 「疑」 aloud
 * (the ASR transcript recorded it as 「咦?」). The punctuation is kept; only the
 * tag disappears.
 */
const TRAILING_TAG = /[（(]\s*([^（）()\s]{1,4})\s*[）)]([。．.!！?？…~～、，,；;]*)\s*$/u

/**
 * Split a reply into its text and an optional animation.
 *
 * Unknown parentheticals are left alone: Chinese dialogue ends with （…） often
 * enough that swallowing every trailing bracket would eat real content.
 *
 * @param {string} text
 * @returns {{text: string, anim: string|null, tag: string|null}}
 */
export function splitTag(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim()
  const match = TRAILING_TAG.exec(raw)
  if (!match) return { text: raw, anim: null, tag: null }
  const tag = match[1]
  const anim = TAG_ANIMATIONS[tag]
  if (!anim) return { text: raw, anim: null, tag: null }
  const tail = match[2] || ''
  return { text: (raw.slice(0, match.index) + tail).trim(), anim, tag }
}

/** A hint the prompts can carry; kept next to the whitelist so they never drift. */
export const TAG_HINT = '句尾可选一个合适的动作标签（' + Object.keys(TAG_ANIMATIONS).join('）/（') + '），没有合适的就省略；（吓）只用于已确认的惊吓。'

/** The watch companion's line marker (historical). */
export const PET_MARKER = '🐟'

/** The puzzle layer's line marker. Both may appear; a line carries at most one. */
export const PUZZLE_MARKER = '🧩'

/** One final instruction for all automatic watch templates. */
export function petReplyHint(onlyMarked, animations) {
  const delivery = onlyMarked
    ? `自动陪看只播以 ${PET_MARKER} 开头的回复；不想播报的内容不用加标记。`
    : `自动陪看回复都会播报，忽略前面的鱼标记要求，直接写正文，不要加 ${PET_MARKER}。`
  return delivery + (animations ? TAG_HINT : '不加动作标签。') + `解谜句 ${PUZZLE_MARKER} 和「无」照常。`
}

/** Strip transport markup before measuring, splitting or delegating the text. */
export function parsePetReply(text, { onlyMarked = true, animations = true, puzzle = false, fact = false } = {}) {
  const tagged = splitTag(text)
  const { marker, body } = splitMarker(tagged.text)
  const allowed = marker === 'puzzle' ? puzzle && !fact : !onlyMarked || marker === 'fish'
  return {
    marker, body, allowed,
    tag: animations ? tagged.tag : null,
    anim: animations ? tagged.anim : null,
  }
}

/** Marker → style key; used to pick the length cap and to label the reply log. */
const MARKER_RE = /^(🐟|🧩)\uFE0F?\s*/u

/**
 * Split a leading companion marker off a reply.
 *
 * Both markers coexist in overlay mode: 🐟 is a watch sentence, 🧩 is a puzzle
 * sentence. A line with no marker is returned untouched, which is what keeps the
 * unmarked path identical to the build before the puzzle layer existed.
 *
 * @param {string} text
 * @returns {{marker: 'fish'|'puzzle'|null, body: string}}
 */
export function splitMarker(text) {
  const raw = String(text === undefined || text === null ? '' : text)
  const match = MARKER_RE.exec(raw.trim())
  if (!match) return { marker: null, body: raw.trim() }
  return {
    marker: match[1] === PUZZLE_MARKER ? 'puzzle' : 'fish',
    body: raw.trim().slice(match[0].length).trim(),
  }
}
