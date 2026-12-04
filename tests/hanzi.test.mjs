/**
 * Traditional → Simplified normalisation for matching.
 *
 * The cases are the ones a real session produced: the game ships Traditional
 * subtitles, the chrome whitelist is Simplified, and 「自動」/「關閉彈幕」 therefore
 * walked straight into the prompt as if they were story text.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { matchForms, toSimplified } from '../lib/hanzi.js'
import { isNoiseLine } from '../lib/banter-trigger.js'

test('chrome words convert to their simplified form', () => {
  assert.equal(toSimplified('發送'), '发送')
  assert.equal(toSimplified('關閉彈幕'), '关闭弹幕')
  assert.equal(toSimplified('已關閉彈幕'), '已关闭弹幕')
  assert.equal(toSimplified('設定'), '设置')
  assert.equal(toSimplified('自動'), '自动')
  assert.equal(toSimplified('開始遊戲'), '开始游戏')
  assert.equal(toSimplified('畫質'), '画质')
})

test('phrase-level cases are not handled by a blind character rule', () => {
  // 覆 is correct in 覆盖, so only the word 回覆 may become 回复.
  assert.equal(toSimplified('回覆'), '回复')
  assert.equal(toSimplified('覆蓋'), '覆蓋')
  // 螢幕 is a different word from 屏幕 rather than a glyph swap.
  assert.equal(toSimplified('全螢幕'), '全屏')
  assert.equal(toSimplified('儲存'), '保存')
  assert.equal(toSimplified('載入中'), '加载中')
  assert.equal(toSimplified('登入'), '登录')
})

test('mixed and already-simplified text is stable', () => {
  assert.equal(toSimplified('发送'), '发送')
  assert.equal(toSimplified('hello 世界'), 'hello 世界')
  assert.equal(toSimplified(''), '')
  assert.equal(toSimplified(undefined), '')
  // idempotent
  assert.equal(toSimplified(toSimplified('這裡的東西')), toSimplified('這裡的東西'))
})

test('matchForms returns one form when nothing changes', () => {
  assert.deepEqual(matchForms('发送'), ['发送'])
  assert.deepEqual(matchForms('發送'), ['發送', '发送'])
  assert.deepEqual(matchForms('  '), [])
})

test('traditional chrome is now filtered', () => {
  for (const line of ['發送', '關閉彈幕', '自動', '設定', '開始遊戲', '點讚', '訂閱', '畫質']) {
    assert.equal(isNoiseLine(line), true, line)
  }
})

test('traditional dialogue still survives', () => {
  for (const line of [
    '不對不要岔開話題',
    '反正時間多的事只是我比較震驚',
    '好陰森喔真的要進去嗎',
    '都到這裡了 你說呢',
    '只是一個人在自言自語',
  ]) {
    assert.equal(isNoiseLine(line), false, line)
  }
})

test('a simplified chrome word still matches itself', () => {
  assert.equal(isNoiseLine('发送'), true)
  assert.equal(isNoiseLine('自动'), true)
})

test('numbered chrome shapes are filtered, numbered story is not', () => {
  for (const line of ['38轮145步', '文件5', '12步', '2 轮 16 步·227 tok/s', '1080P 高清']) {
    assert.equal(isNoiseLine(line), true, line)
  }
  // A game line that happens to contain a number must survive.
  for (const line of ['我等了你三年', '这是第 3 次了', '六年前的案子']) {
    assert.equal(isNoiseLine(line), false, line)
  }
})
