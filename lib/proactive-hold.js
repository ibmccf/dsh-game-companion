/**
 * When proactive chatter has to give way to dialogue.
 *
 * The 2026-12-07 《妈妈》 review found the worst timing failure was not a missed
 * wake but an *interrupting* one: a banter line was generated mid-farewell and
 * delivered 4 seconds later, over a mother and daughter saying goodbye. The
 * cadence gates (fixed interval, adaptive gap, scene kind) all passed, because
 * none of them looked at whether someone was still talking.
 *
 * This is the missing question, kept pure so a replay can check every refusal:
 * "did a line of dialogue just arrive?" A conversation produces lines every
 * second or two, so a short hold after the newest line keeps the companion quiet
 * for as long as the exchange runs, and releases it on the first real pause.
 *
 * A player question is never held: answering the person in the room outranks
 * letting the cutscene finish.
 *
 * @module dsh-game-companion/lib/proactive-hold
 */

/** Default: stay quiet for this long after the newest spoken line. */
export const PROACTIVE_HOLD_MS = 6_000

/**
 * Should a proactive turn (banter, flavour notice) wait?
 *
 * @param {object} [options]
 * @param {number} [options.speechAt] timestamp of the newest dialogue line
 * @param {number} [options.speechCount] lines in the current window, when the stamp is unknown
 * @param {number} [options.now]
 * @param {number} [options.holdMs] how long after the newest line to stay quiet
 * @param {boolean} [options.playerAsked] the player asked something: never hold
 * @returns {boolean} true when the proactive turn must wait
 */
export function holdsProactiveTurn({
  speechAt = 0,
  speechCount = 0,
  now = 0,
  holdMs = PROACTIVE_HOLD_MS,
  playerAsked = false,
} = {}) {
  if (playerAsked === true) return false
  const stamp = Number(speechAt) || 0
  const current = Number(now) || 0
  const window = Math.max(0, Number(holdMs) || 0)
  if (stamp > 0 && current > 0) return current - stamp < window
  // No stamp but lines in the window: dialogue is in progress, assume the
  // shortest possible gap rather than talking over it.
  if (stamp === 0 && Number(speechCount) > 0) return window > 0
  return false
}

/** How long the hold lasts, in seconds, for the decision log. */
export function holdSeconds(holdMs = PROACTIVE_HOLD_MS) {
  return Math.round(Math.max(0, Number(holdMs) || 0) / 100) / 10
}
