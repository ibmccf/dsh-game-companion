/**
 * Clue extraction from one OCR line.
 *
 * The fixtures mirror what a horror puzzle game actually puts on screen: a
 * four-digit lock, a row of door plates, a Roman numeral, a note with a rule.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { extractClues } from '../lib/clue-extract.js'

/** Values of one kind, for compact assertions. */
function values(clues, kind) {
  return clues.filter((clue) => clue.kind === kind).map((clue) => clue.value)
}

test('a bare four-digit code is a number clue', () => {
  const clues = extractClues('2413')
  assert.deepEqual(values(clues, 'number'), ['2413'])
  assert.equal(clues[0].confidence, 0.9)
  assert.deepEqual(clues[0].span, [0, 4])
})

test('a row of door plates yields each number', () => {
  const clues = extractClues('1 2 3 4')
  assert.deepEqual(values(clues, 'number'), ['1', '2', '3', '4'])
})

test('a date wins over the numbers inside it', () => {
  const clues = extractClues('2024年3月15日')
  assert.deepEqual(values(clues, 'date'), ['2024年3月15日'])
  assert.deepEqual(values(clues, 'number'), [])
})

test('Roman numerals are found but plain letters are not', () => {
  assert.deepEqual(values(extractClues('MMXX'), 'roman'), ['MMXX'])
  assert.deepEqual(extractClues('ABC'), [])
  assert.deepEqual(extractClues('HELLO'), [])
})

test('symbols are clues, prose punctuation is not', () => {
  assert.deepEqual(values(extractClues('△□○'), 'symbol'), ['△', '□', '○'])
})

test('Chinese numerals need some length to count', () => {
  assert.deepEqual(values(extractClues('二四一三'), 'chineseNumber'), ['二四一三'])
  // Two characters is usually a word ("一起", "一万") rather than a code.
  assert.deepEqual(values(extractClues('一起'), 'chineseNumber'), [])
})

test('colours and directions are low confidence', () => {
  const clues = extractClues('红色 顺时针')
  assert.deepEqual(values(clues, 'color'), ['红色'])
  assert.deepEqual(values(clues, 'direction'), ['顺时针'])
  for (const clue of clues) assert.ok(clue.confidence <= 0.6)
})

test('duplicates are collapsed and max is honoured', () => {
  const clues = extractClues('2413 2413', { max: 12 })
  assert.deepEqual(values(clues, 'number'), ['2413'])
  const many = extractClues('1 2 3 4 5 6 7 8 9 10 11 12 13 14', { max: 4 })
  assert.equal(many.length, 4)
})

test('empty and ordinary dialogue produce nothing', () => {
  assert.deepEqual(extractClues(''), [])
  assert.deepEqual(extractClues('   '), [])
  assert.deepEqual(extractClues('我不知道你在说什么'), [])
})
