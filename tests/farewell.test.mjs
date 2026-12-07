/** Explicit end-of-session phrases: the streamer saying "that's it". */
import assert from 'node:assert/strict'
import test from 'node:test'

import { farewellMarkerOf, isFarewellLine } from '../lib/farewell.js'

test('the 2026-12-07 goodbye is recognised', () => {
  // 14:40:36 in the recorded run, when the last notice had long gone out.
  assert.equal(farewellMarkerOf('这游戏到结束，咱们下游戏再见拜拜')?.label, '下游戏')
})

test('thanks-for-watching and signing off are recognised', () => {
  assert.notEqual(farewellMarkerOf('谢谢大家今晚的观看，晚安'), null)
  assert.notEqual(farewellMarkerOf('感谢陪伴，下次见'), null)
  assert.notEqual(farewellMarkerOf('好，今天先播到这里'), null)
})

test('an in-game farewell between characters is not a session ending', () => {
  // 《追忆病院》 00:52 had 「那再见了」: an ordinary goodbye inside the story.
  assert.equal(farewellMarkerOf('那再见了'), null)
  assert.equal(farewellMarkerOf('再见'), null)
  assert.equal(farewellMarkerOf('别走，再见一面就好'), null)
})

test('a paragraph that merely mentions the words is not a farewell card', () => {
  const long = '主播说他打算下游戏以后去吃饭，然后我们又聊了很多关于这个游戏的话题，一直说到很晚很晚才结束'
  assert.equal(farewellMarkerOf(long), null)
})

test('empty and malformed input is never a farewell', () => {
  assert.equal(farewellMarkerOf(''), null)
  assert.equal(farewellMarkerOf(null), null)
  assert.equal(farewellMarkerOf(undefined), null)
  assert.equal(isFarewellLine('下播了'), true)
  assert.equal(isFarewellLine('继续'), false)
})
