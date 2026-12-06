/**
 * Bubble queue: the second reply must not erase the first mid-sentence.
 *
 * The scenario is from a real session: two wake replies landed 12 seconds apart,
 * the second replaced the first in the bubble, and the player only ever saw the
 * half of the sentence that came last.
 *
 * 2026-12-05 review addition: entries carry provenance and an expiry, so a line
 * that belonged to the previous room is dropped rather than shown late.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createPetQueue } from '../lib/pet-queue.js'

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

test('a third line replaces the waiting one', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push('第二句', 2000)
  queue.push('第三句', 3000)
  assert.equal(queue.flush(9000).send.text, '第三句')
})

test('empty lines are ignored', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  assert.equal(queue.push('', 1000).send, null)
  assert.equal(queue.push('   ', 1000).send, null)
  assert.equal(queue.state(1000).showing, false)
})

test('clear drops the waiting line', () => {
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

test('a lower-priority line cannot displace a waiting higher-priority one', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push({ text: '第一句', priority: 0 }, 1000)
  queue.push({ text: '关键提示', priority: 3 }, 2000)
  const ignored = queue.push({ text: '普通吐槽', priority: 0 }, 3000)
  assert.equal(ignored.status, 'lower-priority')
  assert.equal(queue.flush(9000).send.text, '关键提示')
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
