/**
 * A2: the small-VLM counters behind the status line.
 * On 2026-12-08 the channel made 129 calls and produced zero captions, and the
 * status line could not tell that apart from "never called".
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { VISION_STATS_EMPTY, bumpVisionStats } from '../lib/vision-client.js'

test('an untouched counter is all zeroes and names no error', () => {
  assert.deepEqual(VISION_STATS_EMPTY, { calls: 0, ok: 0, timeout: 0, skipped: 0, lastError: '', lastAt: 0 })
})

test('a caption counts as one call and one success', () => {
  const next = bumpVisionStats(VISION_STATS_EMPTY, { status: 'ok', at: 1000 })
  assert.equal(next.calls, 1)
  assert.equal(next.ok, 1)
  assert.equal(next.timeout, 0)
  assert.equal(next.lastAt, 1000)
})

test('a timeout counts as a call and remembers the reason', () => {
  const next = bumpVisionStats(VISION_STATS_EMPTY, { status: 'timeout', reason: 'timeout', at: 2000 })
  assert.equal(next.calls, 1)
  assert.equal(next.timeout, 1)
  assert.equal(next.ok, 0)
  assert.equal(next.lastError, 'timeout')
})

test('any other failure is an error with its reason kept, not a timeout', () => {
  const next = bumpVisionStats(VISION_STATS_EMPTY, { status: 'error', reason: 'connection refused' })
  assert.equal(next.calls, 1)
  assert.equal(next.timeout, 0)
  assert.equal(next.lastError, 'connection refused')
})

test('a refusal before the request is a skip, not a call', () => {
  const next = bumpVisionStats(VISION_STATS_EMPTY, { status: 'skipped', reason: 'budget' })
  assert.equal(next.calls, 0, 'a budget skip never reached the model')
  assert.equal(next.skipped, 1)
})

test('success after failures keeps the failure visible instead of erasing it', () => {
  let stats = bumpVisionStats(VISION_STATS_EMPTY, { status: 'timeout' })
  stats = bumpVisionStats(stats, { status: 'ok', at: 5000 })
  assert.equal(stats.calls, 2)
  assert.equal(stats.ok, 1)
  assert.equal(stats.timeout, 1)
  assert.equal(stats.lastError, 'timeout', 'the last error stays until a later failure replaces it')
})

test('129 calls and no captions reads as 129 / 0 instead of "no caption"', () => {
  let stats = VISION_STATS_EMPTY
  for (let index = 0; index < 129; index += 1) stats = bumpVisionStats(stats, { status: 'timeout', reason: 'timeout' })
  assert.equal(stats.calls, 129)
  assert.equal(stats.ok, 0)
  assert.equal(stats.timeout, 129)
})

test('a missing or broken counter object still folds instead of throwing', () => {
  assert.equal(bumpVisionStats(null, { status: 'ok' }).calls, 1)
  assert.equal(bumpVisionStats({ calls: 'x' }, { status: 'skipped' }).skipped, 1)
  assert.equal(bumpVisionStats(VISION_STATS_EMPTY, null).calls, 0, 'no outcome means no attempt')
})
