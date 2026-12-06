import assert from 'node:assert/strict'
import test from 'node:test'

import { createSelfEchoRing, isSelfEcho } from '../lib/echo.js'

const delivered = '大王椅子都坐热了，零件还一件没凑齐。'
const heard = '椅子都做热了'
const at = 1_796_477_193_465
const asr = { source: 'asr' }
const spoken = { spoken: true }

test('matches the 3.03s replay homophone in a contiguous short span, not by audio tag', () => {
  const ring = createSelfEchoRing()
  assert.equal(isSelfEcho(heard, [delivered]), false, 'legacy public behavior stays unchanged')
  ring.remember(delivered, at, spoken)
  ring.remember('再试一次也没有关系。', at + 800, spoken)
  assert.equal(ring.matches(heard, at + 3_030, { ...asr, voiceEvent: 'bgm' }), true)
  assert.equal(ring.matches(heard, at + 3_030, asr), true)
  assert.equal(ring.matches('入口在走廊另外一头', at + 3_030, { ...asr, voiceEvent: 'bgm' }), false)
  assert.equal(ring.matches('椅子已经热了', at + 3_030, asr), false)
  assert.equal(ring.matches('椅子都做热了门口的守卫到底去了哪里', at + 3_030, asr), false)
})

test('the ring requires delivery provenance and short lookalikes expire early', () => {
  const ring = createSelfEchoRing()
  ring.remember(delivered, at)
  assert.equal(ring.matches(heard, at + 3_030, asr), false, 'silent bubble does not count for ASR')
  assert.equal(ring.matches('椅子都坐热了', at + 3_030, { source: 'ocr' }), true)
  ring.remember(delivered, at + 4_000, spoken)
  assert.equal(ring.matches(heard, at + 3_030, asr), false, 'no future delivery')
  assert.equal(ring.matches(heard, at + 20_000, asr), false)
  assert.equal(ring.matches('大王椅子都做热了零件还一件没凑齐', at + 21_000, asr), true)
  assert.equal(ring.matches(delivered, at + 124_001, asr), false)
  ring.clear()
  assert.equal(ring.matches(delivered, at + 21_000, asr), false)
})

test('unremarkable or too-short phrases and codes are not echoed', () => {
  const ring = createSelfEchoRing()
  for (const text of ['我真的不知道', '这是什么东西', '嗯没问题', '241324', 'X123456', '哈哈哈哈哈哈']) {
    ring.remember(text, at, spoken)
    assert.equal(ring.matches(text, at + 500, asr), false, text)
  }
  ring.remember(`你在说什么，${delivered}`, at, spoken)
  assert.equal(ring.matches('你在说什么', at + 500, asr), false)
  assert.equal(ring.matches('坐热了', at + 500, asr), false)
})

test('the ring evicts the oldest of ten delivered lines', () => {
  const ring = createSelfEchoRing()
  ring.remember(delivered, at, spoken)
  for (let i = 0; i < 9; i += 1) ring.remember(`看看这只猫又找到哪块饼干${i}`, at + i + 1, spoken)
  assert.equal(ring.matches(delivered, at + 500, asr), true)
  ring.remember('门铃今天第三次响起来了', at + 10, spoken)
  assert.equal(ring.matches(delivered, at + 501, asr), false)
})
