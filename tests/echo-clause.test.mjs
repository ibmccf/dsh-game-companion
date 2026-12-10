/** Clause-level matching with synthetic model replies and merged transcripts. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSelfEchoRing, isSelfEcho, splitClauses } from '../lib/echo.js'

const SAID = '楼梯下那盏灯一直闪，比窗边的铃声更叫人不安。'
const PET_LINE = '柜门后面传来了钟声，先别急着把门打开。'
const MERGED = '守门人把账册放回木桌，柜门后面传来了钟声，先别急着把门开开。'

test('clause splitting keeps the words and drops the punctuation', () => {
  assert.deepEqual(splitClauses(SAID), ['楼梯下那盏灯一直闪', '比窗边的铃声更叫人不安'])
})

test('a merged transcript containing our own sentence is an echo', () => {
  assert.equal(isSelfEcho(MERGED, [PET_LINE]), true, 'merged chunk must collapse by clause')
})

test('the same merged chunk is caught through the ring as well', () => {
  const ring = createSelfEchoRing()
  ring.remember(PET_LINE, 1_000, { spoken: true })
  assert.equal(ring.matches(MERGED, 2_000, { source: 'asr' }), true)
})

test('ordinary game dialogue at the same size is not an echo', () => {
  const heard = '脚边放着一把旧扫帚，门框上刻着几个数字。'
  assert.equal(isSelfEcho(heard, [SAID]), false)
  const ring = createSelfEchoRing()
  ring.remember(SAID, 1_000, { spoken: true })
  assert.equal(ring.matches(heard, 2_000, { source: 'asr' }), false)
})

test('a short clause inside a long one is not treated as a match', () => {
  const ring = createSelfEchoRing()
  ring.remember('我不知道', 1_000, { spoken: true })
  assert.equal(ring.matches('我不知道这是哪里', 2_000, { source: 'asr' }), false)
})

test('the clause rule can be turned off per call', () => {
  const ring = createSelfEchoRing()
  ring.remember(PET_LINE, 1_000, { spoken: true })
  assert.equal(ring.matches(MERGED, 2_000, { source: 'asr', clause: { splitSentences: false } }), false)
})
