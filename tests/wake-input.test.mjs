/**
 * Wake input formatting: the speech block that rides in front of a wake, the
 * 「无」/one-line reply contract, and the character clamp. All three come from
 * concrete round-2 failures: 15 wakes answered 「无」 while dialogue was playing,
 * one reply was 93 characters, and one 「无」 carried a 49-character note.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { clampLine, deliveryTag, formatSpeechBlock, normalizeWakeReply } from '../lib/wake-input.js'

test('no speech means no block, so the caller can concatenate blindly', () => {
  assert.equal(formatSpeechBlock([]), '')
  assert.equal(formatSpeechBlock(undefined), '')
  assert.equal(formatSpeechBlock([{ text: '   ' }]), '')
})

test('the speech block keeps clock stamps and joins lines', () => {
  const block = formatSpeechBlock([
    { clock: '02:32:31', text: '是唐小姐吗' },
    { clock: '02:32:34', text: '之前一直都是邮件联络' },
  ])
  assert.equal(block, '最近语音：[02:32:31]是唐小姐吗 / [02:32:34]之前一直都是邮件联络。')
})

test('a single over-long transcript is cut, not dropped', () => {
  const long = '请问贵司愿不愿意'.repeat(12)
  const block = formatSpeechBlock([{ clock: '02:32:44', text: long }], { maxChars: 20 })
  assert.ok(block.startsWith('最近语音：[02:32:44]'))
  assert.ok(block.length < long.length)
  assert.ok(block.endsWith('。'))
})

test('a line without a clock is still usable', () => {
  assert.equal(formatSpeechBlock([{ text: '你好' }]), '最近语音：你好。')
})

test('「无」 is one token even when the model glued a note onto it', () => {
  assert.deepEqual(normalizeWakeReply('无'), { kind: 'none', text: '无' })
  assert.deepEqual(normalizeWakeReply('  无  '), { kind: 'none', text: '无' })
  assert.deepEqual(normalizeWakeReply('无（抓到的窗口这次又跳回聊天界面了）'), { kind: 'none', text: '无' })
  assert.deepEqual(normalizeWakeReply('无异常'), { kind: 'none', text: '无异常' })
})

test('a real line is not mistaken for 「无」', () => {
  assert.deepEqual(normalizeWakeReply('🐟 无关紧要，但这两个人先嗑为敬'), {
    kind: 'text',
    text: '🐟 无关紧要，但这两个人先嗑为敬',
  })
  assert.deepEqual(normalizeWakeReply(''), { kind: 'text', text: '' })
  assert.deepEqual(normalizeWakeReply(undefined), { kind: 'text', text: '' })
})

test('the clamp cuts at a sentence boundary inside the budget', () => {
  const text = '电话还没拨，主角已经先把日语判死刑了。后面还有一句多余的。'
  const cut = clampLine(text, 20)
  assert.equal(cut, '电话还没拨，主角已经先把日语判死刑了。')
})

test('the clamp falls back to an ellipsis when there is no early boundary', () => {
  const cut = clampLine('这是一句没有标点的超长台词'.repeat(6), 12)
  assert.equal(cut.length, 13)
  assert.ok(cut.endsWith('…'))
})

test('the clamp strips markdown before measuring', () => {
  assert.equal(clampLine('**这哪是工作电话，这是心动来电。**', 45), '这哪是工作电话，这是心动来电。')
  assert.equal(clampLine('`code` 不是台词', 45), 'code 不是台词')
})

test('a line with no delivery information gets no tag', () => {
  assert.equal(deliveryTag({}), '')
  assert.equal(deliveryTag({ emotion: 'unknown', style: 'unknown' }), '')
  assert.equal(deliveryTag({ emotion: 'neutral' }), '（平静）')
  assert.equal(deliveryTag(null), '')
})

test('emotion and style share one bracket, at most two parts', () => {
  assert.equal(deliveryTag({ emotion: 'fear', style: 'shout' }), '（害怕·喊）')
  // The same idea twice must not be printed twice.
  assert.equal(deliveryTag({ emotion: 'fear', style: 'quiet' }), '（害怕·低声）')
  assert.equal(deliveryTag({ style: 'shout' }), '（喊）')
})

test('delivery rides inside the speech block, not as a separate line', () => {
  const block = formatSpeechBlock([
    { clock: '02:32:31', text: '等、等等……你听见没？', emotion: 'fear', style: 'quiet' },
    { clock: '02:32:34', text: '门那边是不是有动静' },
  ])
  assert.equal(block, '最近语音：[02:32:31]等、等等……你听见没？（害怕·低声） / [02:32:34]门那边是不是有动静。')
})

test('low-confidence transcripts are marked as context-only', () => {
  const block = formatSpeechBlock([
    { clock: '02:32:31', text: '赫树', lowConfidence: true },
    { clock: '02:32:34', text: '和树' },
  ])
  assert.equal(block, '最近语音：[02:32:31]赫树（低置信度） / [02:32:34]和树。')
})
