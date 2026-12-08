/**
 * P0-2 skeleton: why screen mode's probe period is not its interval.
 * The numbers come from the capture agent's own note (0.6–1.5 s to spawn
 * powershell.exe), which is the only measurement the repository has.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_INTERVAL_MS,
  SCREEN_PROBE_SPAWN_MS,
  agentProbePeriodMs,
  cadenceComparison,
  screenProbePeriodMs,
} from '../lib/probe-cadence.js'

test('the screen period is the wait plus the spawn, not the interval alone', () => {
  const period = screenProbePeriodMs({ intervalMs: 1500, spawnMs: 1000 })
  assert.equal(period.periodMs, 2500)
  assert.equal(period.hz, 0.4)
})

test('the defaults describe the shipped 1.5 s interval and the typical spawn cost', () => {
  const period = screenProbePeriodMs({})
  assert.equal(period.periodMs, DEFAULT_INTERVAL_MS + SCREEN_PROBE_SPAWN_MS.typical)
})

test('the slow end of the measured spawn range is inside the result, not a separate case', () => {
  const fast = screenProbePeriodMs({ intervalMs: 1500, spawnMs: SCREEN_PROBE_SPAWN_MS.min })
  const slow = screenProbePeriodMs({ intervalMs: 1500, spawnMs: SCREEN_PROBE_SPAWN_MS.max })
  assert.equal(fast.periodMs, 2100)
  assert.equal(slow.periodMs, 3000)
  assert.ok(fast.hz > slow.hz)
})

test('a probe cost is counted on top of the spawn', () => {
  assert.equal(screenProbePeriodMs({ intervalMs: 500, spawnMs: 600, probeMs: 400 }).periodMs, 1500)
})

test('the agent path is the frame rate, with no spawn term', () => {
  const agent = agentProbePeriodMs({ fps: 8 })
  assert.equal(agent.periodMs, 125)
  assert.equal(agent.hz, 8)
})

test('the comparison reports the agent as the faster path and by how much', () => {
  const compared = cadenceComparison({ intervalMs: 1500, spawnMs: 1000, agentFps: 8 })
  assert.equal(compared.faster, 'agent')
  assert.equal(compared.speedup, 20)
})

test('a very slow agent rate can make the screen path the faster one', () => {
  const compared = cadenceComparison({ intervalMs: 1500, spawnMs: 1000, agentFps: 0.3 })
  assert.equal(compared.faster, 'screen')
})

test('unusable numbers fall back instead of producing a zero period', () => {
  assert.equal(screenProbePeriodMs({ intervalMs: Number.NaN, spawnMs: -5 }).periodMs, DEFAULT_INTERVAL_MS + SCREEN_PROBE_SPAWN_MS.typical)
  assert.equal(agentProbePeriodMs({ fps: 0 }).hz, 8)
  assert.ok(cadenceComparison({ agentFps: 0 }).agent.periodMs > 0)
})
