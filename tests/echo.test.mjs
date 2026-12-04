/**
 * Self-echo detection: the pet bubble is inside the captured window, so the
 * model's own line comes back through OCR. These cases are taken from what the
 * screen actually produced during a session.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { flatText, isSelfEcho } from '../lib/echo.js'

test('flatText keeps letters and digits, drops punctuation and spacing', () => {
  assert.equal(flatText('🐟 先别管倒影是不是你，感冒了！'), '先别管倒影是不是你感冒了')
  assert.equal(flatText('hi~我是新来的实习生～'), 'hi我是新来的实习生')
  assert.equal(flatText('  '), '')
  assert.equal(flatText(undefined), '')
})

test('a read-back of the pet line is an echo', () => {
  const said = ['先别管倒影是不是你，感冒了就离镜子远点。']
  assert.equal(isSelfEcho('先别管倒影是不是你，感冒了就离镜子远点。', said), true)
})

test('OCR reflowing the bubble still matches', () => {
  const said = ['艾尔希这声小欧文叫得挺亲挂电话前还甩个星星']
  assert.equal(isSelfEcho('艾尔希这声「小欧文」叫得挺亲', said), true)
  assert.equal(isSelfEcho('挂电话前还甩个☆', said), true)
})

test('game dialogue that merely shares words is not an echo', () => {
  const said = ['先别管倒影是不是你，感冒了就离镜子远点。']
  assert.equal(isSelfEcho('镜子里居然有人在看我', said), false)
  assert.equal(isSelfEcho('卡兹米尔', said), false)
})

test('single-character lines never match', () => {
  const said = ['好']
  assert.equal(isSelfEcho('好', said), false)
  assert.equal(isSelfEcho('嗯，没问题', said), false)
})

test('empty input and no history are safe', () => {
  assert.equal(isSelfEcho('', ['x']), false)
  assert.equal(isSelfEcho('有些句子', []), false)
  assert.equal(isSelfEcho('有些句子', ['', null, undefined]), false)
})
