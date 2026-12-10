/**
 * Delivery outcomes and per-endpoint backoff.
 *
 * Why this module exists: dsh-pet's /broadcast answers HTTP 200 for both an
 * accepted and a refused line (`body.ok` carries the verdict), the standalone
 * app can accept a line and still never show it, and a webhook can answer 5xx or
 * time out mid-request. Before this module every one of those collapsed into
 * `{ ok: false, error }`, so a debrief could not tell whether "the pet stayed
 * silent" because the model produced no line, because the backend declined it,
 * or because the endpoint was unreachable. A flapping endpoint also kept being
 * hit at full rate because there was nowhere to remember a wait.
 *
 * So this module is the shared vocabulary for that difference: five outcomes
 * with an explicit `retriable` flag, an exponential wait ladder for the endpoints
 * that deserve one, and a log-safe endpoint key — webhook URLs routinely carry a
 * token in their query string or userinfo, and those must never reach a decision
 * log or a review folder.
 *
 * Pure logic: no I/O, no timers, and no clock except the explicit `now` argument
 * (with Date.now() only as a convenience fallback). The classification matrix
 * and the backoff ladder can therefore be replayed deterministically in tests.
 *
 * @module dsh-game-companion/lib/delivery-outcome
 */

/**
 * The five fates of one delivery attempt:
 *
 *   OK         the endpoint accepted the line (this is not proof it was shown —
 *              the standalone app reports that separately in the event ring)
 *   SKIP       nothing was sent on purpose (off, empty text, missing token,
 *              missing endpoint); never an error and never worth a wait
 *   SOFT-FAIL  the endpoint answered, but with a refusal (`body.ok === false`,
 *              typically over HTTP 200 for dsh-pet / the standalone app)
 *   THROTTLE   the endpoint asked us to slow down (429) or is unhealthy (5xx)
 *   FAIL       everything else: 4xx semantic refusals, timeouts, network faults
 */
export const DELIVERY_OUTCOMES = Object.freeze({
  OK: 'OK',
  SKIP: 'SKIP',
  SOFT_FAIL: 'SOFT-FAIL',
  THROTTLE: 'THROTTLE',
  FAIL: 'FAIL',
})

/** First wait after a failure; each further consecutive failure doubles it. */
export const DELIVERY_BACKOFF_BASE_MS = 30_000

/** Ladder ceiling, so a dead endpoint is still probed at least every five minutes. */
export const DELIVERY_BACKOFF_MAX_MS = 300_000

/**
 * Failure texts that mean "the attempt itself was transport noise" and are worth
 * retrying: aborted/timeout errors and socket-level errno values from fetch.
 * Kept as text because the callers only keep the error message, not the object.
 */
const RETRIABLE_FAILURE_PATTERN = /ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT|ESOCKETTIMEDOUT|socket hang up|fetch failed|network|timed out|timeout|aborted/i

/**
 * Deliberate non-sends. Both spellings of "empty text" appear in the codebase, so
 * both are recognised; the comparison is case-insensitive because these strings
 * cross a config/UI boundary.
 */
const SKIP_TOKENS = new Set([
  'off',
  'empty text',
  'empty-text',
  'token-missing',
  'skipped',
  'no endpoint',
])

/**
 * The standalone app's default port (STANDALONE_DEFAULT_PORT in pet-backend.js).
 * Repeated here instead of imported: this module must stay free of Node builtins,
 * and importing pet-backend would pull in node:fs/promises just for a constant.
 */
const STANDALONE_DEFAULT_PORT = 17890

/** A decision log must not carry an unbounded endpoint body in its error field. */
const ERROR_MAX_CHARS = 200

/** Coerce a scalar into a trimmed non-empty string; anything else becomes ''. */
function stringValue(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** First usable text among the candidates ('' when all are empty). */
function firstText(...values) {
  for (const value of values) {
    const text = stringValue(value)
    if (text !== '') return text
  }
  return ''
}

/** 4xx is a semantic refusal: the same payload cannot start succeeding. */
function isSemanticClientError(httpStatus) {
  return httpStatus >= 400 && httpStatus < 500
}

/**
 * Read the HTTP status out of a backend result. `httpStatus` is the documented
 * field; a numeric `status` is also accepted because response objects and some
 * older callers use that spelling (a string `status` such as 'queued' is not an
 * HTTP status and must not be misread as one).
 *
 * @param {object} result
 * @returns {number} 0 when the result carries no HTTP status at all
 */
function normalizeHttpStatus(result) {
  const direct = Number(result.httpStatus)
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct)
  const legacy = Number(result.status)
  if (Number.isFinite(legacy) && legacy >= 100 && legacy <= 599) return Math.round(legacy)
  return 0
}

/**
 * Recognise a deliberate non-send, checking `code` before `error` because the
 * code is the machine-written field while the error is human-facing prose.
 *
 * @param {object} result
 * @returns {string} the matched token, or '' when this is a real failure
 */
