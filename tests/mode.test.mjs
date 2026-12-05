/**
 * The mode switch: the puzzle layer is an overlay, not a second product.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { MODE_PUZZLE, MODE_WATCH, resolveMode } from '../lib/mode.js'

test('missing or unknown values stay in watch mode', () => {
  assert.equal(resolveMode(undefined), MODE_WATCH)
  assert.equal(resolveMode(''), MODE_WATCH)
  assert.equal(resolveMode('watch'), MODE_WATCH)
  assert.equal(resolveMode('co-op'), MODE_WATCH)
  assert.equal(resolveMode('puzzle-ish'), MODE_WATCH)
})

test('overlay spellings are accepted', () => {
  for (const value of ['horror-puzzle', 'HORROR-PUZZLE', ' horror_puzzle ', 'horrorpuzzle', 'puzzle']) {
    assert.equal(resolveMode(value), MODE_PUZZLE, value)
  }
})
