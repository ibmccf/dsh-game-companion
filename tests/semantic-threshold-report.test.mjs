/**
 * The threshold report is how the de-duplication threshold gets chosen, so its
 * arithmetic is pinned: what counts as a candidate, what each threshold would
 * drop, and how wide the risky band above it is.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { collectScores, summarizeThresholds } from '../tools/semantic-threshold-report.mjs'

const line = (score, extra = {}) => JSON.stringify({ kind: 'semantic', action: 'dedup', score, shadow: true, ...extra })

test('only semantic dedup entries become candidates', () => {
  const { scores, shadow, live } = collectScores([
    line(0.93),
    line(0.88, { shadow: false }),
    JSON.stringify({ kind: 'semantic', action: 'recall', top: 0.9 }),
    JSON.stringify({ kind: 'reply', text: 'x' }),
    'not json',
    '',
  ])
  assert.deepEqual(scores, [0.93, 0.88])
  assert.equal(shadow, 1)
  assert.equal(live, 1)
})

test('a threshold counts hits at and above it, and reports the near-miss band', () => {
  const scores = [0.8, 0.87, 0.9, 0.919, 0.92, 0.96]
  const rows = summarizeThresholds(scores, [0.86, 0.92], 0.03)
  assert.deepEqual(rows.map((row) => row.threshold), [0.86, 0.92])
  assert.equal(rows[0].dropped, 5)   // 0.87, 0.9, 0.919, 0.92, 0.96
  assert.equal(rows[0].near, 1)      // only 0.87 sits in [0.86, 0.89)
  assert.equal(rows[1].dropped, 2)   // 0.92, 0.96
  assert.equal(rows[1].near, 1)      // 0.92
  assert.equal(Number(rows[1].share.toFixed(3)), 0.333)
})

test('an empty log is a zero share, not a division by zero', () => {
  const rows = summarizeThresholds([], [0.9])
  assert.equal(rows[0].dropped, 0)
  assert.equal(rows[0].share, 0)
})

test('a threshold equal to a score counts as a hit', () => {
  const rows = summarizeThresholds([0.92], [0.92])
  assert.equal(rows[0].dropped, 1)
})
