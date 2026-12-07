/**
 * One bubble at a time, now carrying provenance and an expiry.
 *
 * dsh-pet replaces the bubble on every `say`, so two replies a few seconds apart
 * means the second visually erases the first — the player sees half a sentence.
 * The fix is a single-slot queue with a dwell time:
 *
 *   - nothing showing → send now, and hold the bubble for `dwellMs`;
 *   - something showing → remember the newest line and send it once the dwell is
 *     up (the timer lives in the caller);
 *   - a third line arriving while one waits replaces the waiting one, unless the
 *     waiting line has a higher priority or the new line has already expired.
 *
 * 2026-12-05 review, P0-B: a bubble is no longer an anonymous string. Every entry
 * carries the beat it answers, the capture revision and scene it belongs to, and
 * the moment it stops being useful. A line that outlived its scene is dropped
 * instead of being shown three scenes later.
 *
 * Pure state machine: no timers, no network. The caller supplies `now`.
 *
 * @module dsh-game-companion/lib/pet-queue
 */

/** Normalize a string or an entry object. Returns null for an empty line. */
function normalizeEntry(input) {
  if (typeof input === 'string') {
    const text = input.trim()
    return text === '' ? null : { text, expiresAt: 0, priority: 0 }
  }
  if (input === null || typeof input !== 'object') return null
  const text = String(input.text === undefined || input.text === null ? '' : input.text).trim()
  if (text === '') return null
  return {
    ...input,
    text,
    expiresAt: Number(input.expiresAt) || 0,
    priority: Number(input.priority) || 0,
  }
}

const expired = (entry, now) => Boolean(entry && entry.expiresAt > 0 && now >= entry.expiresAt)

/**
 * How long this entry may hold the bubble.
 *
 * A reply split into two bubbles wants the second one soon after the first, not
 * eight seconds later; the caller can therefore shorten the hold per entry while
 * the queue keeps its own default for everything else.
 *
 * @param {object} entry
 * @param {number} fallback
 * @returns {number}
 */
const holdFor = (entry, fallback) => {
  const value = Number(entry && entry.holdMs)
  if (!Number.isFinite(value) || value <= 0) return fallback
  return Math.max(800, Math.min(30000, Math.round(value)))
}

/** @param {object} [options] @param {number} [options.dwellMs] */
export function createPetQueue({ dwellMs = 8000 } = {}) {
  let busyUntil = 0
  let pending = null
  const hold = Math.max(1000, Number(dwellMs) || 8000)

  /**
   * A new line arrived.
   *
   * @param {string|object} input text, or an entry `{ text, beatId, sceneSeq,
   *   sourceRevision, sourceAt, expiresAt, priority, animation }`
   * @param {number} now
   * @returns {{send: object|null, nextAt: number, status: string, dropped: object|null}}
   *   `send` is the entry to show right now (or null), `nextAt` is when to call
   *   `flush` again — 0 when nothing is waiting, `dropped` is the entry this push
   *   displaced or discarded.
   */
  function push(input, now = Date.now()) {
    const entry = normalizeEntry(input)
    if (entry === null) return { send: null, nextAt: pending === null ? 0 : busyUntil, status: 'empty', dropped: null }
    if (expired(entry, now)) return { send: null, nextAt: pending === null ? 0 : busyUntil, status: 'expired', dropped: entry }
    if (now >= busyUntil) {
      busyUntil = now + holdFor(entry, hold)
      return { send: entry, nextAt: 0, status: 'sent', dropped: null }
    }
    // A waiting low-value line must not be overwritten by an even lower one, but
    // an equal or higher priority replaces it (the historical "newest wins").
    if (pending !== null && entry.priority < pending.priority) {
      return { send: null, nextAt: busyUntil, status: 'lower-priority', dropped: entry }
    }
    const dropped = pending
    pending = entry
    return { send: null, nextAt: busyUntil, status: 'queued', dropped }
  }

  /**
   * The dwell elapsed (or a timer woke us): show the waiting line if it is due.
   *
   * @param {number} now
   * @returns {{send: object|null, nextAt: number, status: string, dropped: object|null}}
   */
  function flush(now = Date.now()) {
    if (pending === null) return { send: null, nextAt: 0, status: 'idle', dropped: null }
    if (expired(pending, now)) {
      const dropped = pending
      pending = null
      return { send: null, nextAt: 0, status: 'expired', dropped }
    }
    if (now < busyUntil) return { send: null, nextAt: busyUntil, status: 'waiting', dropped: null }
    const entry = pending
    pending = null
    busyUntil = now + holdFor(entry, hold)
    return { send: entry, nextAt: 0, status: 'sent', dropped: null }
  }

  /** Drop whatever is waiting (the sampler stopped, or the pet went away). */
  function clear() {
    const dropped = pending
    pending = null
    busyUntil = 0
    return dropped
  }

  function state(now = Date.now()) {
    return {
      showing: now < busyUntil,
      busyForMs: Math.max(0, busyUntil - now),
      pending,
      pendingText: pending === null ? null : pending.text,
    }
  }

  return { push, flush, clear, state, dwellMs: hold }
}
