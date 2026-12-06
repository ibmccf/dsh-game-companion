/** Speaker evidence comes from explicit wording, not from a portrait. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createCast, speakerEvidence } from '../lib/speaker.js'

test('a self-introduction names the speaker', () => {
  assert.deepEqual(speakerEvidence({ text: '我叫墨庚，你呢？' }), { level: 'self', names: ['墨庚'] })
  assert.deepEqual(speakerEvidence({ text: '我是阿般啦，帮我把柜子打开。' }), { level: 'self', names: ['阿般'] })
})

test('a vocative at the start of a line is an addressed person, not the speaker', () => {
  const evidence = speakerEvidence({ text: '以安，把枪给我，好吗？' })
  assert.equal(evidence.level, 'addressed')
  assert.deepEqual(evidence.names, ['以安'])
})

test('a portrait proves presence, never authorship', () => {
  assert.deepEqual(speakerEvidence({ text: '她笑着说死而无憾。', portrait: true }), { level: 'portrait', names: [] })
  assert.deepEqual(speakerEvidence({ text: '有人喊了一声。' }), { level: 'none', names: [] })
})

test('the cast merges repeated mentions and keeps self-introduction evidence', () => {
  const cast = createCast()
  cast.observe({ text: '我叫墨庚，你呢？', at: 1000, evId: 'ev_1' })
  cast.observe({ text: '墨庚，你们没事吧', at: 2000, evId: 'ev_2' })
  const self = cast.list()[0]
  assert.equal(self.name, '墨庚')
  assert.equal(self.selfIntroduced, true)
  assert.deepEqual(self.evidence, ['ev_1', 'ev_2'])
})

test('aliases are linked only when the caller supplies the relation', () => {
  const cast = createCast()
  cast.observe({ text: '我叫墨庚。', at: 1000 })
  cast.observe({ text: '小黑，你怎么了？', at: 2000 })
  assert.equal(cast.size(), 2)
  const linked = cast.link('墨庚', '小黑')
  assert.equal(linked.aliases.includes('小黑'), true)
  assert.equal(cast.size(), 1)
})
