/** Failure, title and ending cards start a new segment. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createSegmentTracker, segmentBoundary } from '../lib/segment.js'

test('failure, title, start and ending cards are named', () => {
  assert.equal(segmentBoundary('GAME OVER').kind, 'failure')
  assert.equal(segmentBoundary('游戏结束').kind, 'failure')
  assert.equal(segmentBoundary('返回标题').kind, 'title')
  assert.equal(segmentBoundary('开始游戏').kind, 'start')
  assert.equal(segmentBoundary('全游戏，结束').kind, 'ending')
  assert.equal(segmentBoundary('以安，把枪给我').kind, '')
})

test('one boundary event per screen, repeated OCR does not bump the segment', () => {
  const tracker = createSegmentTracker({ dedupeMs: 5000 })
  assert.equal(tracker.observe('GAME OVER', 10_000).changed, true)
  assert.equal(tracker.observe('GAME OVER', 10_500).changed, false)
  assert.equal(tracker.observe('返回标题', 12_000).changed, true)
  assert.equal(tracker.observe('开始游戏', 13_000).changed, true)
  assert.equal(tracker.seq(), 3)
  assert.equal(tracker.observe('GAME OVER', 20_000).changed, true)
})

test('reset starts a new recording', () => {
  const tracker = createSegmentTracker()
  tracker.observe('返回标题', 1000)
  tracker.reset()
  assert.equal(tracker.seq(), 0)
  assert.equal(tracker.current().kind, '')
})
