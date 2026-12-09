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

/** A shouted or panicked voice can be a scare even without a named sound effect. */
export function isScareVoice({ style = '', emotion = '', soundTags = '' } = {}) {
  const voice = String(style || '') + ' ' + String(emotion || '')
  if (/scream|shout|panic|terror/i.test(voice)) return true
  return /fear|anxious/i.test(String(emotion || '')) && /heartbeat|alarm|bang|tension/i.test(String(soundTags || ''))
}

/** Minimum gap between two plugin-generated scare reactions. */
export const SCARE_REACTION_GAP_MS = 12_000

/** Let the jump scare land before the companion reacts. */
export const SCARE_REACTION_DELAY_MS = 300

/**
 * The wake text for an unconfirmed flash.
 *
 * The scare gate rejects a visual-only flash on purpose: it cannot prove the
 * flash came from the game, and a false confirmation used to mute the companion
 * for six seconds. But "the picture just went white/red" is still the thing a
 * player points at, so it gets its own channel: the model is asked to look and
 * answer short, and the caller stamps its own budget. Nothing here mutes.
 *
 * @param {object} [input]
 * @param {string} [input.hint] what the detector thought it saw ('flash' | 'red')
 * @returns {string}
 */
export function buildFlashWakeText({ hint = '' } = {}) {
  const what = /red/i.test(String(hint))
    ? '画面突然整片变红'
    : '画面刚才突然闪了一下'
  return '[画面突变] ' + what + '，看不清具体是什么（可能是闪屏、红屏或跳脸）。\n'
    + '（只回一句 6–14 字的短促反应；如果这一下并不吓人、或者只是加载/切镜，就回「无」。'
    + '不要描述画面，不要猜剧情，不要开玩笑。值得说就以 🐟 开头。）'
}

/**
 * The wake text for a confirmed scare.
 *
 * Replaces the three canned lines as the default path: the canned line could not
 * use the moment it was reacting to, and the 2026-12-08 review found it firing
 * only in the final thirty seconds of a run while every earlier scare was
 * swallowed by pet-busy. The model gets the trigger and the trusted sound tag.
 *
 * @param {object} [input]
 * @param {string} [input.trigger] 'sound' | 'speech' | 'flash'
 * @param {string} [input.soundTags] the acoustic tag that confirmed it
 * @returns {string}
 */
export function buildScareWakeText({ trigger = '', soundTags = '' } = {}) {
  const cause = String(trigger) === 'speech'
    ? '有人刚在叫喊'
    : String(soundTags).trim() !== ''
      ? '刚才的声音像「' + String(soundTags).slice(0, 24) + '」'
      : '刚才那一下是惊吓'
  return '[惊吓] ' + cause + '，已确认来自游戏。\n'
    + '（只回一句 6–16 字，短促、害怕；不玩梗、不问问题、不总结剧情。'
    + '没什么想说的就回「无」。值得说就以 🐟 开头。）'
}

/** Short, spoiler-free reactions; kept here so the wording is testable. */
const SCARE_REACTION_LINES = Object.freeze({
  flash: Object.freeze([
    '哇！突然一下，吓我一跳。',
    '别、别突然闪出来，我还没准备好。',
    '这下来得也太突然了吧……',
  ]),
  sound: Object.freeze([
    '哇！这什么声音，吓我一跳。',
    '别、别突然来这一下……',
    '吓到了，刚才那下太突然。',
  ]),
  default: Object.freeze([
    '哇！吓我一跳……',
    '别、别突然来这一下。',
    '这下确实有点突然。',
  ]),
})

/**
 * Pick one short scare line, avoiding the exact line already on the pet.
 *
 * @param {string} reason trigger reason, usually flash or sound
 * @param {number} index monotonic session counter
 * @param {string} [avoid] line not to repeat
 * @returns {string}
 */
export function pickScareReactionLine(reason = '', index = 0, avoid = '') {
  const key = Object.prototype.hasOwnProperty.call(SCARE_REACTION_LINES, reason) ? reason : 'default'
  const pool = SCARE_REACTION_LINES[key]
  const start = Math.abs(Math.trunc(Number(index) || 0)) % pool.length
  for (let offset = 0; offset < pool.length; offset += 1) {
    const line = pool[(start + offset) % pool.length]
    if (line !== avoid) return line
  }
  return pool[start]
}

/**
 * Decide whether a scare reaction may be scheduled.
 *
 * @param {object} [input]
 * @param {boolean} [input.enabled]
 * @param {number} [input.now]
 * @param {number} [input.lastAt]
 * @param {boolean} [input.pending]
 * @returns {{allowed: boolean, reason: string, delayMs: number}}
 */
export function scareReactionAllowed({ enabled = false, now = 0, lastAt = 0, pending = false } = {}) {
  if (!enabled) return { allowed: false, reason: 'disabled', delayMs: 0 }
  if (pending) return { allowed: false, reason: 'pending', delayMs: 0 }
  const last = Number(lastAt) || 0
  if (last > 0 && Number(now) - last < SCARE_REACTION_GAP_MS) {
    return { allowed: false, reason: 'cooldown', delayMs: 0 }
  }
  return { allowed: true, reason: '', delayMs: SCARE_REACTION_DELAY_MS }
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
