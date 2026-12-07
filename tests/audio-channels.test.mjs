/**
 * Three-channel audio: legacy mapping, array normalisation and the duplicate
 * rule that stops one spoken sentence from arriving three times.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { channelStartPayload, describeRouting, resolveRouting, 
  channelLabel,
  dedupeChannels,
  normalizeChannels,
  summarizeChannels,
} from '../lib/audio-channels.js'

test('a legacy audioSource string becomes one game channel', () => {
  for (const source of ['', 'loopback', 'default', 'input:3']) {
    const { channels, warnings } = normalizeChannels(source)
    assert.deepEqual(channels, [{ channel: 'game', source, enabled: true, weight: 1 }])
    assert.deepEqual(warnings, ['legacy-audio-source'])
  }
})

test('later array entries override earlier ones and weights are clamped', () => {
  const { channels, warnings } = normalizeChannels([
    { channel: ' Game ', weight: 1.4 },
    { channel: 'desktop', enabled: false, weight: -1 },
    { channel: 'game', source: 'input:3', weight: 0.3 },
    { channel: 'speaker', weight: 1 },
  ])
  assert.deepEqual(channels, [
    { channel: 'game', source: 'input:3', enabled: true, weight: 0.3 },
    { channel: 'desktop', source: 'loopback', enabled: false, weight: 0 },
  ])
  assert.deepEqual(warnings, [])
  assert.equal(normalizeChannels([{ channel: 'game', weight: 5 }]).channels[0].weight, 1)
})

test('the player microphone is off unless it was explicitly enabled', () => {
  assert.deepEqual(normalizeChannels([{ channel: 'player' }]), {
    channels: [{ channel: 'player', source: 'default', enabled: false, weight: 0.8 }],
    warnings: [],
  })
  const on = normalizeChannels([{ channel: 'player', enabled: true }])
  assert.equal(on.channels[0].enabled, true)
  assert.deepEqual(on.warnings, ['player-mic-on'])
  // 先开后关：最终状态是关，就不应该再报隐私警告。
  assert.deepEqual(normalizeChannels([
    { channel: 'player', enabled: true },
    { channel: 'player', enabled: false },
  ]).warnings, [])
})

test('a missing or empty configuration keeps two playback channels and mutes the mic', () => {
  const expected = [
    { channel: 'game', source: 'loopback', enabled: true, weight: 1 },
    { channel: 'desktop', source: 'loopback', enabled: true, weight: 0.4 },
    { channel: 'player', source: 'default', enabled: false, weight: 0.8 },
  ]
  for (const input of [undefined, null, []]) {
    const { channels, warnings } = normalizeChannels(input)
    assert.deepEqual(channels, expected)
    assert.deepEqual(warnings, ['defaults'])
  }
  // 每次返回新对象，调用方改默认值不会污染下一次。
  const first = normalizeChannels([])
  first.channels[0].weight = 0
  assert.equal(normalizeChannels([]).channels[0].weight, 1)
})

test('similar lines in the same window keep the heavier channel', () => {
  const game = { text: '今天天气真好啊', at: 1000, channel: 'game', weight: 0.4 }
  const desktop = { text: '今天天气真好呀', at: 1200, channel: 'desktop', weight: 1 }
  const { kept, dropped } = dedupeChannels([game, desktop])
  // 权重高的后到也要留下：3-gram 的 Jaccard 是 4/6，过了 0.6 阈值。
  assert.deepEqual(kept, [desktop])
  assert.deepEqual(dropped, [{ line: game, duplicateOf: desktop, reason: 'cross-channel-duplicate' }])
})

test('equal weights keep the line that arrived first', () => {
  const first = { text: '不要回头', at: 1000, channel: 'game', weight: 0.5 }
  const second = { text: '不要回头了', at: 1100, channel: 'player', weight: 0.5 }
  const { kept, dropped } = dedupeChannels([first, second])
  assert.deepEqual(kept, [first])
  assert.deepEqual(dropped, [{ line: second, duplicateOf: first, reason: 'cross-channel-duplicate' }])
})

test('the same line outside the window is not a duplicate', () => {
  const game = { text: '门后面有什么东西', at: 1000, channel: 'game', weight: 1 }
  const desktop = { text: '门后面有什么东西！', at: 3000, channel: 'desktop', weight: 0.4 }
  assert.deepEqual(dedupeChannels([game, desktop]), { kept: [game, desktop], dropped: [] })
  // 窗口可以调小，200ms 内也算重复。
  const a = { text: '门后面有什么东西', at: 1000, channel: 'game', weight: 1 }
  const b = { text: '门后面有什么东西！', at: 1200, channel: 'desktop', weight: 0.4 }
  assert.deepEqual(dedupeChannels([a, b], { windowMs: 100 }), { kept: [a, b], dropped: [] })
})

test('a merely related line stays', () => {
  const a = { text: '今天天气真好', at: 1000, channel: 'game', weight: 1 }
  const b = { text: '今天天气很好', at: 1100, channel: 'desktop', weight: 0.4 }
  // Jaccard = 2/6，低于默认 0.6，所以不是重复。
  assert.deepEqual(dedupeChannels([a, b]), { kept: [a, b], dropped: [] })
})

test('short lines neither merge nor drop anything', () => {
  const lines = [
    { text: '好！', at: 1000, channel: 'game', weight: 1 },
    { text: '好', at: 1100, channel: 'desktop', weight: 0.4 },
  ]
  assert.deepEqual(dedupeChannels(lines), { kept: lines, dropped: [] })
})

test('empty input yields an empty dedupe result', () => {
  assert.deepEqual(dedupeChannels([]), { kept: [], dropped: [] })
  assert.deepEqual(dedupeChannels(undefined), { kept: [], dropped: [] })
})

test('channels have Chinese labels and unknown names pass through', () => {
  assert.equal(channelLabel('game'), '游戏')
  assert.equal(channelLabel('desktop'), '桌面')
  assert.equal(channelLabel('player'), '玩家')
  assert.equal(channelLabel('speaker'), 'speaker')
})

test('the log summary marks every channel in one line', () => {
  assert.equal(summarizeChannels(normalizeChannels([]).channels), 'game✓ desktop✓ player✗')
  assert.equal(summarizeChannels([{ channel: 'game', enabled: false }]), 'game✗')
  assert.equal(summarizeChannels([]), '')
})

test('without a virtual cable the game channel degrades to the desktop loopback', () => {
  const routing = resolveRouting({
    channels: [{ channel: 'game', source: 'loopback', enabled: true }, { channel: 'desktop', source: 'loopback', enabled: true }],
    deviceNames: ['Speakers (Realtek)', 'Microphone (USB)'],
  })
  const game = routing.channels.find((entry) => entry.channel === 'game')
  assert.equal(game.route, 'alias(desktop)')
  assert.equal(game.source, 'loopback')
  assert.deepEqual(routing.warnings, ['game-alias-desktop'])
  assert.match(describeRouting(routing), /游戏=loopback\(降级\)/)
})

test('a virtual cable is picked up and named in the status line', () => {
  const routing = resolveRouting({
    channels: [{ channel: 'game', source: 'loopback', enabled: true }, { channel: 'desktop', source: 'loopback', enabled: true }],
    deviceNames: ['CABLE Input (VB-Audio Virtual Cable)', 'Speakers (Realtek)'],
  })
  const game = routing.channels.find((entry) => entry.channel === 'game')
  assert.equal(game.route, 'virtual')
  assert.match(game.source, /^device:CABLE Input/)
  assert.deepEqual(routing.warnings, [])
  assert.match(describeRouting(routing), /游戏=device:CABLE Input/)
})

test('routing never changes the non-game channels', () => {
  const desktop = { channel: 'desktop', source: 'loopback', enabled: true, weight: 0.4 }
  const routing = resolveRouting({ channels: [desktop], deviceNames: ['CABLE Input'] })
  assert.deepEqual(routing.channels[0], desktop)
  assert.equal(describeRouting({}), '')
})

test('cross-channel duplicate matching tolerates a small clock skew', () => {
  const base = { text: '钥匙在门后面', channel: 'game', weight: 1 }
  // 1.6 s apart: outside the 1.5 s window, but inside it once the skew is added.
  const outside = dedupeChannels([{ ...base, at: 0 }, { ...base, channel: 'desktop', weight: 0.4, at: 1600 }], { clockSkewMs: 0 })
  assert.equal(outside.dropped.length, 0)
  const inside = dedupeChannels([{ ...base, at: 0 }, { ...base, channel: 'desktop', weight: 0.4, at: 1600 }], { clockSkewMs: 150 })
  assert.equal(inside.dropped.length, 1)
  assert.equal(inside.dropped[0].line.channel, 'desktop')
})

test('the multi-channel start body only carries enabled channels', () => {
  const payload = channelStartPayload({
    channels: [
      { channel: 'game', source: 'loopback', enabled: true },
      { channel: 'desktop', source: 'loopback', enabled: true },
      { channel: 'player', source: 'default', enabled: false },
    ],
  })
  assert.deepEqual(payload.channels.map((entry) => entry.channel), ['game', 'desktop'])
  assert.deepEqual(payload.channels[1], { channel: 'desktop', source: 'loopback', enabled: true })
  assert.deepEqual(channelStartPayload({}).channels, [])
  assert.deepEqual(channelStartPayload().channels, [])
})
