/** The second 2026-12-07 batch stays wired into index.js. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('an ending wake remembers which card it used', () => {
  assert.match(source, /lastEndingMarker: watcher\.lastEndingMarker/)
  assert.match(source, /if \(endingFresh\) \{ watcher\.lastEndingWakeAt = now; watcher\.lastEndingMarker = String\(ending\.marker\) \}/)
})

test('a farewell can owe the wrap-up wake', () => {
  assert.match(source, /const farewell = farewellMarkerOf\(text\)/)
  assert.match(source, /reason: 'farewell:' \+ farewell\.label/)
})

test('proactive chatter gives way to dialogue', () => {
  assert.match(source, /function dialogueHoldNow\(now = Date\.now\(\)\)/)
  assert.match(source, /if \(dialogueHoldNow\(now\)\)/)
})

test('the standalone pet receives the tagged emotion', () => {
  assert.match(source, /emotion: entry\.emotion \|\| null/)
})
