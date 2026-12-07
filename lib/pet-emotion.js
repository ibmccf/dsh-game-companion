/**
 * The six tag moods in the words both pets actually use — plus what a playback
 * receipt can honestly claim.
 *
 * The tags were picked against dsh-pet's animation pack (lib/pet-tag.js). The
 * independent desktop pet speaks a much coarser emotion enum instead, and that
 * translation only ever existed inside pet-backend's POST body: nothing else
 * could say what mood a tag was about to become, and the animation whitelist and
 * the animation→emotion map had no shared place to show they still agreed. Here
 * the alignment is data. The drift that matters is silent — an animation name
 * that no longer exists fails on every line without an error — so the tests
 * compare this table against TAG_ANIMATIONS key by key.
 *
 * The receipt half answers a different question. A successful POST means
 * "queued", not "shown": the bubble can be superseded by a higher-priority line,
 * and speech can be skipped or muted. The app reports bubbleShown /
 * speechStarted / speechEnded in its event ring, so a session review must name
 * the last confirmed moment rather than treat the send time as playback. The
 * state machine is deliberately tiny and ordered, and it flags the one
 * contradiction the event ring cannot explain: speech ending without a recorded
 * start.
 *
 * Pure data and pure functions, no I/O, so a decision log can be replayed.
 *
 * @module dsh-game-companion/lib/pet-emotion
 */

/**
 * tag → the same mood on both pets.
 *
 * `standalone` only uses words the app accepts — neutral / happy / curious /
 * surprised / sad / excited / puzzled / calm (pet-backend.js
 * `standaloneEmotion`, mirrored by pet-app/src/Protocol.cs). The five animations
 * that already have an entry in pet-backend's animation map keep exactly that
 * emotion here; only `疑` needs a decision, explained on its row.
 *
 * `label` is for humans — decision logs and session review — and it follows the
 * tag rather than the enum on purpose: `吃` and `乐` both become `happy`, but a
 * review line that prints "happy" twice loses the distinction the six tiers
 * exist to keep.
 */
export const EMOTIONS = Object.freeze({
  吓: { standalone: 'surprised', dshPet: '被吓一跳', label: '受惊', expression: 'surprised' },
  困: { standalone: 'calm', dshPet: '哈欠连天', label: '困倦', expression: 'sleepy' },
  吃: { standalone: 'happy', dshPet: '吃白饭', label: '满足', expression: 'happy' },
  乐: { standalone: 'happy', dshPet: '悠闲哼歌', label: '愉快', expression: 'laugh' },
  尬: { standalone: 'puzzled', dshPet: '女仆屈膝礼仪', label: '尴尬', expression: 'shy' },
  // pet-backend maps 原地踱步张望 → curious but has no 东张西望 row, so its own
  // fallback would be neutral and the doubt would vanish. curious is the app's
  // word for looking around, so 疑 keeps its meaning; filling the animation row
  // is an integration decision, not something this table may edit.
  疑: { standalone: 'curious', dshPet: '东张西望', label: '疑惑', expression: 'thinking' },
})

/**
 * Both backend names for one tag, or null when the tag is not whitelisted.
 *
 * The tag has to be an exact key from splitTag(). Trimming or normalising here
 * would let a misspelt parenthetical through as if the model had used one of the
 * six, and a silent wrong animation is harder to notice than no animation. The
 * row is returned as a copy so no caller can rewrite the shared table through
 * its result.
 *
 * @param {string} tag
 * @returns {{ tag: string, standalone: string, dshPet: string, expression: string, label: string } | null}
 */
export function tagToEmotion(tag) {
  if (typeof tag !== 'string') return null
  // A plain object inherits constructor/toString; hasOwn keeps those away from
  // a lookup that must only ever answer with the six tags.
  if (!Object.hasOwn(EMOTIONS, tag)) return null
  const entry = EMOTIONS[tag]
  return { tag, standalone: entry.standalone, dshPet: entry.dshPet, expression: entry.expression, label: entry.label }
}

/**
 * A receipt flag: `true`, or a positive epoch-ms timestamp.
 *
 * The delivery probe reports its moments as `shownAt` / `speechAt` numbers with
 * 0 for "not seen", so a receipt built straight from it is accepted. Strings are
 * not truthy-checked: reporting an event the app never sent is exactly the
 * failure this module exists to prevent.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function observed(value) {
  if (value === true) return true
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * The last moment the app confirmed, in playback order.
 *
 * speechEnded outranks speechStarted, which outranks bubbleShown: a receipt can
 * carry all three events, and the review question is how far the line got, not
 * how many events arrived. A receipt whose fields are all false is `silent` —
 * the observation that nothing appeared. Passing no receipt at all is
 * `pending`: no observation yet, which must not be reported as silence.
 *
 * Only one contradiction is flagged: speech ended with no recorded start. A
 * missing bubbleShown is not flagged, because the receiver may simply not have
 * recorded that event; guessing there would make the flag untrustworthy.
 *
 * @param {{
 *   bubbleShown?: boolean|number,
 *   speechStarted?: boolean|number,
 *   speechEnded?: boolean|number,
 * }|null} [receipt]
 * @returns {{ state: 'pending'|'shown'|'speaking'|'done'|'silent', inconsistent: boolean }}
 */
export function emotionFromReceipt(receipt) {
  if (receipt === null || typeof receipt !== 'object') {
    return { state: 'pending', inconsistent: false }
  }
  const shown = observed(receipt.bubbleShown)
  const started = observed(receipt.speechStarted)
  const ended = observed(receipt.speechEnded)
  if (ended) return { state: 'done', inconsistent: !started }
  if (started) return { state: 'speaking', inconsistent: false }
  if (shown) return { state: 'shown', inconsistent: false }
  return { state: 'silent', inconsistent: false }
}

/**
 * One Chinese line for the decision log / session review.
 *
 * It repeats the state machine's verdict instead of re-deriving it, so the
 * summary can never contradict the state it reports. The contradictory case
 * says out loud that the start is missing rather than printing a clean "done".
 *
 * @param {object|null} [receipt]
 * @returns {string}
 */
export function receiptSummary(receipt) {
  const { state, inconsistent } = emotionFromReceipt(receipt)
  if (state === 'pending') return '回执：还没有收到事件回执。'
  if (state === 'silent') return '回执：没有气泡或语音事件。'
  const bubble = observed(receipt.bubbleShown) ? '气泡已显示' : '气泡显示未记录'
  let speech = '语音已播完'
  if (state === 'shown') speech = '语音未开始'
  else if (state === 'speaking') speech = '语音已开始但未播完'
  const doubt = inconsistent ? '，但没有语音开始的记录（回执矛盾）' : ''
  return '回执：' + bubble + '，' + speech + doubt + '。'
}
