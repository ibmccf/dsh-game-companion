/**
 * Bubble queue: a second reply must not erase the first — not while it is
 * showing, and not while it is only waiting for its turn.
 *
 * The scenario is from a real session: two wake replies landed 12 seconds apart,
 * the second replaced the first in the bubble, and the player only ever saw the
 * half of the sentence that came last.
 *
 * 2026-12-05 review addition: entries carry provenance and an expiry, so a line
 * that belonged to the previous room is dropped rather than shown late.
 *
 * 2026-12-10 review: the single waiting slot became a bounded FIFO. The player
 * asked for output to queue up instead of interrupting, so a third line no longer
 * replaces the second one; order is kept, and a full queue drops its oldest
 * waiting entry rather than its newest.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { PET_QUEUE_MAX_PENDING, createPetQueue } from '../lib/pet-queue.js'

test('an idle bubble shows the line immediately', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  const first = queue.push('第一句', 1000)
  assert.equal(first.send.text, '第一句')
  assert.equal(first.nextAt, 0)
})

test('a second line waits instead of overwriting', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  const second = queue.push('第二句', 3000)
  assert.equal(second.send, null)
  assert.equal(second.nextAt, 9000)
  assert.equal(queue.state(3000).pendingText, '第二句')
})

test('the waiting line shows once the dwell is over', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push('第二句', 3000)
  assert.equal(queue.flush(8999).send, null)
  const shown = queue.flush(9000)
  assert.equal(shown.send.text, '第二句')
  assert.equal(shown.nextAt, 0)
})

test('a third line queues behind the waiting one instead of replacing it', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push('第二句', 2000)
  queue.push('第三句', 3000)
  // order is kept: the second line is still next, the third follows it
  assert.equal(queue.state(3000).pendingText, '第二句')
  assert.equal(queue.state(3000).pendingCount, 2)
  assert.equal(queue.flush(9000).send.text, '第二句')
  assert.equal(queue.flush(30_000).send.text, '第三句')
})

test('a full queue drops its oldest waiting entry, not the newest', () => {
  const queue = createPetQueue({ dwellMs: 3000, maxPending: 2 })
  queue.push('第一句', 1000)
  queue.push('第二句', 1500)
  queue.push('第三句', 1600)
  const overflow = queue.push('第四句', 1700)
  assert.equal(overflow.status, 'queued')
  assert.equal(overflow.dropped.text, '第二句')
  assert.equal(queue.state(1700).pendingText, '第三句')
  assert.equal(queue.flush(4000).send.text, '第三句')
  assert.equal(queue.flush(7000).send.text, '第四句')
})

test('the default queue keeps four waiting lines', () => {
  const queue = createPetQueue({ dwellMs: 3000 })
  queue.push('0', 1000)
  for (const text of ['1', '2', '3', '4']) queue.push(text, 1200)
  assert.equal(queue.state(1200).pendingCount, PET_QUEUE_MAX_PENDING)
})

test('empty lines are ignored', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  assert.equal(queue.push('', 1000).send, null)
  assert.equal(queue.push('   ', 1000).send, null)
  assert.equal(queue.state(1000).showing, false)
})

test('clear drops the waiting lines', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push('第二句', 2000)
  queue.clear()
  assert.equal(queue.flush(9000).send, null)
  assert.equal(queue.state(9000).pending, null)
})

test('state reports how long the bubble stays busy', () => {
  const queue = createPetQueue({ dwellMs: 5000 })
  queue.push('第一句', 1000)
  const busy = queue.state(2000)
  assert.equal(busy.showing, true)
  assert.equal(busy.busyForMs, 4000)
  assert.equal(queue.state(6000).showing, false)
})

test('an expired line is dropped instead of being shown late', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push({ text: '上一幕的话', expiresAt: 5000, sceneSeq: 1 }, 1000)
  queue.push({ text: '这一幕的话', expiresAt: 20_000, sceneSeq: 2 }, 2000)
  const shown = queue.flush(9000)
  assert.equal(shown.send.text, '这一幕的话')
})

test('a waiting entry keeps its provenance all the way to the show', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push({ text: '第一句', beatId: 'b-0001', sceneSeq: 3, sourceRevision: 7, animation: '被吓一跳' }, 1000)
  queue.push({ text: '第二句', beatId: 'b-0002', sceneSeq: 3, sourceRevision: 7 }, 2000)
  const shown = queue.flush(9000)
  assert.equal(shown.send.text, '第二句')
  assert.equal(shown.send.beatId, 'b-0002')
  assert.equal(shown.send.sourceRevision, 7)
})

test('every line reaches the bubble in arrival order', () => {
  const queue = createPetQueue({ dwellMs: 2000, maxPending: 4 })
  const shown = []
  const first = queue.push('一', 1000)
  if (first.send !== null) shown.push(first.send.text)
  queue.push('二', 1100)
  queue.push('三', 1200)
  let now = 1000
  for (let i = 0; i < 40 && shown.length < 3; i += 1) {
    const step = queue.flush(now)
    if (step.send !== null) shown.push(step.send.text)
    now += 400
  }
  assert.deepEqual(shown, ['一', '二', '三'])
})

test('a line that expired while waiting is reported, not sent', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push({ text: '过期的话', expiresAt: 8500 }, 2000)
  const flushed = queue.flush(9000)
  assert.equal(flushed.send, null)
  assert.equal(flushed.status, 'expired')
  assert.equal(flushed.dropped.text, '过期的话')
})
