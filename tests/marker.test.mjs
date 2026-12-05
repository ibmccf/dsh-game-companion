/**
 * Dual markers: 🐟 for the watch sentence, 🧩 for the puzzle sentence.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { PET_MARKER, PUZZLE_MARKER, splitMarker } from '../lib/pet-tag.js'

test('the two markers are distinct', () => {
  assert.equal(PET_MARKER, '🐟')
  assert.equal(PUZZLE_MARKER, '🧩')
  assert.notEqual(PET_MARKER, PUZZLE_MARKER)
})

test('a fish line is split into marker + body', () => {
  assert.deepEqual(splitMarker('🐟 有鱼就对了，说不定是来接我的'), {
    marker: 'fish',
    body: '有鱼就对了，说不定是来接我的',
  })
})

test('a puzzle line is split too', () => {
  assert.deepEqual(splitMarker('🧩 书房那串数字和门牌是一套的'), {
    marker: 'puzzle',
    body: '书房那串数字和门牌是一套的',
  })
})

test('an unmarked line is returned untouched, exactly as before the overlay', () => {
  assert.deepEqual(splitMarker('无'), { marker: null, body: '无' })
  assert.deepEqual(splitMarker('  好  '), { marker: null, body: '好' })
  assert.deepEqual(splitMarker(''), { marker: null, body: '' })
  assert.deepEqual(splitMarker(undefined), { marker: null, body: '' })
})

test('a marker in the middle is not a marker', () => {
  assert.deepEqual(splitMarker('这鱼🐟真大'), { marker: null, body: '这鱼🐟真大' })
})

test('spacing after the marker is optional', () => {
  assert.deepEqual(splitMarker('🐟有鱼'), { marker: 'fish', body: '有鱼' })
  assert.deepEqual(splitMarker('🧩书房'), { marker: 'puzzle', body: '书房' })
})
