/**
 * "Did the model actually look?" as a pure decision.
 *
 * SKELETON ONLY — `index.js` still runs the inline version; this module is the
 * shape proposed in `docs/P0_IMPLEMENTATION_PLAN.md` (item P0-4).
 *
 * Why extract it: today the check is three timestamps and a five-strike counter
 * buried in the wake builder. It decides whether to hand over fresh data or to
 * send one more nudge, and after five strikes it gives up silently
 * (`notifyExhausted`) — which is exactly the failure the 2026-12-08 review hit:
 * the player was told "no frames were taken" while the sampler had in fact been
 * running. A pure function with named states lets the strict mode refuse to hand
 * over data (and say so) instead of quietly stopping.
 *
 * Pure: no clock, no watcher state, so every timestamp combination is testable.
 */

/** A tool call this recent counts as "the model is still working on it". */
export const LOOK_ACTIVE_WINDOW_MS = 120000

/** Consecutive misses after which today's code stops nudging. */
export const LOOK_MAX_MISSES = 5

/**
 * Decide whether fresh data may be released.
 *
 * States:
 * - `no-data`   nothing has been announced yet, so there is nothing to gate
 * - `release`   the model looked since the last notice, or is still active
 * - `hold`      nothing looked; a nudge is owed (and, in strict mode, the data is withheld)
 * - `exhausted` the miss budget ran out; today this is silent, strict mode must report it
 *
 * @param {object} [input]
 * @param {number} [input.now] current time, ms
 * @param {number} [input.dataNoticeAt] when the last data notice went out, ms (0 = never)
 * @param {number} [input.lastAgentCallAt] last tool call from the model, ms (0 = never)
 * @param {number} [input.lastImageWakeAt] last wake that carried a frame, ms (0 = never)
 * @param {number} [input.misses] consecutive misses so far
 * @param {number} [input.maxMisses] miss budget
 * @param {number} [input.activeWindowMs] how recent a tool call still counts
 * @returns {{state: 'no-data'|'release'|'hold'|'exhausted', release: boolean, lookedSince: boolean, misses: number, exhausted: boolean, nudge: boolean}}
 */
export function lookGate({
  now = 0,
  dataNoticeAt = 0,
  lastAgentCallAt = 0,
  lastImageWakeAt = 0,
  misses = 0,
  maxMisses = LOOK_MAX_MISSES,
  activeWindowMs = LOOK_ACTIVE_WINDOW_MS,
} = {}) {
  const at = Number.isFinite(Number(now)) ? Number(now) : 0
  const notice = Number.isFinite(Number(dataNoticeAt)) ? Number(dataNoticeAt) : 0
  const call = Number.isFinite(Number(lastAgentCallAt)) ? Number(lastAgentCallAt) : 0
  const image = Number.isFinite(Number(lastImageWakeAt)) ? Number(lastImageWakeAt) : 0
  const prior = Math.max(0, Math.floor(Number(misses) || 0))
  const budget = Math.max(1, Math.floor(Number(maxMisses) || LOOK_MAX_MISSES))
  const window = Number(activeWindowMs) > 0 ? Number(activeWindowMs) : LOOK_ACTIVE_WINDOW_MS

  if (notice <= 0) {
    return { state: 'no-data', release: true, lookedSince: false, misses: prior, exhausted: false, nudge: false }
  }

  const recentlyActive = call > 0 && at - call < window
  const sawAttachedFrame = image > notice
  const lookedSince = call > notice || recentlyActive || sawAttachedFrame
  if (lookedSince) {
    return { state: 'release', release: true, lookedSince: true, misses: 0, exhausted: false, nudge: false }
  }

  const next = prior + 1
  if (next >= budget) {
    return { state: 'exhausted', release: false, lookedSince: false, misses: next, exhausted: true, nudge: false }
  }
  return { state: 'hold', release: false, lookedSince: false, misses: next, exhausted: false, nudge: true }
}
