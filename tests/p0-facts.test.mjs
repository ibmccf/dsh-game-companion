import assert from 'node:assert/strict'
import test from 'node:test'
import { composeFactMessage, createFactTracker, readGameFacts } from '../lib/banter-facts.js'

const sample = (at, sampleId) => ({ at, sampleId, frame: `frame-${sampleId}.png` })

test('the three supported HUD events do not require any dialogue', () => {
  assert.deepEqual(readGameFacts(['第3波', '王之颅 1/1', '胜利', '返回标题']).map(x => x.kind), ['wave', 'objective', 'result'])
  assert.deepEqual(readGameFacts(['还有 9 秒', '金币 40/40', '血量 5/30', '胜利', { text: '第9波', score: 0.3 }]), [])
})

test('distinct consecutive samples confirm the fact; duplicate OCR does not', () => {
  const tracker = createFactTracker()
  assert.deepEqual(tracker.observe(['第 2 波'], sample(1000, 1)), [])
  assert.deepEqual(tracker.observe(['第 2 波'], sample(1200, 1)), [])
  const [fact] = tracker.observe(['第 2 波'], sample(3000, 2))
  assert.equal(fact.text, '当前第 2 波')
  assert.equal(tracker.next(3000).evidence.sampleId, 2)
  tracker.consume(fact)
  assert.deepEqual(tracker.observe(['第 2 波'], sample(8000, 3)), [])
  assert.equal(tracker.next(8000), null)
})

test('a pre-occlusion sample cannot confirm a fact after recovery, and both TTL and run boundaries matter', () => {
  const tracker = createFactTracker({ ttlMs: 5000 })
  tracker.observe(['王之颅 1/1'], sample(1000, 1))
  tracker.clear({ newRun: false })
  assert.deepEqual(tracker.observe(['王之颅 1/1'], sample(3000, 2)), [])
  const [fact] = tracker.observe(['王之颅 1/1'], sample(5000, 3))
  assert.match(composeFactMessage({ fact }), /王之颅 1\/1/)
  assert.equal(tracker.next(10000), null)
  tracker.consume(fact)
  tracker.observe(['新游戏'], sample(11000, 4))
  tracker.observe(['新游戏'], sample(13000, 5))
  tracker.observe(['王之颅 1/1'], sample(15000, 6))
  assert.equal(tracker.observe(['王之颅 1/1'], sample(17000, 7)).length, 1)
})
