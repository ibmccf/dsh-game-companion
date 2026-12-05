/**
 * Mode resolution and the read-only overrides puzzle mode applies.
 *
 * The promise is narrow and testable: default watch, unknown values fall back to
 * watch, and entering puzzle mode never rewrites the player's stored settings.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MODE_PUZZLE,
  MODE_WATCH,
  allowsProactive,
  forcedOption,
  resolveMode,
} from '../lib/mode.js'

test('missing or unknown values stay in watch mode', () => {
  assert.equal(resolveMode(undefined), MODE_WATCH)
  assert.equal(resolveMode(''), MODE_WATCH)
  assert.equal(resolveMode('watch'), MODE_WATCH)
  assert.equal(resolveMode('co-op'), MODE_WATCH)
  assert.equal(resolveMode('puzzle-ish'), MODE_WATCH)
})

test('puzzle mode accepts the spellings a config may contain', () => {
  for (const value of ['horror-puzzle', 'HORROR-PUZZLE', ' horror_puzzle ', 'horrorpuzzle', 'puzzle']) {
    assert.equal(resolveMode(value), MODE_PUZZLE, value)
  }
})

test('watch mode passes every setting through untouched', () => {
  assert.equal(forcedOption(MODE_WATCH, 'autoNotify', true), true)
  assert.equal(forcedOption(MODE_WATCH, 'banterMode', 'lines'), 'lines')
  assert.equal(forcedOption(MODE_WATCH, 'petOnlyMarked', false), false)
})

test('puzzle mode forces the three overrides and nothing else', () => {
  assert.equal(forcedOption(MODE_PUZZLE, 'autoNotify', true), false)
  assert.equal(forcedOption(MODE_PUZZLE, 'banterMode', 'lines'), 'off')
  assert.equal(forcedOption(MODE_PUZZLE, 'petOnlyMarked', false), true)
  // Everything else must keep the player's value.
  assert.equal(forcedOption(MODE_PUZZLE, 'petBackend', 'dsh-pet'), 'dsh-pet')
  assert.equal(forcedOption(MODE_PUZZLE, 'notifyMinGapMs', 20000), 20000)
  assert.equal(forcedOption(MODE_PUZZLE, 'wakeWithImage', false), false)
})

test('proactive speech is allowed in watch mode only', () => {
  assert.equal(allowsProactive(MODE_WATCH), true)
  assert.equal(allowsProactive(MODE_PUZZLE), false)
})
