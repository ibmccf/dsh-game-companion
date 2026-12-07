import test from 'node:test'
import assert from 'node:assert/strict'

import { createPetQueue } from '../lib/pet-queue.js'

test('an entry can shorten its own hold', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  assert.equal(queue.push({ text: '第一段', holdMs: 2600 }, 1000).status, 'sent')
  assert.equal(queue.state(2000).showing, true)
  assert.equal(queue.state(3700).showing, false)
})

test('a normal entry keeps the queue dwell', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push({ text: '普通' }, 1000)
  assert.equal(queue.state(8000).showing, true)
})

test('a nonsense hold falls back to the queue dwell', () => {
  const queue = createPetQueue({ dwellMs: 8000 })
  queue.push({ text: '普通', holdMs: -5 }, 1000)
  assert.equal(queue.state(5000).showing, true)
})
