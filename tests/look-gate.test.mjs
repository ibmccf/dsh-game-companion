/**
 * P0-4 skeleton: the "did the model look?" decision, as named states.
 * The four states mirror what the wake builder does inline today; the point of
 * the extraction is that `exhausted` stops being silent.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { LOOK_ACTIVE_WINDOW_MS, LOOK_MAX_MISSES, lookGate } from '../lib/look-gate.js'

test('before anything was announced there is nothing to gate', () => {
  const gate = lookGate({ now: 1000 })
  assert.equal(gate.state, 'no-data')
  assert.equal(gate.release, true)
  assert.equal(gate.nudge, false)
})

test('a tool call after the notice releases the next batch', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 1000, lastAgentCallAt: 2000 })
  assert.equal(gate.state, 'release')
  assert.equal(gate.release, true)
  assert.equal(gate.lookedSince, true)
})

test('a wake that carried a frame counts as having looked', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 1000, lastImageWakeAt: 2000 })
  assert.equal(gate.state, 'release')
})

test('a frame from before the notice does not count', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 4000, lastImageWakeAt: 2000 })
  assert.equal(gate.state, 'hold')
})

test('a call inside the active window counts even if it came before the notice', () => {
  const now = 250000
  const gate = lookGate({ now, dataNoticeAt: 200000, lastAgentCallAt: now - 60000 })
  assert.equal(gate.state, 'release', 'the model is still working on the previous request')
})

test('the active window is exclusive at its edge', () => {
  const now = 250000
  const gate = lookGate({ now, dataNoticeAt: 200000, lastAgentCallAt: now - LOOK_ACTIVE_WINDOW_MS })
  assert.equal(gate.state, 'hold')
})

test('nothing looked means a hold, a counted miss and a nudge owed', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 1000, misses: 2 })
  assert.equal(gate.state, 'hold')
  assert.equal(gate.release, false)
  assert.equal(gate.nudge, true)
  assert.equal(gate.misses, 3)
  assert.equal(gate.exhausted, false)
})

test('the miss budget ends in an exhausted state the caller has to report', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 1000, misses: LOOK_MAX_MISSES - 1 })
  assert.equal(gate.state, 'exhausted')
  assert.equal(gate.exhausted, true)
  assert.equal(gate.nudge, false, 'an exhausted gate stops nudging, which is the silent failure to fix')
  assert.equal(gate.release, false)
})

test('the budget is configurable and a broken value still leaves room for one miss', () => {
  assert.equal(lookGate({ now: 5000, dataNoticeAt: 1000, misses: 2, maxMisses: 3 }).state, 'exhausted')
  assert.equal(lookGate({ now: 5000, dataNoticeAt: 1000, misses: 0, maxMisses: 0 }).state, 'hold')
})

test('looking again resets the miss counter', () => {
  const gate = lookGate({ now: 5000, dataNoticeAt: 1000, lastAgentCallAt: 4000, misses: 4 })
  assert.equal(gate.misses, 0)
  assert.equal(gate.state, 'release')
})

test('the decision does not mutate its input', () => {
  const input = Object.freeze({ now: 5000, dataNoticeAt: 1000, misses: 1 })
  assert.doesNotThrow(() => lookGate(input))
})
