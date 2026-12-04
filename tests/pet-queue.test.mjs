/**
 * Bubble queue: the second reply must not erase the first mid-sentence.
 *
 * The scenario is from a real session: two wake replies landed 12 seconds apart,
 * the second replaced the first in the bubble, and the player only ever saw the
 * half of the sentence that came last.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createPetQueue } from '../lib/pet-queue.js'

test('an idle bubble shows the line immediately', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  const first = queue.push('第一句', 1000)
  assert.equal(first.send, '第一句')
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
  assert.equal(shown.send, '第二句')
  assert.equal(shown.nextAt, 0)
})

test('a third line replaces the waiting one', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push('第一句', 1000)
  queue.push('第二句', 2000)
  queue.push('第三句', 3000)
  assert.equal(queue.flush(9000).send, '第三句')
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
