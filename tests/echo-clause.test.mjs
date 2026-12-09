/**
 * The 2026-12-08 《扭曲的脸》 run: the pet reads its line out loud, the loopback
 * records it again, and ASR merges it with the game track into one long chunk.
 * Whole-line matching skipped those because the lengths differed by 3x.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSelfEchoRing, isSelfEcho, splitClauses } from '../lib/echo.js'

const SAID = '破洞里那团白影，比墙上的红字更让人不敢看。'

test('clause splitting keeps the words and drops the punctuation', () => {
  assert.deepEqual(splitClauses('破洞里那团白影，比墙上的红字更让人不敢看。'), ['破洞里那团白影', '比墙上的红字更让人不敢看'])
})

test('a merged transcript containing our own sentence is an echo', () => {
  // Real ASR chunk from the run: game narration + our own line, same utterance.
  const heard = '玩偶肚子里流出了深红色的血，小他发现了发条，玩偶肚子里会流出这种血，这屋里的东西都不太对。'
  const said = '玩偶肚子里会流出这种血，这屋里的东西都不太对。'
  assert.equal(isSelfEcho(heard, [said]), true, 'merged chunk must collapse by clause')
})

test('the same merged chunk is caught through the ring as well', () => {
  const ring = createSelfEchoRing()
  ring.remember('玩偶肚子里会流出这种血，这屋里的东西都不太对。', 1_000, { spoken: true })
  const heard = '玩偶肚子里流出了深红色的血，小他发现了发条，玩偶肚子里会流出这种血，这屋里的东西都不太对。'
  assert.equal(ring.matches(heard, 2_000, { source: 'asr' }), true)
})

test('ordinary game dialogue at the same size is not an echo', () => {
  const heard = '一个上锁的白色盒子，上面还有那个密码。'
  assert.equal(isSelfEcho(heard, [SAID]), false)
  const ring = createSelfEchoRing()
  ring.remember(SAID, 1_000, { spoken: true })
  assert.equal(ring.matches(heard, 2_000, { source: 'asr' }), false)
})

test('a short clause inside a long one is not treated as a match', () => {
  // "我不知道" shows up in half the dialogue of any horror game, so the ring
  // never treats a short span as distinctive in the first place.
  const ring = createSelfEchoRing()
  ring.remember('我不知道', 1_000, { spoken: true })
  assert.equal(ring.matches('我不知道这是哪里', 2_000, { source: 'asr' }), false)
})

test('the clause rule can be turned off per call', () => {
  const ring = createSelfEchoRing()
  ring.remember('玩偶肚子里会流出这种血，这屋里的东西都不太对。', 1_000, { spoken: true })
  const heard = '玩偶肚子里流出了深红色的血，小他发现了发条，玩偶肚子里会流出这种血，这屋里的东西都不太对。'
  assert.equal(ring.matches(heard, 2_000, { source: 'asr', clause: { splitSentences: false } }), false)
})
