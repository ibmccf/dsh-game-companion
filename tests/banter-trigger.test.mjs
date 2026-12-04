/**
 * The two banter rhythms: noise filtering and the salience score.
 *
 * The cases below are taken from what a real session actually produced — the
 * bilibili player chrome that used to count as "dialogue" is the reason the
 * chatty rhythm once fired on "发送 / 稿件举报 / 记笔记".
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { isNoiseLine, scoreBeat } from '../lib/banter-trigger.js'

test('player chrome is not dialogue', () => {
  for (const line of ['发送', '稿件举报', '记笔记', '关闭弹幕', '1080P 高清', '倍速', '4人正在看', '2轮 16 步·227 tok/s']) {
    assert.equal(isNoiseLine(line), true, line)
  }
})

test('story lines survive the filter', () => {
  for (const line of [
    '我懂了，你害羞？没关系～我很好相处',
    '卡兹米尔',
    '但是卡莉拉和维加都不在，我也有委托出去了',
    '先洗把脸冷静一下吧',
  ]) {
    assert.equal(isNoiseLine(line), false, line)
  }
})

test('numbers and one-character fragments are noise', () => {
  for (const line of ['12', '48%', '00:29', '', '   ', '好的，'] .slice(0, 5)) {
    assert.equal(isNoiseLine(line), true, JSON.stringify(line))
  }
  assert.equal(isNoiseLine('好'), true)
})

test('a story line that merely contains a chrome word is kept', () => {
  assert.equal(isNoiseLine('他说回复就在抽屉里'), false)
  assert.equal(isNoiseLine('保存这个名字的人是谁'), false)
})

test('three dialogue lines alone reach the default threshold', () => {
  const { score, parts } = scoreBeat({ contentLines: 3 })
  assert.equal(parts.dialogue, 0.5)
  assert.equal(score, 0.5)
})

test('two lines are not enough on their own', () => {
  assert.ok(scoreBeat({ contentLines: 2 }).score < 0.5)
})

test('a big picture change or a spike tips the beat over', () => {
  const picture = scoreBeat({ contentLines: 2, motionRatio: 0.3 })
  assert.ok(picture.score >= 0.5)
  const spike = scoreBeat({ contentLines: 2, audioTag: '突发音效/低频轰鸣' })
  assert.ok(spike.score >= 0.5)
})

test('a quiet scene with one line scores low', () => {
  const { score } = scoreBeat({ contentLines: 1, motionRatio: 0.02, audioTag: '安静' })
  assert.ok(score < 0.3)
})

test('motion and audio are capped, not additive forever', () => {
  const huge = scoreBeat({ contentLines: 99, motionRatio: 5, audioTag: '突发音效' })
  assert.equal(huge.score, 1)
  assert.equal(huge.parts.dialogue, 0.5)
  assert.equal(huge.parts.motion, 0.25)
  assert.equal(huge.parts.audio, 0.25)
})
