/**
 * One bubble at a time.
 *
 * dsh-pet replaces the bubble on every `say`, so two replies a few seconds apart
 * means the second visually erases the first — the player sees half a sentence.
 * The fix is a single-slot queue with a dwell time:
 *
 *   - nothing showing → send now, and hold the bubble for `dwellMs`;
 *   - something showing → remember the newest line and send it once the dwell is
 *     up (the timer lives in the caller);
 *   - a third line arriving while one waits replaces the waiting one: a joke that
 *     is eight seconds stale is not worth showing, and two queued lines would put
 *     the bubble even further behind reality.
 *
 * Pure state machine: no timers, no network. The caller supplies `now`.
 *
 * @module dsh-game-companion/lib/pet-queue
 */

/** @param {object} [options] @param {number} [options.dwellMs] */
export function createPetQueue({ dwellMs = 8000 } = {}) {
  let busyUntil = 0
  let pending = null
  const hold = Math.max(1000, Number(dwellMs) || 8000)

  /**
   * A new line arrived.
   *
   * @param {string} text
   * @param {number} now
   * @returns {{send: string|null, nextAt: number}}
   *   `send` is the line to show right now (or null), `nextAt` is when to call
   *   `flush` again — 0 when nothing is waiting.
   */
  function push(text, now = Date.now()) {
    const line = String(text === undefined || text === null ? '' : text).trim()
    if (line === '') return { send: null, nextAt: pending === null ? 0 : busyUntil }
    if (now >= busyUntil) {
      busyUntil = now + hold
      return { send: line, nextAt: 0 }
    }
    pending = line
    return { send: null, nextAt: busyUntil }
  }

  /**
   * The dwell elapsed (or a timer woke us): show the waiting line if it is due.
   *
   * @param {number} now
   * @returns {{send: string|null, nextAt: number}}
   */
  function flush(now = Date.now()) {
    if (pending === null) return { send: null, nextAt: 0 }
    if (now < busyUntil) return { send: null, nextAt: busyUntil }
    const line = pending
    pending = null
    busyUntil = now + hold
    return { send: line, nextAt: 0 }
  }

  /** Drop whatever is waiting (the sampler stopped, or the pet went away). */
  function clear() {
    pending = null
    busyUntil = 0
  }

  function state(now = Date.now()) {
    return {
      showing: now < busyUntil,
      busyForMs: Math.max(0, busyUntil - now),
      pending: pending,
    }
  }

  return { push, flush, clear, state, dwellMs: hold }
}
