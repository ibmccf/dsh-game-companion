/**
 * The delivery-outcome matrix and the per-endpoint backoff table are pure, so
 * every rule stated in the module can be pinned here: what one backend answer
 * maps to, how long a failure silences (and does not silence) an endpoint, and
 * which parts of a webhook URL must never reach a decision log.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DELIVERY_BACKOFF_BASE_MS,
  DELIVERY_BACKOFF_MAX_MS,
  DELIVERY_OUTCOMES,
  classifyDelivery,
  createEndpointBackoff,
  deliveryEndpointKey,
  nextDeliveryBackoffMs,
} from '../lib/delivery-outcome.js'

test('the five outcome names are a frozen vocabulary', () => {
  assert.deepEqual(DELIVERY_OUTCOMES, {
    OK: 'OK',
    SKIP: 'SKIP',
    SOFT_FAIL: 'SOFT-FAIL',
    THROTTLE: 'THROTTLE',
    FAIL: 'FAIL',
  })
  assert.ok(Object.isFrozen(DELIVERY_OUTCOMES))
  assert.equal(DELIVERY_BACKOFF_BASE_MS, 30_000)
  assert.equal(DELIVERY_BACKOFF_MAX_MS, 300_000)
})

test('a 2xx result with ok:true is OK and is never retried', () => {
  const classified = classifyDelivery({ ok: true, httpStatus: 200 })
  assert.deepEqual(classified, {
    outcome: 'OK',
    code: 'accepted',
    httpStatus: 200,
    softFail: false,
    retriable: false,
    error: '',
  })
  // A backend that reports its own status label keeps it as the code.
  assert.equal(classifyDelivery({ ok: true, status: 'queued', httpStatus: 200 }).code, 'queued')
})

test('HTTP 200 with ok:false is a SOFT-FAIL, not an error', () => {
  // dsh-pet / the standalone app refuse over 200; this is the case that used to
  // be indistinguishable from a real failure.
  const classified = classifyDelivery({ ok: false, httpStatus: 200, error: 'pet not shown' })
  assert.equal(classified.outcome, 'SOFT-FAIL')
  assert.equal(classified.code, 'soft-fail')
  assert.equal(classified.httpStatus, 200)
  assert.equal(classified.softFail, true)
  assert.equal(classified.retriable, true)
  assert.equal(classified.error, 'pet not shown')
})

test('an explicit softFail flag works without a 2xx status', () => {
  const classified = classifyDelivery({ ok: false, softFail: true, error: 'declined' })
  assert.equal(classified.outcome, 'SOFT-FAIL')
  assert.equal(classified.httpStatus, 0)
  assert.equal(classified.softFail, true)
  assert.equal(classified.retriable, true)
  assert.equal(classified.error, 'declined')
})

test('429 and 5xx are THROTTLE, which is retriable', () => {
  for (const httpStatus of [429, 500, 502, 503]) {
    const classified = classifyDelivery({ ok: false, httpStatus })
    assert.equal(classified.outcome, 'THROTTLE', `status ${httpStatus}`)
    assert.equal(classified.code, `http-${httpStatus}`)
    assert.equal(classified.httpStatus, httpStatus)
    assert.equal(classified.retriable, true)
    assert.equal(classified.softFail, false)
  }
})

test('4xx semantic refusals are FAIL and not retriable', () => {
  for (const httpStatus of [400, 401, 409, 410, 413]) {
    const classified = classifyDelivery({ ok: false, httpStatus })
    assert.equal(classified.outcome, 'FAIL', `status ${httpStatus}`)
    assert.equal(classified.httpStatus, httpStatus)
    assert.equal(classified.code, `http-${httpStatus}`)
    assert.equal(classified.retriable, false)
    assert.equal(classified.error, `HTTP ${httpStatus}`)
  }
  assert.equal(classifyDelivery({ ok: false, httpStatus: 401, error: 'unauthorized' }).error, 'unauthorized')
})

test('network and timeout faults are retriable FAILs', () => {
  const refused = classifyDelivery({ ok: false, error: 'connect ECONNREFUSED 127.0.0.1:62143' })
  assert.equal(refused.outcome, 'FAIL')
  assert.equal(refused.httpStatus, 0)
  assert.equal(refused.code, 'fail')
  assert.equal(refused.retriable, true)
  assert.match(refused.error, /ECONNREFUSED/)

  const timedOut = classifyDelivery({ ok: false, error: 'timeout', code: 'timeout' })
  assert.equal(timedOut.outcome, 'FAIL')
  assert.equal(timedOut.code, 'timeout')
  assert.equal(timedOut.retriable, true)

  assert.equal(classifyDelivery({ ok: false, error: 'getaddrinfo ENOTFOUND hooks.example.com' }).retriable, true)
})

test('deliberate non-sends are SKIP, never errors', () => {
  const cases = [
    [{ ok: false, error: 'off' }, 'off'],
    [{ ok: false, error: 'empty text' }, 'empty text'],
    [{ ok: false, error: 'empty-text' }, 'empty-text'],
    [{ ok: false, code: 'token-missing' }, 'token-missing'],
    [{ ok: false, error: 'skipped' }, 'skipped'],
    [{ ok: false, error: 'no endpoint' }, 'no endpoint'],
  ]
  for (const [result, token] of cases) {
    const classified = classifyDelivery(result)
    assert.equal(classified.outcome, 'SKIP', token)
    assert.equal(classified.httpStatus, 0)
    assert.equal(classified.retriable, false)
    assert.equal(classified.softFail, false)
  }
  // The token comes from a config/UI boundary, so casing must not matter.
  const upper = classifyDelivery({ ok: false, error: 'OFF' })
  assert.equal(upper.outcome, 'SKIP')
  assert.equal(upper.code, 'off')
  assert.equal(upper.error, 'OFF')
})

test('a missing or malformed result is a FAIL with code no-result', () => {
  for (const invalid of [null, undefined, 'oops', 42, []]) {
    const classified = classifyDelivery(invalid)
    assert.equal(classified.outcome, 'FAIL', String(invalid))
    assert.equal(classified.code, 'no-result')
    assert.equal(classified.httpStatus, 0)
    assert.equal(classified.retriable, false)
    assert.equal(classified.error, 'unknown')
  }
})

test('an object with no verdict at all is a plain FAIL', () => {
  const classified = classifyDelivery({})
  assert.equal(classified.outcome, 'FAIL')
  assert.equal(classified.code, 'fail')
  assert.equal(classified.retriable, false)
  assert.equal(classified.error, 'unknown')
})

test('the error line falls back from error to code to HTTP status', () => {
  assert.equal(classifyDelivery({ ok: false, error: 'boom', code: 'x' }).error, 'boom')
  assert.equal(classifyDelivery({ ok: false, code: 'weird-thing' }).error, 'weird-thing')
  assert.equal(classifyDelivery({ ok: false, httpStatus: 401 }).error, 'HTTP 401')
  assert.equal(classifyDelivery({}).error, 'unknown')
})

test('an over-long backend error is truncated for the decision log', () => {
  const long = '连接失败'.repeat(120)
  const classified = classifyDelivery({ ok: false, error: long })
  assert.equal(classified.error.length, 200)
  assert.ok(long.startsWith(classified.error))
})

test('a numeric status is read as HTTP, a string status label is not', () => {
  const throttled = classifyDelivery({ ok: false, status: 429 })
  assert.equal(throttled.outcome, 'THROTTLE')
  assert.equal(throttled.httpStatus, 429)
  assert.equal(throttled.code, 'http-429')

  const queued = classifyDelivery({ ok: true, status: 'queued' })
  assert.equal(queued.outcome, 'OK')
  assert.equal(queued.httpStatus, 0)
  assert.equal(queued.code, 'queued')
})

test('the backoff ladder doubles from 30s and caps at 5 minutes', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7].map(nextDeliveryBackoffMs),
    [30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000],
  )
})

test('a missing or non-positive attempt behaves like the first', () => {
  for (const attempt of [0, -1, NaN, undefined, 'nope']) {
    assert.equal(nextDeliveryBackoffMs(attempt), DELIVERY_BACKOFF_BASE_MS, String(attempt))
  }
})

test('the gate opens when the recorded wait ends', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  assert.deepEqual(store.gate('ep', 0), { gated: false, waitMs: 0, attempts: 0, retryAt: 0 })
  assert.deepEqual(store.record('ep', 'FAIL', 0), { attempts: 1, backoffMs: 1000, retryAt: 1000 })
  assert.deepEqual(store.gate('ep', 250), { gated: true, waitMs: 750, attempts: 1, retryAt: 1000 })
  assert.deepEqual(store.gate('ep', 1000), { gated: false, waitMs: 0, attempts: 1, retryAt: 1000 })
})

test('each consecutive failure waits longer, up to the configured ceiling', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  assert.deepEqual(store.record('ep', 'THROTTLE', 0), { attempts: 1, backoffMs: 1000, retryAt: 1000 })
  assert.deepEqual(store.record('ep', 'FAIL', 1000), { attempts: 2, backoffMs: 2000, retryAt: 3000 })
  assert.deepEqual(store.record('ep', 'SOFT-FAIL', 3000), { attempts: 3, backoffMs: 4000, retryAt: 7000 })
  assert.deepEqual(store.record('ep', 'FAIL', 7000), { attempts: 4, backoffMs: 4000, retryAt: 11_000 })
  assert.equal(store.state('ep', 11_000).retryInMs, 0)
})

test('OK and SKIP clear the endpoint ladder', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  store.record('ep', 'FAIL', 0)
  assert.equal(store.gate('ep', 0).gated, true)
  assert.deepEqual(store.record('ep', 'OK', 100), { attempts: 0, backoffMs: 0, retryAt: 0 })
  assert.equal(store.gate('ep', 100).gated, false)
  assert.equal(store.state('ep', 100).attempts, 0)

  store.record('ep', 'THROTTLE', 200)
  assert.equal(store.gate('ep', 200).gated, true)
  store.record('ep', 'SKIP', 300)
  assert.equal(store.gate('ep', 300).gated, false)
})

test('two endpoints keep independent ladders', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  const pet = deliveryEndpointKey({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:62143' })
  const hook = deliveryEndpointKey({ kind: 'webhook', endpoint: 'https://hooks.example.com/say?token=t' })
  store.record(pet, 'SOFT-FAIL', 0)
  store.record(pet, 'SOFT-FAIL', 1000)
  store.record(hook, 'FAIL', 1000)

  assert.deepEqual(store.gate(pet, 1500), { gated: true, waitMs: 1500, attempts: 2, retryAt: 3000 })
  assert.deepEqual(store.gate(hook, 1500), { gated: true, waitMs: 500, attempts: 1, retryAt: 2000 })
  assert.deepEqual(Object.keys(store.snapshot()).sort(), [pet, hook].sort())

  store.record(hook, 'OK', 2000)
  assert.equal(store.gate(hook, 2000).gated, false, 'clearing the webhook leaves the pet gated')
  assert.equal(store.gate(pet, 2000).gated, true)
})

test('state and snapshot describe the whole table', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  assert.deepEqual(store.state('missing', 500), { attempts: 0, retryAt: 0, retryInMs: 0, lastOutcome: '' })
  store.record('a', 'FAIL', 0)
  store.record('b', 'THROTTLE', 1000)
  assert.deepEqual(store.state('a', 400), { attempts: 1, retryAt: 1000, retryInMs: 600, lastOutcome: 'FAIL' })
  assert.deepEqual(store.snapshot(), {
    a: { attempts: 1, retryAt: 1000, lastOutcome: 'FAIL' },
    b: { attempts: 1, retryAt: 2000, lastOutcome: 'THROTTLE' },
  })
})

test('record accepts a classified result object', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  const recorded = store.record('ep', classifyDelivery({ ok: false, httpStatus: 429 }), 0)
  assert.deepEqual(recorded, { attempts: 1, backoffMs: 1000, retryAt: 1000 })
  assert.equal(store.state('ep', 0).lastOutcome, 'THROTTLE')
  assert.equal(store.record('ep', classifyDelivery({ ok: true, httpStatus: 200 }), 0).attempts, 0)
})

test('the default store uses 30s, and a ceiling below the base is clamped', () => {
  const defaults = createEndpointBackoff()
  assert.deepEqual(defaults.record('ep', 'FAIL', 0), { attempts: 1, backoffMs: 30_000, retryAt: 30_000 })

  const clamped = createEndpointBackoff({ baseMs: 10, maxMs: 5 })
  assert.deepEqual(clamped.record('ep', 'FAIL', 0), { attempts: 1, backoffMs: 10, retryAt: 10 })
})

test('reset forgets one endpoint and reports whether anything was there', () => {
  const store = createEndpointBackoff({ baseMs: 1000, maxMs: 4000 })
  store.record('ep', 'FAIL', 0)
  assert.equal(store.reset('ep'), true)
  assert.equal(store.reset('ep'), false)
  assert.deepEqual(store.state('ep'), { attempts: 0, retryAt: 0, retryInMs: 0, lastOutcome: '' })
  assert.equal(store.gate('ep', 0).gated, false)
})

test('off and empty targets share the off bucket; missing endpoints stay distinct', () => {
  assert.equal(deliveryEndpointKey(), 'off')
  assert.equal(deliveryEndpointKey({}), 'off')
  assert.equal(deliveryEndpointKey({ kind: 'off' }), 'off')
  assert.equal(deliveryEndpointKey({ kind: '' }), 'off')
  assert.equal(deliveryEndpointKey({ kind: 'dsh-pet' }), 'dsh-pet@unknown')
  assert.equal(deliveryEndpointKey({ kind: 'webhook' }), 'webhook@unknown')
  assert.equal(deliveryEndpointKey({ kind: 'lamp', endpoint: 'http://127.0.0.1:1/x' }), 'lamp@http://127.0.0.1:1/x')
})

test('webhook keys lose userinfo, query and fragment', () => {
  const key = deliveryEndpointKey({
    kind: 'webhook',
    endpoint: 'https://user:pass@hooks.example.com:8443/say?token=SECRET#frag',
  })
  assert.equal(key, 'webhook@https://hooks.example.com:8443/say')
  assert.ok(!key.includes('SECRET'))
  assert.ok(!key.includes('user'))
  assert.ok(!key.includes('pass'))
})

test('a pasted endpoint without a scheme is cut at the token marker', () => {
  assert.equal(
    deliveryEndpointKey({ kind: 'webhook', endpoint: 'hooks.example.com/say?token=SECRET' }),
    'webhook@hooks.example.com/say',
  )
})

test('the standalone key is the loopback port with its default', () => {
  assert.equal(deliveryEndpointKey({ kind: 'standalone' }), 'standalone@127.0.0.1:17890')
  assert.equal(deliveryEndpointKey({ kind: 'standalone', port: 19999 }), 'standalone@127.0.0.1:19999')
  assert.equal(deliveryEndpointKey({ kind: 'standalone', port: 'nope' }), 'standalone@127.0.0.1:17890')
})

test('the dsh-pet key keeps the sanitized base endpoint', () => {
  assert.equal(
    deliveryEndpointKey({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:62143/' }),
    'dsh-pet@http://127.0.0.1:62143',
  )
  assert.equal(
    deliveryEndpointKey({ kind: 'dsh-pet', endpoint: 'http://user:pass@127.0.0.1:62143' }),
    'dsh-pet@http://127.0.0.1:62143',
  )
})

test('the in-process fish-withu pet gets one stable local bucket', () => {
  // No URL and no port: the pet is a service in this process, so an empty or
  // leftover endpoint must not split its backoff bucket into 'unknown'.
  assert.equal(deliveryEndpointKey({ kind: 'fish-withu' }), 'fish-withu@local')
  assert.equal(deliveryEndpointKey({ kind: 'fish-withu', endpoint: 'http://127.0.0.1:1' }), 'fish-withu@local')
  assert.equal(deliveryEndpointKey({ kind: 'Fish-WithU' }), 'fish-withu@local')
})
