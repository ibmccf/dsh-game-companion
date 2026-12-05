/**
 * Scare suppression: do not be funny at a jump scare.
 *
 * Two problems meet here. A flash frame and a scream are the moments a companion
 * should be silent for, and they are also the moments when a stale line sitting
 * in the pet queue would land worst. The window is deliberately short — six
 * seconds by default — because silence that outlives the scare starts to feel
 * broken.
 *
 * The state object is plain data owned by the caller; these helpers do not keep
 * a clock of their own, which is what makes the window testable.
 *
 * @module dsh-game-companion/lib/scare
 */

/**
 * Names that mean "something just happened loudly".
 *
 * These come from the AudioSet tagger and are English label names, so the match
 * is case-insensitive and word-ish. It is a heuristic: a missed name only means
 * one scare keeps its commentary.
 */
const SCARE_SOUND_RE = /scream|shriek|yell|shout|whimper|glass|shatter|alarm|bang|explosion|stinger|thunder|smash/i

/**
 * Note a scare; the mute window starts now.
 *
 * @param {object} state object with `scareUntil` / `scareReason` fields
 * @param {number} at epoch ms
 * @param {object} [options]
 * @param {number} [options.sec] window length in seconds; 0 disables
 * @param {string} [options.reason] 'flash' | 'sound' | 'speech' | free text
 * @returns {object} the same state, for chaining
 */
export function noteScare(state, at, { sec = 6, reason = '' } = {}) {
  if (!state) return state
  const seconds = Number(sec)
  if (!Number.isFinite(seconds) || seconds <= 0) return state
  state.scareUntil = Number(at) + seconds * 1000
  state.scareReason = String(reason || '')
  return state
}

/**
 * Is the companion muted right now?
 *
 * @param {object} state
 * @param {number} [at] epoch ms, defaults to now
 * @returns {boolean}
 */
export function isScareMuted(state, at = Date.now()) {
  if (!state) return false
  const until = Number(state.scareUntil)
  return Number.isFinite(until) && until > Number(at)
}

/**
 * Does this sound-event text describe a scare trigger?
 *
 * Accepts the joined tag text the plugin stores ("Scream/Bang") or an array.
 *
 * @param {string|string[]} sound
 * @returns {boolean}
 */
export function isScareSound(sound) {
  const text = Array.isArray(sound) ? sound.join(' ') : String(sound === undefined || sound === null ? '' : sound)
  return SCARE_SOUND_RE.test(text)
}

/**
 * A 0..1 tension estimate from the audio side.
 *
 * The Node side currently sees only tags and the Speech style/emotion fields, so
 * the estimate stays coarse on purpose: a scare sound or a shouted style is high,
 * ordinary speech is middle, silence (no tag) is low. It will get finer once the
 * sidecar exposes loudness.
 *
 * @param {object} input
 * @param {string} [input.style] Speech `style` (shout / calm / …)
 * @param {string} [input.emotion]
 * @param {string} [input.soundTags]
 * @returns {number} 0..1
 */
export function tensionFromAudio({ style = '', emotion = '', soundTags = '' } = {}) {
  let tension = 0.15
  const styleText = String(style || '').toLowerCase()
  const emotionText = String(emotion || '').toLowerCase()
  if (styleText.includes('shout') || styleText.includes('scream')) tension = 0.85
  else if (emotionText.includes('fear') || emotionText.includes('anxious')) tension = 0.7
  else if (styleText !== '' || emotionText !== '') tension = 0.4
  if (isScareSound(soundTags)) tension = Math.max(tension, 0.9)
  return Math.max(0, Math.min(1, tension))
}
