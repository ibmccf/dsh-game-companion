/**
 * The bench itself has to be trustworthy, or the gate is decoration.
 *
 * This runs every scenario through the same functions `bench/run.mjs` uses and
 * asserts the four rates still clear the committed baseline. It also checks that
 * a *deliberately worse* rule is caught, so the gate is not passing by accident.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { DEFAULTS, gate, scoreScenario, summarise } from '../bench/run.mjs'
import { buildScenarios } from '../bench/scenarios.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const baseline = JSON.parse(await readFile(join(HERE, '..', 'bench', 'baseline.json'), 'utf8'))

const results = buildScenarios().map(scoreScenario)
const summary = summarise(results)

test('the sessions actually exercise every classification', () => {
  for (const kind of ['cut', 'overlay', 'partial', 'flash', 'none']) {
    assert.ok(summary.kinds[kind] > 0, `no ${kind} sample in the corpus`)
  }
})

test('no missed wake and no false wake on the authored sessions', () => {
  assert.equal(summary.wakeMiss, 0)
  assert.equal(summary.wakeFalse, 0)
  assert.equal(summary.missRate, 0)
  assert.equal(summary.falseRate, 0)
  assert.ok(summary.wakeExpected >= 5, 'the corpus should contain real wake moments')
})

test('the ones that should have woken did', () => {
  // fast-cut-then-long-take: 3 cuts + one door opening; horror: 2 cuts.
  const fast = results.find((item) => item.name === 'fast-cut-then-long-take')
  assert.equal(fast.wake.expected, 4)
  assert.equal(fast.wake.hit, 4)
  const horror = results.find((item) => item.name === 'horror-transition')
  assert.equal(horror.wake.kinds.flash, 1, 'the white flash must be classified, not counted as a cut')
})

test('self-echo is filtered out of both channels', () => {
  assert.equal(summary.echoKept, 0)
  assert.ok(summary.echo >= 2)
})

test('OCR pollution stays at the recorded level and is reported, not hidden', () => {
  assert.ok(summary.ocrChromeKept > 0, 'the known panel-text leak should still be visible')
  assert.ok(summary.ocrPollutionRate <= baseline.ocrPollutionRate + 1e-9)
  // Known tradeoffs are counted apart from the gate.
  assert.equal(summary.knownDropped, summary.knownStory)
})

test('the run clears the committed baseline', () => {
  assert.deepEqual(gate(summary, baseline), [])
})

test('a stricter threshold would fail the gate, so it is not vacuous', () => {
  // Dropping every sample to "no wake" must show up as missed wakes.
  const broken = summarise(buildScenarios().map((scenario) => ({
    ...scoreScenario(scenario),
    wake: { ...scoreScenario(scenario).wake, miss: 99, false: 0, hit: 0 },
  })))
  assert.notEqual(gate(broken, baseline).length, 0)
})

test('the bench mirrors the shipped threshold', () => {
  assert.equal(DEFAULTS.changeThreshold, 0.03)
  assert.equal(DEFAULTS.bandTop, 0.55)
  assert.equal(DEFAULTS.bandBottom, 0.9)
})