function skipToken(result) {
  for (const candidate of [result.code, result.error]) {
    const text = stringValue(candidate).toLowerCase()
    if (text !== '' && SKIP_TOKENS.has(text)) return text
  }
  return ''
}

/**
 * Build the human-facing error line, truncated so a decision log stays bounded.
 * The order mirrors how much the backend already told us: its own error, then
 * its code, then the HTTP status as a last resort, then 'unknown'.
 *
 * @param {object} result
 * @param {number} httpStatus
 * @returns {string}
 */
function describeError(result, httpStatus) {
  const text = firstText(result.error, result.code)
    || (httpStatus > 0 ? `HTTP ${httpStatus}` : '')
    || 'unknown'
  return text.length > ERROR_MAX_CHARS ? text.slice(0, ERROR_MAX_CHARS) : text
}

/**
 * Does a FAIL result deserve another try? A 4xx will not change its mind; a
 * transport-level fault (timeout, ECONNREFUSED, DNS) might. Everything we cannot
 * classify is treated as not retriable, so a bug cannot turn into a hot loop.
 *
 * @param {object} result
 * @param {number} httpStatus
 * @returns {boolean}
 */
function isRetriableFailure(result, httpStatus) {
  if (isSemanticClientError(httpStatus)) return false
  const signal = [
    result.code,
    result.error,
    result.name,
    result.cause && result.cause.code,
  ].map(stringValue).filter((text) => text !== '').join(' ')
  return RETRIABLE_FAILURE_PATTERN.test(signal)
}

/**
 * Turn whatever a backend returned into one of the five outcomes.
 *
 * This is the one place that knows the whole matrix, so index.js only logs the
 * result instead of re-deriving "was that a refusal or a failure?".
 *
 * @param {{ ok?: boolean, code?: string, error?: string, httpStatus?: number,
 *   softFail?: boolean } | null | undefined} result
 * @returns {{
 *   outcome: 'OK'|'SKIP'|'SOFT-FAIL'|'THROTTLE'|'FAIL',
 *   code: string,
 *   httpStatus: number,
 *   softFail: boolean,
 *   retriable: boolean,
 *   error: string,
 * }} a fresh plain object; `httpStatus` is 0 when there was none
 */
export function classifyDelivery(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    return {
      outcome: DELIVERY_OUTCOMES.FAIL,
      code: 'no-result',
      httpStatus: 0,
      softFail: false,
      retriable: false,
      error: 'unknown',
    }
  }
  const httpStatus = normalizeHttpStatus(result)

  if (result.ok === true) {
    return {
      outcome: DELIVERY_OUTCOMES.OK,
      code: firstText(result.status, result.code) || 'accepted',
      httpStatus,
      softFail: false,
      retriable: false,
      error: '',
    }
  }

  const skip = skipToken(result)
  if (skip !== '') {
    return {
      outcome: DELIVERY_OUTCOMES.SKIP,
      code: firstText(result.code) || skip,
      httpStatus,
      softFail: false,
      retriable: false,
      error: describeError(result, httpStatus),
    }
  }

  if (httpStatus === 429 || httpStatus >= 500) {
    return {
      outcome: DELIVERY_OUTCOMES.THROTTLE,
      code: firstText(result.code) || `http-${httpStatus}`,
      httpStatus,
      softFail: false,
      retriable: true,
      error: describeError(result, httpStatus),
    }
  }

  // dsh-pet and the standalone app both refuse over HTTP 200 with ok:false; a
  // backend that flags softFail explicitly counts even without a 2xx status.
  if (result.ok === false && (result.softFail === true || (httpStatus >= 200 && httpStatus < 300))) {
    return {
      outcome: DELIVERY_OUTCOMES.SOFT_FAIL,
      code: firstText(result.code) || 'soft-fail',
      httpStatus,
      softFail: true,
      retriable: true,
      error: describeError(result, httpStatus),
    }
  }

  return {
    outcome: DELIVERY_OUTCOMES.FAIL,
    code: firstText(result.code) || (httpStatus > 0 ? `http-${httpStatus}` : 'fail'),
    httpStatus,
    softFail: false,
    retriable: isRetriableFailure(result, httpStatus),
    error: describeError(result, httpStatus),
  }
}

/**
 * Wait before the next attempt, given how many consecutive failures were just
 * recorded (1-based): 30s, 60s, 120s, 240s, then 300s forever. Capped so a
 * permanently broken endpoint still gets an occasional probe for recovery.
 *
 * @param {number} attempt 1 for the first failure, 2 for the second, ...
 *   non-positive/unusable values behave like the first attempt (no shorter wait
 *   than the base, and never a zero wait)
 * @returns {number} milliseconds
 */
