/**
 * One authoritative "is the desktop pet there?" answer — and the newest line
 * held for it while it is not.
 *
 * The 2026-12-09 wiring review found three callers forming their own opinion of
 * the same standalone app: the stream lease renews every second, the settings
 * page probes on its own schedule, and a failed delivery is a third verdict.
 * They can disagree (the lease is still inside its 3 s window while a delivery
 * has already failed), so the page says "connected" and the bubble path says
 * "offline". After a drop, the delivery backoff then mutes the pet for up to
 * 30 seconds, and the newest line that arrived meanwhile is thrown away: the
 * recovery is silent even though the pet is back.
 *
 * This module is the single state every caller reads instead:
 *
 *   - a probe verdict is cached for `ttlMs`, but only `connected` is worth
 *     caching: an offline pet can only be noticed by probing again, so recovery
 *     must never be hidden behind a TTL;
 *   - a caller arriving while a probe is in flight joins that probe (single
 *     flight), so the lease, the settings page and a retry cost one request;
 *   - `noteResult` folds a result the caller already has (a POST, a lease
 *     renewal, a status page) into the same state without a request;
 *   - `reset()` invalidates in-flight probes, so a late answer cannot resurrect
 *     a state that was deliberately dropped.
 *
 * The offline hold is the other half: while offline, callers `hold()` the newest
 * line instead of dropping it, and the single slot keeps only that line — a
 * backlog replayed after recovery would narrate the past over the present.
 *
 * Pure state machines: no I/O, no timers, no imports. `probe` and `now` are
 * injected, which is what lets the tests pin every transition.
 *
 * @module dsh-game-companion/lib/pet-health
 */

/** The vocabulary every health reader and writer shares. */
export const PET_HEALTH_STATES = Object.freeze({
  unknown: 'unknown',
  connected: 'connected',
  starting: 'starting',
  notRunning: 'not-running',
  tokenError: 'token-error',
  protocolMismatch: 'protocol-mismatch',
  error: 'error',
})

const STATE_VALUES = new Set(Object.values(PET_HEALTH_STATES))

/** A `detail` is a one-line reason; a provider body does not belong in it. */
const DETAIL_MAX = 200

/**
 * Failure tokens that mean "nothing answered on that port". A token such as
 * `settings` lands here too: a config that cannot be read is not a refusal from
 * a running app, it just blocks the same delivery path.
 */
const NETWORK_CODES = new Set(['timeout', 'network', 'ECONNREFUSED', 'ENOTFOUND', 'EADDRNOTAVAIL', 'ECONNRESET', 'settings'])

/** Node buries the interesting part of a connect failure in the message. */
const NETWORK_TEXT = /ECONNREFUSED|ETIMEDOUT|timeout/iu

/** Resolve an injected clock to a callable, so a missing `now` cannot crash. */
function clockOf(now) {
  return typeof now === 'function' ? now : () => Date.now()
}

