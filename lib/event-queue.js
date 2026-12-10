/**
 * One ordered stream for everything the companion notices: picture motion,
 * on-screen text, and speech. A single monotonic id space means a caller can
 * say "give me what happened after id 41" no matter which channel produced it.
 *
 * Pure computation: no screen, no files, no timers beyond the ones the caller
 * passes in. That keeps it unit-testable and lets the plugin own the side
 * effects.
 *
 * @module dsh-game-companion/lib/event-queue
 */

/**
 * @param {object} [options]
 * @param {number} [options.capacity] events kept before the oldest are dropped
 * @param {() => number} [options.now] clock
 * @param {number|null} [options.startedAt] t=0 reference; defaults to now()
 */
export function createEventQueue({ capacity = 500, now = Date.now, startedAt = null } = {}) {
  const items = []
  let nextId = 1
  let highWater = 0 // never rewinds, even when items are dropped
  let dropped = 0
  const t0 = startedAt ?? now()

  /**
   * Append one event. `kind` is 'motion' | 'ocr' | 'speech' (or anything else);
   * `payload` is merged in, so callers can add text/strength/where/etc.
   */
  function add(kind, payload = {}) {
    const id = nextId++
    const at = Number.isFinite(payload.at) ? payload.at : now()
    const event = { id, kind, t: Math.round((at - t0) / 10) / 100, at, ...payload }
    items.push(event)
    highWater = id
    while (items.length > capacity) {
      items.shift()
      dropped += 1
    }
    return event
  }

  /**
   * Read events.
   *
   * - `sinceId` given: everything after it (or from the oldest kept event, with
   *   `staleSince` set, when that gap was already dropped).
   * - `sinceId` omitted: the most recent `limit` events — a long session should
   *   not answer "what happened just now" with half an hour ago.
   * - `lastSec > 0`: only events from the last N seconds (overrides sinceId).
   */
  function read({ sinceId = null, limit = 100, lastSec = 0 } = {}) {
    const chronological = (a, b) => a.at - b.at || a.id - b.id
    const size = Math.max(1, Math.min(500, Math.round(Number(limit) || 100)))
    const windowMs = Math.max(0, Number(lastSec) || 0) * 1000
    const floor = windowMs > 0 ? now() - windowMs : null

    if (floor !== null) {
      const picked = items.filter((event) => event.at >= floor).sort(chronological).slice(-size)
      return {
        events: picked,
        nextId: highWater,
        pending: 0,
        staleSince: false,
        highWater,
        dropped,
        quiet: picked.length === 0,
        seconds: windowMs / 1000,
      }
    }

    const oldest = items.length > 0 ? items[0].id : highWater + 1
    let staleSince = false
    let from

    if (sinceId === null || sinceId === undefined) {
      const tail = items.slice().sort(chronological).slice(-size)
      return {
        events: tail,
        nextId: highWater,
        pending: 0,
        staleSince: false,
        highWater,
        dropped,
        quiet: tail.length === 0,
      }
    }

    from = Number(sinceId) + 1
    if (Number(sinceId) < oldest - 1) {
      // The caller's cursor points at events that were already dropped. Say so
      // instead of pretending there was nothing to see.
      staleSince = true
      from = oldest
    }

    const picked = items.filter((event) => event.id >= from).slice(0, size)
    const last = picked.length > 0 ? picked[picked.length - 1].id : Number(sinceId) || highWater
    return {
      events: picked.sort(chronological),
      nextId: Math.min(last, highWater) || highWater,
      pending: Math.max(0, items.filter((event) => event.id > last).length),
      staleSince,
      highWater,
      dropped,
      quiet: picked.length === 0 && !staleSince,
    }
  }

  /**
   * Long poll: resolve with the first new event batch, or with `timedOut: true`
   * when `waitMs` passes. Timing out is not an error.
   */
  async function wait({ sinceId = null, waitMs = 30_000, pollMs = 200, limit = 100 } = {}) {
    // A caller without a cursor means "wait for what happens from now on", so
    // start at the high-water mark instead of replaying history.
    const cursor = sinceId === null || sinceId === undefined ? highWater : Number(sinceId)
    const deadline = now() + Math.max(0, waitMs)
    for (;;) {
      const got = read({ sinceId: cursor, limit })
      if (got.events.length > 0) return { ...got, timedOut: false }
      if (now() >= deadline) return { ...got, timedOut: true }
      await new Promise((resolve) => setTimeout(resolve, Math.max(50, pollMs)))
    }
  }

  /** Drop every buffered event; ids keep counting up so cursors stay valid. */
  function clear() {
    items.length = 0
  }

  function size() {
    return { count: items.length, capacity, highWater, dropped }
  }

  return { add, read, wait, clear, size }
}
