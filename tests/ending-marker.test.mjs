/**
 * Ending cards: only medium-level convention, never one game's story words.
 *
 * The 2026-12-07 《黑暗小红帽》 session missed `TRUE END 3 「狼一样的男人」` and
 * answered as if the game had returned to a save screen. These tests pin the
 * generic markers and, just as important, the refusals: a weekend, a friend, a
 * sentence that merely contains 「结局」.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { endingMarkerOf, isEndingCard } from '../lib/ending-marker.js'
import { segmentBoundary } from '../lib/segment.js'

test('latin ending cards are recognised', () => {
  assert.equal(endingMarkerOf('END').marker, 'END')
  assert.equal(endingMarkerOf('END 3').marker, 'END 3')
  assert.equal(endingMarkerOf('END3').marker, 'END 3')
  assert.equal(endingMarkerOf('BAD END').marker, 'BAD END')
  assert.equal(endingMarkerOf('true end').marker, 'TRUE END')
  assert.equal(endingMarkerOf('NORMAL END 2').marker, 'NORMAL END 2')
  assert.equal(endingMarkerOf('ENDING').marker, 'ENDING')
  assert.equal(endingMarkerOf('CLEAR').marker, 'CLEAR')
  assert.equal(endingMarkerOf('EPILOGUE').marker, 'EPILOGUE')
  assert.equal(endingMarkerOf('the end').marker, 'END')
})

test('the card that was missed live is recognised', () => {
  // The actual line from the 2026-12-07 session.
  const found = endingMarkerOf('TRUE END 3 「狼一样的男人」')
  assert.notEqual(found, null)
  assert.equal(found.marker, 'TRUE END 3')
})

test('CJK ending cards are recognised', () => {
  assert.equal(endingMarkerOf('结局').marker, 'ENDING')
  assert.equal(endingMarkerOf('結局').marker, 'ENDING')
  assert.equal(endingMarkerOf('真结局').marker, 'TRUE END')
  assert.equal(endingMarkerOf('结局达成').marker, 'ALL ENDS')
  assert.equal(endingMarkerOf('通关').marker, 'ENDING')
  assert.equal(endingMarkerOf('终幕').marker, 'ENDING')
  assert.equal(endingMarkerOf('エンディング').marker, 'ENDING')
  assert.equal(endingMarkerOf('クリア').marker, 'ENDING')
})

test('ordinary words and dialogue are not ending cards', () => {
  assert.equal(endingMarkerOf('WEEKEND'), null)
  assert.equal(endingMarkerOf('FRIEND'), null)
  assert.equal(endingMarkerOf('LEGEND'), null)
  assert.equal(endingMarkerOf('SEND'), null)
  // The word inside a sentence is dialogue, not a card.
  assert.equal(endingMarkerOf('这就是你的结局吗'), null)
  // A long line is a sentence, never a card.
  assert.equal(endingMarkerOf('结局其实早就写在第一页的角落里了别急着翻开'), null)
  assert.equal(endingMarkerOf(''), null)
  assert.equal(endingMarkerOf(undefined), null)
  assert.equal(isEndingCard('END'), true)
  assert.equal(isEndingCard('继续游戏'), false)
})

test('an ending card with a title is a segment boundary', () => {
  assert.equal(segmentBoundary('TRUE END 3 「狼一样的男人」').kind, 'ending')
  assert.equal(segmentBoundary('END').kind, 'ending')
  assert.equal(segmentBoundary('BAD END 2').kind, 'ending')
  // Existing boundaries keep their own labels.
  assert.equal(segmentBoundary('GAME OVER').kind, 'failure')
  assert.equal(segmentBoundary('返回标题').kind, 'title')
})
