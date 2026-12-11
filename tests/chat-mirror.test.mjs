/** Chart reply → pet bubble conversion (markdown stripping, segments, limits). */

import assert from 'node:assert/strict'
import test from 'node:test'
import { chatReplyToPetSegments, stripChatDecorations } from '../lib/chat-mirror.js'

test('markdown decorations are removed but the words stay', () => {
  const text = [
    '**结论**：松岚知道答案。',
    '- 铜铃在她手里',
    '- 她说「风停就能开门」',
    '> 参考 `线索本` 与 [证据](https://example.com)',
  ].join('\n')
  const clean = stripChatDecorations(text)
  assert.ok(!clean.includes('**'))
  assert.ok(!clean.includes('- '))
  assert.ok(!clean.includes('`'))
  assert.ok(!clean.includes('>'))
  assert.ok(clean.includes('松岚知道答案'))
  assert.ok(clean.includes('证据'))
  assert.ok(!clean.includes('https://example.com'))
})

test('code fences do not leak into the bubble', () => {
  const clean = stripChatDecorations('先看这段：\n```js\nconsole.log(1)\n```\n然后继续。')
  assert.ok(!clean.includes('console.log'))
  assert.ok(clean.includes('然后继续'))
})

test('a short answer becomes one complete bubble', () => {
  const plan = chatReplyToPetSegments('她手里拿着剪刀，但还没有动手。', { limit: 32, maxSegments: 2 })
  assert.equal(plan.ok, true)
  assert.equal(plan.segments.length, 1)
  assert.ok(plan.segments[0].length <= 32)
})

test('a long answer is split into complete segments, never mid-sentence', () => {
  const text = '第一句话是说她拿着剪刀。第二句话是说她一直在等。第三句话是说她终于走了。'
  const plan = chatReplyToPetSegments(text, { limit: 16, maxSegments: 3 })
  assert.equal(plan.ok, true)
  assert.ok(plan.segments.length > 1)
  for (const segment of plan.segments) {
    assert.ok(segment.length > 0)
    assert.ok(segment.length <= 16 || !segment.endsWith('，'))
  }
  assert.ok(plan.segments.every((segment) => /[。！？]$/.test(segment) || segment.length <= 16))
})

test('the silent token and empty text produce no bubble', () => {
  assert.equal(chatReplyToPetSegments('无').ok, false)
  assert.equal(chatReplyToPetSegments('🐟 无').ok, false)
  assert.equal(chatReplyToPetSegments('   ').ok, false)
})

test('a player-initiated answer naming internal state is read out whole; the default still filters it', () => {
  const text = '位置在决策日志里，条目类型是 action-shadow，OCR 那条记进了线索本。'
  const blocked = chatReplyToPetSegments(text, { limit: 32, maxSegments: 3, delegate: true })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'internal-state')

  const delegated = chatReplyToPetSegments(text, { limit: 32, maxSegments: 3, delegate: true, allowInternalState: true })
  assert.equal(delegated.ok, true)
  assert.ok(delegated.text.includes('决策日志'))

  const split = chatReplyToPetSegments(text, { limit: 32, maxSegments: 3, allowInternalState: true })
  assert.equal(split.ok, true)
  assert.ok(split.text.includes('线索本'))
})

test('a leading watch marker is stripped, not shown', () => {
  const plan = chatReplyToPetSegments('🐟 她笑了。', { limit: 32 })
  assert.equal(plan.ok, true)
  assert.equal(plan.segments[0], '她笑了。')
})