/** Read the clock once; an unusable value becomes 0 rather than `NaN` in `ageMs`. */
function readTime(clock) {
  let value
  try {
    value = clock()
  } catch {
    value = NaN
  }
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

/** Trim an optional text field; `undefined`, `null` and non-strings become ''. */
function textOf(value) {
  if (typeof value === 'string') return value.trim()
  if (value === undefined || value === null) return ''
  return String(value).trim()
}

/** A detail is trimmed and capped; the rest of a provider body is noise. */
function detailOf(value) {
  return textOf(value).slice(0, DETAIL_MAX)
}

/**
 * The reason a discarded result still proves the app is not running, or ''.
 *
 * A refused connect means "not running"; an HTTP error does not, because
 * something on the port answered. The spec names both the token and the wrapped
 * error text, because node-fetch puts the code in one and the message in the
 * other depending on the call site.
 */
function networkReason(result) {
  const code = textOf(result.code)
  const error = textOf(result.error)
  if (NETWORK_CODES.has(code) || NETWORK_CODES.has(error)) return code || error
  if (error !== '' && NETWORK_TEXT.test(error)) return code || error
  return ''
}

/** Best one-line reason for a probe that threw instead of answering. */
function failureDetail(error) {
  if (error !== undefined && error !== null) {
    const message = textOf(error.message)
    if (message !== '') return message.slice(0, DETAIL_MAX)
    const text = detailOf(error)
    if (text !== '') return text
  }
  return 'probe-failed'
}

/**
 * Create the pet health state machine.
 *
 * @param {object} [options]
 * @param {() => (Promise<object>|object)} [options.probe] performs the real
 *   status request; a synchronous throw and a rejected promise both become
 *   `state:'error'` and never escape
 * @param {() => number} [options.now] clock, injected for tests
 * @param {number} [options.ttlMs] how long a `connected` verdict may be reused
 * @param {number} [options.staleMs] age after which `peek().stale` is true
 * @param {(flip: {from: string, to: string, detail: string, afterMs: number}) => void} [options.onFlip]
 *   called once per observed state change; exceptions are swallowed
 * @returns {{
 *   peek: () => {state: string, online: boolean, at: number, ageMs: number, stale: boolean, detail: string},
 *   ensure: (options?: {force?: boolean}) => Promise<object>,
 *   reset: () => object,
 *   noteResult: (result: object) => object,
 *   polling: () => boolean,
 * }} the state machine; no method throws outward
 */
export function createPetHealth({ probe, now = () => Date.now(), ttlMs = 2000, staleMs = 10000, onFlip = null } = {}) {
  const clock = clockOf(now)
  const connectTtlMs = Number.isFinite(Number(ttlMs)) ? Math.max(0, Number(ttlMs)) : 2000
  const staleAfterMs = Number.isFinite(Number(staleMs)) ? Math.max(0, Number(staleMs)) : 10000
  const listener = typeof onFlip === 'function' ? onFlip : null

  // `at` is the last accepted observation, not the last change: the cache, the
  // stale flag and an `onFlip`'s `afterMs` all need the observation time, and a
  // same-state refresh is still a useful observation (`noteResult` makes those
  // cheap). 0 means "never observed" and keeps the first flip at afterMs 0.
  let state = PET_HEALTH_STATES.unknown
  let detail = ''
  let at = 0
  let probing = null
  let epoch = 0

  /** One read-only view, anchored to one clock reading. */
  function snapshot(observedAt) {
    const ageMs = at > 0 ? observedAt - at : 0
    return {
      state,
      online: state === PET_HEALTH_STATES.connected,
      at,
      ageMs,
      stale: at === 0 || ageMs > staleAfterMs,
      detail,
    }
  }

  /** What the caller can see right now, without touching the probe. */
  function peek() {
    return snapshot(readTime(clock))
  }

  /**
   * Apply one observation and, if the state actually moved, tell the listener.
   *
   * `afterMs` is measured from the previous observation (not the previous
   * change): a listener wants to know how old the picture it replaces was, which
   * is the number the lease and the settings page would also log. A listener is
   * an observer, so its exception must not roll the observation back.
   *
   * @param {string} nextState one of PET_HEALTH_STATES
   * @param {string} nextDetail one-line reason, '' when there is none
   * @returns {object} the new peek() snapshot
   */
  function applyObservation(nextState, nextDetail) {
    const observedAt = readTime(clock)
    const from = state
    const afterMs = at > 0 ? Math.max(0, observedAt - at) : 0
    state = nextState
    detail = nextDetail
    at = observedAt
    if (from !== nextState && listener !== null) {
      try {
        listener({ from, to: nextState, detail: nextDetail, afterMs })
      } catch {
        // Listener errors are never health errors.
      }
    }
    return snapshot(observedAt)
  }

  /** Turn whatever `probe()` resolved to into a state; unknown shapes are errors. */
  function applyProbeResult(result) {
    if (result === null || typeof result !== 'object') {
      return applyObservation(PET_HEALTH_STATES.error, 'invalid-probe-result')
    }
    const declared = textOf(result.state)
    if (STATE_VALUES.has(declared)) return applyObservation(declared, detailOf(result.detail))
    if (result.ok === true) return applyObservation(PET_HEALTH_STATES.connected, detailOf(result.detail))
    return applyObservation(
      PET_HEALTH_STATES.error,
      detailOf(result.detail) || (declared === '' ? 'invalid-probe-result' : 'unknown-state:' + declared),
    )
  }

  /**
   * Ask for the current state, probing only when the cache cannot answer.
   *
   * The cache rule is deliberately asymmetric: only `connected` is worth
   * trusting for `ttlMs`, because an offline pet can only be noticed by probing
   * again — that probe cadence is the recovery detector. `force` is for "the
   * player asked, show me now". A caller arriving during a probe gets the same
   * promise, not a second request.
   *
   * @param {{force?: boolean}} [options]
   * @returns {Promise<object>} the peek() snapshot once the probe has settled
   */
  function ensure({ force = false } = {}) {
    if (probing !== null) return probing
    const cached = peek()
    if (!force && cached.online && cached.ageMs < connectTtlMs) return Promise.resolve(cached)

    // The promise is created and stored before probe() is called, so even a
    // probe that re-enters ensure() can never start a second one.
    const startEpoch = epoch
    let settle
    const pending = new Promise((resolve) => {
      settle = resolve
    })
    probing = pending

    const finish = (apply) => {
      try {
        if (epoch === startEpoch) apply()
      } catch {
        // A malformed answer must not leave the caller waiting forever.
      } finally {
        probing = null
        settle(peek())
      }
    }

    let answer
    try {
      answer = probe()
    } catch (error) {
      finish(() => applyObservation(PET_HEALTH_STATES.error, failureDetail(error)))
      return pending
    }
    Promise.resolve(answer).then(
      (result) => finish(() => applyProbeResult(result)),
      (error) => finish(() => applyObservation(PET_HEALTH_STATES.error, failureDetail(error))),
    )
    return pending
  }

  /**
   * Drop everything, including the answer to a probe already in flight.
   *
   * The epoch bump is the whole point: the caller decided the old observation is
   * meaningless (the player switched pet settings, the watch stopped and started
   * again), so a late probe resolving "connected" must not write itself back.
   *
   * @returns {object} the fresh unknown snapshot
   */
  function reset() {
    state = PET_HEALTH_STATES.unknown
    detail = ''
    at = 0
    epoch += 1
    return peek()
  }

  /**
   * Fold a result the caller already has into the state, without a request.
   *
   * Delivery failures, lease renewals and the status page all learn something
   * about the app; letting each of them write the same state is what stops the
   * three verdicts from disagreeing. A result that carries a known `state` (a
   * `status()` return, including its detail) is adopted as-is. Otherwise the
   * HTTP status decides — any answer in 100–599 means the process is alive, so
   * 409/413/429 are not outages — and only a network-class code counts as
   * not-running. A result that proves nothing leaves state and time untouched.
   *
   * @param {unknown} result a backend/delivery/lease/status result
   * @returns {object} the resulting peek() snapshot
   */
  function noteResult(result) {
    if (result === null || typeof result !== 'object') return peek()
    const declared = textOf(result.state)
    if (STATE_VALUES.has(declared)) return applyObservation(declared, detailOf(result.detail))
    if (result.ok === true) return applyObservation(PET_HEALTH_STATES.connected, detailOf(result.detail))
    const status = Number(result.httpStatus)
    if (status === 401) {
      return applyObservation(PET_HEALTH_STATES.tokenError, detailOf(result.detail) || detailOf(result.error))
    }
    if (Number.isFinite(status) && status >= 100 && status <= 599) {
      return applyObservation(PET_HEALTH_STATES.connected, detailOf(result.detail))
    }
    const reason = networkReason(result)
    if (reason !== '') return applyObservation(PET_HEALTH_STATES.notRunning, detailOf(reason))
    return peek()
  }

  /** Is a probe in flight right now? */
  function polling() {
    return probing !== null
  }

  return { peek, ensure, reset, noteResult, polling }
}

/**
 * A single slot for the newest line that arrived while the pet was offline.
 *
 * The old behaviour threw that line away: a failed delivery started a backoff,
 * and the next beat overwrote what had not been said, so the pet stayed silent
 * after it came back. One slot means recovery flushes exactly one line — the
 * newest, the one the player can still connect to the moment — and `since` tells
 * the caller how long the gap lasted. No queue: replaying a backlog would
 * narrate the past over the present.
 *
 * @param {object} [options]
 * @param {() => number} [options.now] clock for `since`, injected for tests
 * @returns {{
 *   hold: (entry: object) => ({entry: object, overwritten: number, count: number}|null),
 *   take: () => object|null,
 *   state: () => {entry: object|null, count: number, since: number},
 *   clear: () => object|null,
 * }} the slot; an object without usable text is ignored
 */
export function createOfflineHold({ now = () => Date.now() } = {}) {
  const clock = clockOf(now)
  // `since` is when the slot first became occupied and survives an overwrite:
  // it describes the offline stretch, not the newest line.
  let entry = null
  let since = 0

  /**
   * Remember the newest line. A line without a usable `text` is not a line and
   * leaves the slot alone.
   *
   * @param {object} input the entry the caller would have delivered
   * @returns {{entry: object, overwritten: number, count: number}|null}
   */
  function hold(input) {
    if (input === null || typeof input !== 'object') return null
    if (textOf(input.text) === '') return null
    const overwritten = entry === null ? 0 : 1
    if (entry === null) since = readTime(clock)
    entry = input
    return { entry, overwritten, count: 1 }
  }

  /** Take the held line and empty the slot; null when nothing was held. */
  function take() {
    if (entry === null) return null
    const taken = entry
    entry = null
    since = 0
    return taken
  }

  /** What is held, how much, and since when the offline stretch began. */
  function state() {
    return { entry, count: entry === null ? 0 : 1, since: entry === null ? 0 : since }
  }

  /** Empty the slot and return what was in it; null when it was empty. */
  function clear() {
    const previous = entry
    entry = null
    since = 0
    return previous
  }

  return { hold, take, state, clear }
}