export function nextDeliveryBackoffMs(attempt) {
  return backoffLadder(attempt, DELIVERY_BACKOFF_BASE_MS, DELIVERY_BACKOFF_MAX_MS)
}

/**
 * Exponential ladder with an explicit base/max, shared by the public ladder
 * function and the configurable store below.
 *
 * @param {number} attempt
 * @param {number} base
 * @param {number} max
 * @returns {number}
 */
function backoffLadder(attempt, base, max) {
  const step = Math.floor(Number(attempt))
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  return Math.min(max, base * 2 ** (safeStep - 1))
}

/**
 * A log-safe identity for one delivery target.
 *
 * The key is what the backoff table and the decision log are grouped by, so it
 * must be stable across restarts and must not leak credentials. Webhook URLs are
 * the risky case: `https://user:pass@host/hook?token=…` becomes
 * `webhook@https://host/hook`. Standalone is local-only, so its key is just the
 * loopback port. Unknown kinds keep their name so a future backend still gets a
 * distinct bucket instead of sharing the webhook one.
 *
 * @param {{ kind?: string, endpoint?: string, port?: number }} [target]
 * @returns {string} for example 'off', 'dsh-pet@http://127.0.0.1:62143',
 *   'webhook@https://hooks.example.com/say', 'standalone@127.0.0.1:17890'
 */
export function deliveryEndpointKey({ kind, endpoint, port } = {}) {
  const normalizedKind = stringValue(kind).toLowerCase()
  if (normalizedKind === '' || normalizedKind === 'off') return 'off'
  if (normalizedKind === 'standalone') {
    const numericPort = Number(port)
    const resolvedPort = Number.isFinite(numericPort) && numericPort >= 1 && numericPort <= 65535
      ? Math.round(numericPort)
      : STANDALONE_DEFAULT_PORT
    return `standalone@127.0.0.1:${resolvedPort}`
  }
  // fish-withu is reached in-process, so it has no URL to key by and no per-port
  // instance to tell apart: one stable bucket covers the single desktop pet.
  if (normalizedKind === 'fish-withu') return 'fish-withu@local'
  return `${normalizedKind}@${sanitizeEndpoint(endpoint)}`
}

/**
 * Strip everything from an endpoint that must not end up in a log.
 *
 * A real URL keeps only origin + path: the URL parser already drops userinfo,
 * query and fragment from those parts. A free-form string (a webhook may be
 * pasted without a scheme) is truncated at the first '?', which is where the
 * token would be.
 *
 * @param {unknown} endpoint
 * @returns {string} 'unknown' when the endpoint is missing or empties out
 */
function sanitizeEndpoint(endpoint) {
  const raw = stringValue(endpoint)
  if (raw === '') return 'unknown'
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      const path = url.pathname === '/' ? '' : url.pathname
      return url.origin + path
    } catch { /* not a URL after all; fall back to text truncation */ }
  }
  const head = raw.split('?')[0].trim()
  return head === '' ? 'unknown' : head
}

/** Coerce a duration option that cannot be zero: unusable values use the default. */
function positiveOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/** Coerce an injected `now` to a number; missing/unusable values mean "right now". */
function timeOf(now) {
  const number = Number(now)
  return Number.isFinite(number) ? number : Date.now()
}

/** Normalise a recorded outcome name; anything unknown counts as a failure so a
 * typo cannot silently switch backoff off. A classified result object is also
 * accepted, which is what index.js naturally has at hand. */
function normalizeOutcome(outcome) {
  const raw = outcome !== null && typeof outcome === 'object' ? outcome.outcome : outcome
  const text = stringValue(raw).toUpperCase()
  if (text === DELIVERY_OUTCOMES.OK || text === DELIVERY_OUTCOMES.SKIP) return text
  if (text === DELIVERY_OUTCOMES.SOFT_FAIL
    || text === DELIVERY_OUTCOMES.THROTTLE
    || text === DELIVERY_OUTCOMES.FAIL) return text
  return DELIVERY_OUTCOMES.FAIL
}

/**
 * One backoff table for every endpoint.
 *
 * Why a store instead of a bare number: the plugin can be configured with one
 * backend at a time, but the config can change under it (and index.js may probe
 * more than one target); a single wait would let a broken webhook mute the
 * desktop pet. Entries are keyed by `deliveryEndpointKey`, so each target gets
 * its own ladder and clearing one never clears another.
 *
 * The clock is injected (`now`) to keep the store pure and the gate testable:
 * `gate` answers "may I send to this endpoint at `now`?", `record` advances the
 * ladder, and OK/SKIP are evidence of a healthy endpoint, so they clear it.
 *
 * @param {{ baseMs?: number, maxMs?: number }} [options] ladder shape; defaults
 *   are DELIVERY_BACKOFF_BASE_MS / DELIVERY_BACKOFF_MAX_MS (tests use small ones)
 * @returns {{
 *   gate: (key: string, now?: number) => { gated: boolean, waitMs: number, attempts: number, retryAt: number },
 *   record: (key: string, outcome: string|object, now?: number) => { attempts: number, backoffMs: number, retryAt: number },
 *   reset: (key: string) => boolean,
 *   state: (key: string, now?: number) => { attempts: number, retryAt: number, retryInMs: number, lastOutcome: string },
 *   snapshot: () => Record<string, { attempts: number, retryAt: number, lastOutcome: string }>,
 * }}
 */
