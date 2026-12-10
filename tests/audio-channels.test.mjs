import assert from 'node:assert/strict'
import test from 'node:test'
import { channelLabel, dedupeChannels, normalizeChannels, speechPolicy, summarizeChannels } from '../lib/audio-channels.js'
import { createEventQueue } from '../lib/event-queue.js'

test('fresh, explicit empty, and legacy mic configs never auto-start', () => {
  for (const value of ['', undefined, null, [], 'default']) assert.deepEqual(normalizeChannels(value).channels, [])
  assert.equal(normalizeChannels([{ channel: 'player' }]).channels[0].enabled, false)
})

test('later recognized entries override earlier entries without authorizing other routes', () => {
  const { channels } = normalizeChannels([{ channel: ' GAME ', enabled: true, allowCloud: true },
    { channel: 'player', enabled: true, weight: -1 }, { channel: 'game', enabled: false, weight: 5 }, { channel: 'other' }])
  assert.equal(channels.length, 2)
  assert.equal(channels[0].allowCloud, false)
  assert.equal(channels[0].weight, 1)
  assert.equal(channels[1].weight, 0)
  assert.equal(summarizeChannels(channels), 'game✗ player✓')
  assert.equal(channelLabel('desktop'), '桌面')
})

test('only confirmed game audio can supply story inputs; self-echo and low confidence cannot', () => {
  const game = { channel: 'game', ready: true, isolated: true }
  assert.equal(speechPolicy(game, { trusted: true, confidence: 0.9, floor: 0.55 }).storyEligible, true)
  for (const route of [{ ...game, channel: 'desktop' }, { ...game, channel: 'player' }, { ...game, isolated: false }, { ...game, ready: false }, null]) {
    assert.equal(speechPolicy(route, { trusted: true }).storyEligible, false)
  }
  assert.equal(speechPolicy(game, { trusted: false }).storyEligible, false)
  assert.equal(speechPolicy(game, { trusted: true, confidence: 0.1, floor: 0.55 }).storyEligible, false)
  assert.equal(speechPolicy(game, { trusted: true, selfEcho: true }).storyEligible, false)
  assert.equal(speechPolicy({ channel: 'player', ready: true }, { selfEcho: true }).playerIntentEligible, false)
})

test('optional fold is restricted to overlapping desktop/game playback, not player or real repetition', () => {
  const base = { text: '钥匙在门后面', channel: 'game', weight: 1, at: 1000 }
  const copy = { ...base, channel: 'desktop', weight: 0.4, at: 2600 }
  const reply = { ...base, channel: 'player', at: 1100 }
  const repeat = { ...base, at: 1100 }
  assert.equal(dedupeChannels([base, copy]).dropped.length, 0)
  const folded = dedupeChannels([copy, base, reply, repeat], { clockSkewMs: 150 })
  assert.deepEqual(folded.kept, [base, reply, repeat])
  assert.equal(folded.dropped[0].duplicateOf, base)
})

test('late ASR sorts by original capture time without skipping incremental event ids', () => {
  const q = createEventQueue({ now: () => 3000, startedAt: 1000 })
  q.add('speech', { at: 2700, channel: 'game' })
  q.add('speech', { at: 1700, channel: 'desktop' })
  q.add('speech', { at: 2200, channel: 'player' })
  assert.deepEqual(q.read({ lastSec: 2 }).events.map(({ id, t }) => [id, t]), [[2, .7], [3, 1.2], [1, 1.7]])
  const page = q.read({ sinceId: 0, limit: 2 })
  assert.deepEqual(page.events.map(({ id }) => id), [2, 1])
  assert.equal(page.nextId, 2)
  assert.deepEqual(q.read({ sinceId: page.nextId }).events.map(({ id }) => id), [3])
})
