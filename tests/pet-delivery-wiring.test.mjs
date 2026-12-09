/**
 * P2 wiring: five delivery verdicts and a per-endpoint backoff on the bubble path.
 *
 * `dsh-pet` answers HTTP 200 for both acceptance and rejection, so a failed
 * delivery used to look like a quiet model. The pure rules live in
 * lib/delivery-outcome.js (tests/delivery-outcome.test.mjs); this file pins that
 * `deliverPetLine` gates on the endpoint ladder, classifies what came back, and
 * writes both into the decision log before anything is counted as said.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')

/** The whole deliverPetLine function, so order inside it can be asserted. */
function deliverPetLineBody() {
  const start = source.indexOf('async function deliverPetLine(entry) {')
  assert.ok(start > 0, 'deliverPetLine exists')
  const next = source.indexOf('async function renewStandaloneLease', start)
  assert.ok(next > start, 'the function has an end anchor')
  return source.slice(start, next)
}

test('the outcome module is imported and owns one backoff table', () => {
  assert.match(source, /import \{ DELIVERY_OUTCOMES, classifyDelivery, createEndpointBackoff, deliveryEndpointKey \} from '\.\/lib\/delivery-outcome\.js'/)
  assert.match(source, /const endpointBackoff = createEndpointBackoff\(\)/)
})

test('the endpoint key is derived from the configured backend, not a global', () => {
  assert.match(source, /const petEndpointKey = \(\) => deliveryEndpointKey\(\{/)
  assert.match(source, /kind: petBackendKind\(\),\n    endpoint: petBase\(\),\n    port: standalonePort\(\),/)
})

test('a backing-off endpoint is skipped before the send, and the skip is logged', () => {
  const body = deliverPetLineBody()
  const gateAt = body.indexOf('const gate = endpointBackoff.gate(endpoint, now)')
  const sendAt = body.indexOf('let result = await backend.say(payload)')
  assert.ok(gateAt > 0, 'the gate exists')
  assert.ok(sendAt > gateAt, 'the gate runs before the backend is called')
  assert.match(body, /log\('backoff-skip'/)
  assert.match(body, /reason: 'backoff'/)
  assert.match(body, /waitMs: gate\.waitMs/)
})

test('the result is classified into one of five outcomes and fed to the ladder', () => {
  const body = deliverPetLineBody()
  assert.match(body, /const verdict = classifyDelivery\(result\)/)
  assert.match(body, /if \(verdict\.outcome !== DELIVERY_OUTCOMES\.OK\) \{/)
  assert.match(body, /const retry = endpointBackoff\.record\(endpoint, verdict\.outcome, Date\.now\(\)\)/)
  assert.match(body, /endpointBackoff\.record\(endpoint, DELIVERY_OUTCOMES\.OK, Date\.now\(\)\)/)
  assert.match(body, /deliveryStatusFor\(verdict\.outcome\)/)
})

test('the decision log names the class, the endpoint and the wait', () => {
  const body = deliverPetLineBody()
  assert.match(body, /outcome: verdict\.outcome,/)
  assert.match(body, /code: verdict\.code,/)
  assert.match(body, /endpoint,/)
  assert.match(body, /attempt: retry\.attempts, backoffMs: retry\.backoffMs, retryAt: retry\.retryAt/)
  assert.match(body, /httpStatus: verdict\.httpStatus/)
  assert.match(body, /outcome: DELIVERY_OUTCOMES\.OK,/)
})

test('every verdict is counted, and the counts reach game_watch status', () => {
  assert.match(source, /function notePetOutcome\(outcome\) \{/)
  assert.match(source, /watcher\.petOutcomes\[key\] = \(watcher\.petOutcomes\[key\] \|\| 0\) \+ 1/)
  assert.match(source, /delivery: petDeliverySummary\(\)/)
  assert.match(source, /for \(const outcome of Object\.values\(DELIVERY_OUTCOMES\)\) counts\[outcome\] = watcher\.petOutcomes\[outcome\] \|\| 0/)
  assert.match(source, /function resetPetDelivery\(\) \{/)
  assert.match(source, /endpointBackoff\.reset\(key\)/)
})

test('the five class names are the ones the module exports', () => {
  const moduleSource = read('lib/delivery-outcome.js')
  for (const outcome of ['OK', 'SKIP', 'SOFT-FAIL', 'THROTTLE', 'FAIL']) {
    assert.ok(moduleSource.includes(outcome), `lib/delivery-outcome.js names ${outcome}`)
  }
})
