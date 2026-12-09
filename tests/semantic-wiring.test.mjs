/** The semantic batch stays wired into the Host and the settings page. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const host = read('index.js')
const page = read('client/client.js')

test('twelve semantic settings exist on the Host schema', () => {
  for (const key of [
    'semanticEnabled', 'semanticShadow', 'semanticDedup', 'semanticDedupThreshold',
    'semanticDedupWindowSec', 'semanticRecall', 'semanticRecallThreshold',
    'semanticRecallTopN', 'semanticRecallBudget', 'semanticModelPath',
    'semanticTimeoutMs', 'semanticServicePort',
  ]) {
    assert.match(host, new RegExp(key + ': z\\.'), key + ' missing from the schema')
  }
})

test('the sidecar is pre-warmed with the watch, degraded on a missing model, retried after a slow start, and stopped with the plugin', () => {
  assert.match(host, /async function ensureSemanticService\(\)/)
  assert.match(host, /semanticService\.disabledReason = 'no-model'/)
  // Pre-warm sits next to warmVisionModel(): the first dedup call must not be
  // the one that discovers a cold interpreter.
  assert.match(host, /if \(semanticEnabled\(\) && semanticService\.disabledReason === ''\) void ensureSemanticService\(\)/)
  // A start that misses its deadline is retried with backoff, never cached as
  // unavailable for the rest of the session.
  assert.match(host, /semanticService\.retryAt = Date\.now\(\) \+ backoff/)
  assert.doesNotMatch(host, /semanticService\.disabledReason = 'unavailable'/)
  assert.match(host, /stopSemanticService\(\)\n\s+\}\)/)
})

test('de-duplication runs before the line is remembered', () => {
  const gate = host.indexOf("action: 'dedup'")
  const remember = host.indexOf('watcher.recentBanter.push(value)')
  assert.ok(gate > 0 && remember > gate, 'the gate must sit before recentBanter.push')
  assert.match(host, /plan !== null && plan\.duplicate === true/)
  assert.match(host, /if \(!semanticShadow\(\)\) \{\n\s+noteSuppress\('pet-bubble', 'semantic-repeat'\)/)
})

test('recall is prepended to the wake, not appended', () => {
  assert.match(host, /const recallEcho = await semanticRecallEcho\(uiText, speechLines\)/)
  assert.match(host, /const text = memo \+ recallEcho \+ prefix \+ speechBlock/)
})

test('the settings page saves every semantic field and clamps the numbers', () => {
  assert.match(page, /FIELDS\.push\('semanticEnabled'/)
  assert.match(page, /if \(key === 'semanticDedupThreshold'\) value = clamp\(Number\(value\), 0\.6, 0\.99, 0\.92\)/)
  assert.match(page, /if \(!Number\.isFinite\(next\.semanticServicePort\)\) next\.semanticServicePort = 8769/)
  assert.match(page, /语义记忆（实验）/)
})

test('recall searches memory lines, not only the last subtitles', () => {
  assert.match(host, /import \{ collectRecallCorpus, cosineUnit, planDedup, selectRecall \}/)
  assert.match(host, /const digest = await memoryDigest\(\)/)
  assert.match(host, /memoryLines,/)
})
