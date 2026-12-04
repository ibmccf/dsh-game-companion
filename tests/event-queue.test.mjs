import assert from 'node:assert/strict'
import test from 'node:test'

import { createEventQueue } from '../lib/event-queue.js'

/** A controllable clock so window maths is deterministic. */
function clock(start = 1_000_000) {
  let value = start
  return {
    now: () => value,
    advance: (ms) => { value += ms },
  }
}

test('ids are monotonic and events carry a relative t', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now })
  const first = queue.add('motion', { ratio: 0.3 })
  time.advance(1500)
  const second = queue.add('ocr', { text: '你好' })

  assert.equal(first.id, 1)
  assert.equal(second.id, 2)
  assert.equal(first.t, 0)
  assert.equal(second.t, 1.5)
  assert.equal(second.text, '你好')
  assert.equal(second.kind, 'ocr')
})

test('reading without a cursor returns the newest events, not the oldest', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now, capacity: 10 })
  for (let index = 0; index < 30; index += 1) {
    time.advance(100)
    queue.add('motion', { index })
  }
  const got = queue.read({ limit: 3 })
  assert.deepEqual(got.events.map((event) => event.index), [27, 28, 29])
  assert.equal(got.nextId, 30)
  assert.equal(got.quiet, false)
})

test('a cursor behind the oldest kept event reports staleSince instead of silence', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now, capacity: 3 })
  for (let index = 0; index < 6; index += 1) {
    time.advance(10)
    queue.add('ocr', { index })
  }
  const got = queue.read({ sinceId: 1 })
  assert.equal(got.staleSince, true)
  assert.deepEqual(got.events.map((event) => event.index), [3, 4, 5])
  assert.equal(got.dropped, 3)
})

test('an up-to-date cursor is quiet, not stale', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now })
  queue.add('speech', { text: 'a' })
  const got = queue.read({ sinceId: 1 })
  assert.equal(got.events.length, 0)
  assert.equal(got.quiet, true)
  assert.equal(got.staleSince, false)
})

test('lastSec only returns the recent window and ignores the cursor', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now })
  queue.add('ocr', { text: 'old' })
  time.advance(20_000)
  queue.add('ocr', { text: 'new' })

  const got = queue.read({ lastSec: 10, sinceId: 0 })
  assert.deepEqual(got.events.map((event) => event.text), ['new'])
  assert.equal(got.seconds, 10)
})

test('wait resolves as soon as a new event lands', async () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now })
  queue.add('motion', {})
  const pending = queue.wait({ sinceId: 1, waitMs: 5000, pollMs: 10 })
  setTimeout(() => { time.advance(200); queue.add('ocr', { text: 'later' }) }, 20)
  const got = await pending
  assert.equal(got.timedOut, false)
  assert.deepEqual(got.events.map((event) => event.text), ['later'])
})

test('wait times out without inventing events', async () => {
  // Real clock here on purpose: a frozen injected clock would make the deadline
  // unreachable, which is a test bug rather than a queue bug.
  const queue = createEventQueue({ now: Date.now })
  const got = await queue.wait({ sinceId: 0, waitMs: 60, pollMs: 10 })
  assert.equal(got.timedOut, true)
  assert.equal(got.events.length, 0)
})

test('capacity drops the oldest but never rewinds ids', () => {
  const time = clock()
  const queue = createEventQueue({ now: time.now, capacity: 5 })
  for (let index = 0; index < 8; index += 1) queue.add('motion', { index })
  const size = queue.size()
  assert.equal(size.count, 5)
  assert.equal(size.highWater, 8)
  assert.equal(size.dropped, 3)
  assert.equal(queue.read({ limit: 1 }).events[0].id, 8)
})
