/**
 * P1 wiring: liveness is cached once, the sampler reads it, and the offline hold
 * survives until the app is back.
 *
 * `lib/pet-health.js` is the state machine (tests/pet-health.test.mjs); this file
 * pins how index.js uses it. The important negative assertion is the first one:
 * `tick()` — the 750 ms sampler pass — must stay free of any pet call, because one
 * awaited probe there would cost frames exactly when the desktop pet is closed.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')

/** One top-level function body from the apply() scope, by start anchor. */
function bodyOf(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start > 0, `${startMarker} exists`)
  const end = source.indexOf(endMarker, start)
  assert.ok(end > start, `${startMarker} has an end anchor`)
  return source.slice(start, end)
}

test('the sampler pass never touches the pet, the probe or a delivery', () => {
  const tick = bodyOf('async function tick() {', 'function armSamplerLoop() {')
  for (const word of ['petHealth', 'offlineHold', 'standaloneBackend', 'deliverPetLine', 'createPetBackend', 'petHealthTimer']) {
    assert.equal(tick.includes(word), false, `tick() must not mention ${word}`)
  }
})

test('one health state is created from the light probe and one flip handler', () => {
  assert.match(source, /import \{ createOfflineHold, createPetHealth \} from '\.\/lib\/pet-health\.js'/)
  assert.match(source, /const petHealth = createPetHealth\(\{\n    probe: probePetApp,\n    onFlip: \(flip\) => handlePetHealthFlip\(flip\),\n  \}\)/)
  assert.match(source, /return typeof backend\.probe === 'function'/)
})

test('the probe runs on its own 2 s timer with unref, never from the sampler', () => {
  assert.match(source, /const PET_HEALTH_INTERVAL_MS = 2000/)
  const arm = bodyOf('function armPetHealth() {', 'function stopPetHealth() {')
  assert.match(arm, /setInterval\(\(\) => detach\(petHealth\.ensure\(\), 'pet-health'\), PET_HEALTH_INTERVAL_MS\)/)
  assert.match(arm, /petHealthTimer = handle/)
  assert.ok(arm.includes('unref'))
  const stop = bodyOf('function stopPetHealth() {', '/** Start a new watch session')
  assert.match(stop, /clearInterval\(handle\)/)
  assert.match(stop, /loopTimers\.delete\(handle\)/)
})

test('the lease arms the health timer on start and stops it on stop', () => {
  const start = bodyOf('function startStandaloneLease() {', 'function stopStandaloneLease() {')
  assert.match(start, /armPetHealth\(\)/)
  const stop = bodyOf('function stopStandaloneLease() {', 'async function cancelStandaloneStream')
  assert.match(stop, /stopPetHealth\(\)/)
})

test('a known-down app stops the 1 s lease write and feeds the cache', () => {
  const renew = bodyOf('async function renewStandaloneLease() {', 'function startStandaloneLease() {')
  assert.match(renew, /const health = petHealth\.peek\(\)/)
  assert.match(renew, /if \(!health\.stale && !health\.online\) return/)
  assert.match(renew, /petHealth\.noteResult\(result\)/)
  assert.match(renew, /standaloneBackendFor\(standaloneStream\.generation\)/)
})

test('a known-down app holds the newest line instead of sending it', () => {
  const delivery = bodyOf('async function deliverPetLine(entry) {', 'async function renewStandaloneLease() {')
  const holdAt = delivery.indexOf('offlineHold.hold(entry)')
  const gateAt = delivery.indexOf('const gate = endpointBackoff.gate(endpoint, now)')
  const sendAt = delivery.indexOf('let result = await backend.say(payload)')
  assert.ok(holdAt > 0, 'the hold branch exists')
  assert.ok(gateAt > holdAt && sendAt > gateAt, 'hold runs before the backoff gate and the send')
  assert.match(delivery, /log\('offline-hold'/)
  assert.match(delivery, /reason: 'pet-offline'/)
  assert.match(delivery, /if \(!health\.stale && !health\.online\) \{/)
})

test('every send and lease renewal is folded into the cache without a probe', () => {
  assert.match(source, /if \(standalone\) petHealth\.noteResult\(result\)/)
  assert.match(source, /petHealth\.noteResult\(status\)/)
})

test('recovery renews the lease, clears the ladder and resends exactly one line', () => {
  const flip = bodyOf('function handlePetHealthFlip(flip) {', '/** Resend the newest line')
  assert.match(flip, /kind: 'pet-health'/)
  assert.match(flip, /from: flip\.from,\n      to: flip\.to,/)
  assert.match(flip, /endpointBackoff\.reset\(petEndpointKey\(\)\)/)
  assert.match(flip, /flushOfflineHold\(\)/)
  const flush = bodyOf('/** Resend the newest line composed while offline', '/** Probe on a timer')
  assert.match(flush, /const entry = offlineHold\.take\(\)/)
  assert.match(flush, /status: 'offline-expired'/)
  assert.match(flush, /detach\(deliverPetLine\(entry\), 'pet-line'\)/)
})

test('the status surfaces read the cache and the schema admits it', () => {
  assert.match(source, /const PET_HEALTH_OUTPUT = \{/)
  assert.match(source, /health: PET_HEALTH_OUTPUT,/)
  assert.match(source, /function petHealthSummary\(\) \{/)
  assert.match(source, /health: petHealthSummary\(\)/)
  const watch = bodyOf('function watchState() {', 'async function startWatching(')
  assert.match(watch, /\.\.\.\(petBackendKind\(\) === 'standalone' \? \{ health: petHealthSummary\(\) \} : \{\}\)/)
})

test('settings are resolved once for lease, delivery, page and test bubble', () => {
  assert.match(source, /const standaloneSettingsCache = createStandaloneSettingsCache\(\{\n    getOptions: \(\) => \(\{ port: standalonePort\(\), token: standaloneToken\(\) \}\),\n  \}\)/)
  assert.match(source, /settingsCache: standaloneSettingsCache,/)
  const factory = bodyOf('function standaloneBackendFor(', '  /** Lines composed while the app was down')
  assert.match(factory, /standaloneBackendMemo\.key === key/)
  assert.match(factory, /createPetBackend\(\{/)
  // The saved token/port must win over a cached resolve.
  assert.match(source, /standaloneSettingsCache\.invalidate\(\)\n    const nextPetBackend = petBackendKind\(\)/)
  const statusRoute = bodyOf("path: '/dsh-game-companion/pet-standalone/status'", "path: '/dsh-game-companion/pet-standalone/test'")
  assert.match(statusRoute, /standaloneSettingsCache\.invalidate\(\)/)
  assert.match(statusRoute, /petHealth\.noteResult\(result\)/)
})

test('stopping the watch drops the cached verdict with the session', () => {
  const stop = bodyOf('async function stopWatching() {', 'ctx.tools.register({')
  assert.match(stop, /resetPetAvailability\(\)/)
  const reset = bodyOf('function resetPetAvailability() {', '  /** Read-only availability snapshot')
  assert.match(reset, /petHealth\.reset\(\)/)
  assert.match(reset, /offlineHold\.clear\(\)/)
  assert.match(reset, /standaloneBackendMemo = \{ key: '', backend: null \}/)
})
