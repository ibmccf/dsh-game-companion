/**
 * One bubble at a time, now carrying provenance and an expiry.
 *
 * dsh-pet replaces the bubble on every `say`, so two replies a few seconds apart
 * means the second visually erases the first — the player sees half a sentence.
 *
 * 2026-12-10 review: a *waiting* line was still replaced by the next one (the old
 * single-slot rule). The player's requirement is explicit — a new line must not
 * cut off the line that is being shown, and it must not silently overwrite a line
 * that is already waiting; it has to wait its turn. So the queue is now a real
 * bounded FIFO:
 *
 *   - nothing showing → send now, and hold the bubble for `dwellMs`;
 *   - something showing → append to the queue and show it when its turn comes;
 *   - a full queue drops its oldest waiting entry (that line is the stalest, and
 *     a companion that plays four scenes late is worse than a dropped joke);
 *   - an entry whose `expiresAt` passed is dropped instead of being shown late.
 *
 * 2026-12-05 review, P0-B: a bubble is no longer an anonymous string. Every entry
 * carries the beat it answers, the capture revision and scene it belongs to, and
 * the moment it stops being useful.
 *
 * Pure state machine: no timers, no network. The caller supplies `now`.
 *
 * @module dsh-game-companion/lib/pet-queue
 */

/** How many waiting lines the queue keeps before it starts dropping the oldest. */
export const PET_QUEUE_MAX_PENDING = 4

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

/**
 * @param {object} [options]
 * @param {number} [options.dwellMs]
 * @param {number} [options.maxPending] how many waiting lines are kept (default 4)
 */
export function createPetQueue({ dwellMs = 8000, maxPending = PET_QUEUE_MAX_PENDING } = {}) {
  let busyUntil = 0
  /** FIFO of entries waiting for the bubble. Head is the next to show. */
  let waiting = []
  const hold = Math.max(1000, Number(dwellMs) || 8000)
  const capacity = Math.max(1, Math.min(16, Math.round(Number(maxPending) || PET_QUEUE_MAX_PENDING)))

  /** Remove entries that stopped being useful before they were shown. */
  function prune(now) {
    const dropped = []
    waiting = waiting.filter((entry) => {
      if (!expired(entry, now)) return true
      dropped.push(entry)
      return false
    })
    return dropped
  }

  /**
   * A new line arrived.
   *
   * @param {string|object} input text, or an entry `{ text, beatId, sceneSeq,
   *   sourceRevision, sourceAt, expiresAt, priority, animation }`
   * @param {number} now
   * @returns {{send: object|null, nextAt: number, status: string, dropped: object|null,
   *   droppedAll: object[]}}
   *   `send` is the entry to show right now (or null), `nextAt` is when to call
   *   `flush` again — 0 when the queue is empty, `dropped` is the first entry
   *   discarded here (expired or pushed out of a full queue).
   */
  function push(input, now = Date.now()) {
    const droppedHere = prune(now)
    const entry = normalizeEntry(input)
    if (entry === null) {
      return {
        send: null,
        nextAt: waiting.length === 0 ? 0 : busyUntil,
        status: 'empty',
        dropped: droppedHere[0] || null,
        droppedAll: droppedHere,
      }
    }
    if (expired(entry, now)) {
      return {
        send: null,
        nextAt: waiting.length === 0 ? 0 : busyUntil,
        status: 'expired',
        dropped: entry,
        droppedAll: [...droppedHere, entry],
      }
    }
    if (now >= busyUntil) {
      busyUntil = now + holdFor(entry, hold)
      return {
        send: entry,
        nextAt: waiting.length === 0 ? 0 : busyUntil,
        status: 'sent',
        dropped: droppedHere[0] || null,
        droppedAll: droppedHere,
      }
    }
    // The bubble is showing: never replace it, never replace a waiting line.
    waiting.push(entry)
    while (waiting.length > capacity) {
      const stale = waiting.shift()
      if (stale) droppedHere.push(stale)
    }
    return {
      send: null,
      nextAt: busyUntil,
      status: droppedHere.length > 0 && !waiting.includes(entry) ? 'dropped' : 'queued',
      dropped: droppedHere[0] || null,
      droppedAll: droppedHere,
    }
  }

  /**
   * The dwell elapsed (or a timer woke us): show the waiting line if it is due.
   *
   * @param {number} now
   * @returns {{send: object|null, nextAt: number, status: string, dropped: object|null,
   *   droppedAll: object[]}}
   */
  function flush(now = Date.now()) {
    const droppedHere = prune(now)
    if (waiting.length === 0) {
      return {
        send: null,
        nextAt: 0,
        status: droppedHere.length > 0 ? 'expired' : 'idle',
        dropped: droppedHere[0] || null,
        droppedAll: droppedHere,
      }
    }
    if (now < busyUntil) {
      return { send: null, nextAt: busyUntil, status: 'waiting', dropped: null, droppedAll: droppedHere }
    }
    const entry = waiting.shift()
    busyUntil = now + holdFor(entry, hold)
    return {
      send: entry,
      nextAt: waiting.length === 0 ? 0 : busyUntil,
      status: 'sent',
      dropped: droppedHere[0] || null,
      droppedAll: droppedHere,
    }
  }

  /** Drop whatever is waiting (the sampler stopped, or the pet went away). */
  function clear() {
    const dropped = waiting
    waiting = []
    busyUntil = 0
    return dropped[0] || null
  }

  function state(now = Date.now()) {
    const head = waiting.length === 0 ? null : waiting[0]
    return {
      showing: now < busyUntil,
      busyForMs: Math.max(0, busyUntil - now),
      pending: head,
      pendingText: head === null ? null : head.text,
      pendingCount: waiting.length,
    }
  }

  return { push, flush, clear, state, dwellMs: hold, maxPending: capacity }
}
