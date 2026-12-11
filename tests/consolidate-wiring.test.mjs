/** Structural wiring for M2: automatic consolidation (timer, hooks, one call lane). */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const runner = readFileSync(join(here, '..', 'lib', 'consolidate-runner.js'), 'utf8')
const silent = readFileSync(join(here, '..', 'lib', 'silent-review.js'), 'utf8')
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

test('the switch exists, defaults to off and is reachable from the tool and the page', () => {
  assert.match(source, /memoryConsolidate: z\.boolean\(\)\.default\(false\)/)
  assert.match(source, /if \(typeof args\.memoryConsolidate === 'boolean'\) patch\.memoryConsolidate = args\.memoryConsolidate/)
  assert.match(source, /readOption\(config, 'memoryConsolidate', false\) === true/)
  assert.match(source, /memoryConsolidate: memoryConsolidate\(\)/)
  assert.match(client, /FIELD\w*\.push\('memoryConsolidate'\)|FIELDS\.push\('memoryConsolidate'\)/)
  assert.match(client, /checked: draft\.values\.memoryConsolidate === true/)
})

test('one timer, one attempt and the policy module decide the five triggers', () => {
  assert.match(source, /evaluateConsolidation\(\{/)
  assert.match(source, /endingFresh: consolidateState\.lastEndingAt > 0/)
  assert.match(source, /keyUncovered/)
  assert.match(source, /watchedMs: consolidateState\.watchStartedAt/)
  assert.match(source, /sessionAttempts: consolidateState\.attempts/)
  assert.match(source, /if \(!consolidateActive\(\) \|\| consolidateState\.disabled\) return/)
  assert.match(source, /consolidateState\.inFlight = true/)
  assert.match(source, /scheduleConsolidate\(Math\.min\(decision\.waitMs, 60_000\)\)/)
})

test('the call reuses the silent-review adapter and never overlaps a front turn', () => {
  assert.match(runner, /CONSOLIDATE_SYSTEM_PROMPT/)
  assert.match(runner, /call\(\{ messages, maxOutputTokens: limits\.maxOutputTokens, signal: controller\.signal \}\)/)
  assert.match(runner, /limits\.timeoutMs/)
  assert.match(source, /call: \(request\) => runSilentReviewCall\(\{ \.\.\.request, llm, selection \}\)/)
  assert.match(source, /if \(consolidateFrontBusy\(\)\) \{/)
  assert.match(source, /if \(silentReviewBusy\(\)\) \{/)
  assert.match(source, /consolidateState\.inFlight,/)
  assert.match(silent, /isRunning: \(\) => active !== null \|\| flight !== null/)
})

test('failures back off, three in a row stop automation and the old file is kept', () => {
  assert.match(source, /\[120_000, 300_000, 600_000\]/)
  assert.match(source, /if \(consolidateState\.failures >= 3\) \{/)
  assert.match(source, /consolidateState\.disabled = true/)
  // The write happens only after a validated answer; failures never touch disk.
  assert.match(runner, /if \(!checked\.ok\) return \{ ok: false, reason: checked\.reason \}/)
  assert.match(runner, /if \(!summary \|\| summary === state\.summary\) return \{ ok: false, reason: 'no-change' \}/)
})

test('the recap and the card are written to the space captured at the start', () => {
  assert.match(source, /await writeFile\(join\(dir, 'summary\.json'\), JSON\.stringify\(result\.summary, null, 2\), 'utf8'\)/)
  assert.match(source, /space,\n\s+title: String\(agentState\.title \|\| space\)/)
  assert.match(source, /const card = buildGameCard\(\{[\s\S]{0,200}scope: space/)
  assert.match(source, /key: card\.key/)
})

test('with the switch off no hook can arm a timer', () => {
  assert.match(source, /const consolidateActive = \(\) => memoryConsolidate\(\) && !shadowMode\(\) && memoryEnabled\(\) && captureValid\(\)/)
  assert.match(source, /function noteConsolidateMaterial\(\) \{\n\s+if \(!consolidateActive\(\) \|\| consolidateState\.disabled\) return/)
  assert.match(source, /function noteConsolidateEnding\(\) \{\n\s+if \(!consolidateActive\(\) \|\| consolidateState\.disabled\) return/)
  assert.match(source, /function scheduleConsolidate\(delayMs = 0\) \{\n\s+if \(!consolidateActive\(\) \|\| consolidateState\.disabled\) return/)
  assert.match(source, /if \(consolidateState\.attempts >= CONSOLIDATE_LIMITS\.maxPerSession\) return false/)
})

test('material, endings, exits and title changes all feed the scheduler', () => {
  assert.match(source, /if \(result\.ok && result\.created !== false\) noteConsolidateMaterial\(\)/)
  assert.match(source, /watcher\.lastEndingMarker = String\(ending\.marker\) \}\n\s+if \(endingFresh\) noteConsolidateEnding\(\)/)
  assert.match(source, /void flushConsolidation\(memorySpace\(\), 'exit'\)/)
  assert.match(source, /watcher\.running = true\n\s+watchStartAt = Date\.now\(\)\n\s+resetConsolidateSession\(\)/)
})