export function createEndpointBackoff({ baseMs = DELIVERY_BACKOFF_BASE_MS, maxMs = DELIVERY_BACKOFF_MAX_MS } = {}) {
  const base = positiveOr(baseMs, DELIVERY_BACKOFF_BASE_MS)
  // A ceiling below the base would make the ladder shrink; clamp it so the
  // configured shape can never do that.
  const max = Math.max(base, positiveOr(maxMs, DELIVERY_BACKOFF_MAX_MS))
  /** @type {Map<string, { attempts: number, retryAt: number, lastOutcome: string }>} */
  const entries = new Map()

  const keyOf = (key) => String(key ?? '')

  /**
   * Ask whether a send to this endpoint is allowed at `now`.
   *
   * @param {string} key endpoint key
   * @param {number} [now] epoch ms; defaults to the current time
   * @returns {{ gated: boolean, waitMs: number, attempts: number, retryAt: number }}
   *   gated true while `now` is before retryAt; waitMs is the remaining wait
   *   (0 when the gate is open). Read-only: the gate never creates an entry.
   */
  function gate(key, now) {
    const at = timeOf(now)
    const entry = entries.get(keyOf(key))
    if (entry === undefined) return { gated: false, waitMs: 0, attempts: 0, retryAt: 0 }
    const waitMs = Math.max(0, entry.retryAt - at)
    return { gated: waitMs > 0, waitMs, attempts: entry.attempts, retryAt: entry.retryAt }
  }

  /**
   * Record one attempt's outcome and advance (or clear) its endpoint ladder.
   * OK and SKIP clear the entry: a working/skipped target has no wait to serve.
   *
   * @param {string} key endpoint key
   * @param {string|{ outcome: string }} outcome one of DELIVERY_OUTCOMES
   * @param {number} [now] epoch ms; defaults to the current time
   * @returns {{ attempts: number, backoffMs: number, retryAt: number }}
   *   the new ladder position; all zeros when the entry was cleared
   */
  function record(key, outcome, now) {
    const at = timeOf(now)
    const storeKey = keyOf(key)
    const value = normalizeOutcome(outcome)
    if (value === DELIVERY_OUTCOMES.OK || value === DELIVERY_OUTCOMES.SKIP) {
      entries.delete(storeKey)
      return { attempts: 0, backoffMs: 0, retryAt: 0 }
    }
    const previous = entries.get(storeKey)
    const attempts = (previous === undefined ? 0 : previous.attempts) + 1
    const backoffMs = backoffLadder(attempts, base, max)
    const retryAt = at + backoffMs
    entries.set(storeKey, { attempts, retryAt, lastOutcome: value })
    return { attempts, backoffMs, retryAt }
  }

  /**
   * Forget one endpoint's ladder (config change, explicit "retry now" button).
   *
   * @param {string} key endpoint key
   * @returns {boolean} whether there was anything to forget
   */
  function reset(key) {
    return entries.delete(keyOf(key))
  }

  /**
   * Inspect one endpoint's ladder without changing it.
   *
   * @param {string} key endpoint key
   * @param {number} [now] epoch ms for retryInMs; defaults to the current time
   * @returns {{ attempts: number, retryAt: number, retryInMs: number, lastOutcome: string }}
   *   all zeros / '' when the endpoint has no entry
   */
  function state(key, now) {
    const entry = entries.get(keyOf(key))
    if (entry === undefined) return { attempts: 0, retryAt: 0, retryInMs: 0, lastOutcome: '' }
    return {
      attempts: entry.attempts,
      retryAt: entry.retryAt,
      retryInMs: Math.max(0, entry.retryAt - timeOf(now)),
      lastOutcome: entry.lastOutcome,
    }
  }

  /**
   * The whole table, for a decision log or a test that checks endpoints stay
   * independent. Plain object keyed by endpoint; safe to log (keys are already
   * sanitized) and a copy, not the internal Map.
   *
   * @returns {Record<string, { attempts: number, retryAt: number, lastOutcome: string }>}
   */
  function snapshot() {
    const table = {}
    for (const [key, entry] of entries) {
      table[key] = { attempts: entry.attempts, retryAt: entry.retryAt, lastOutcome: entry.lastOutcome }
    }
    return table
  }

  return { gate, record, reset, state, snapshot }
}
