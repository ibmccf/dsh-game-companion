import assert from 'node:assert/strict'
import test from 'node:test'
import { channelStartPayload, describeRouting, resolveRouting } from '../lib/audio-channels.js'

const plan = {
  channels: [
    { channel: 'game', source: 'loopback', enabled: true, weight: 1 },
    { channel: 'desktop', source: 'loopback', enabled: true, weight: 0.4 },
    { channel: 'player', source: 'default', enabled: false, weight: 0.8 },
  ],
}

test('a virtual cable takes the game channel and carries its device index', () => {
  const routing = resolveRouting({
    channels: plan.channels,
    deviceNames: [{ index: 7, name: 'CABLE Output (VB-Audio Virtual Cable)' }, { index: 1, name: 'Speakers' }],
  })
  const game = routing.channels.find((entry) => entry.channel === 'game')
  assert.equal(game.route, 'virtual')
  assert.equal(game.source, 'device:CABLE Output (VB-Audio Virtual Cable)')
  assert.equal(game.deviceIndex, 7)
  assert.deepEqual(routing.warnings, [])
  // The sidecar opens devices by index, so the start payload must not send a label.
  const payload = channelStartPayload(routing)
  assert.equal(payload.channels.find((entry) => entry.channel === 'game').source, '7')
})

test('without a virtual cable the game channel is reported as degraded, not failed', () => {
  const routing = resolveRouting({ channels: plan.channels, deviceNames: [{ index: 1, name: 'Speakers' }] })
  const game = routing.channels.find((entry) => entry.channel === 'game')
  assert.equal(game.route, 'alias(desktop)')
  assert.deepEqual(routing.warnings, ['game-alias-desktop'])
  assert.equal(game.deviceIndex, undefined)
  assert.match(describeRouting(routing), /游戏=loopback\(降级\)/)
})

test('plain device names still work for older callers', () => {
  const routing = resolveRouting({ channels: plan.channels, deviceNames: ['VoiceMeeter Input'] })
  const game = routing.channels.find((entry) => entry.channel === 'game')
  assert.equal(game.route, 'virtual')
  assert.equal(game.deviceIndex, undefined)
  assert.deepEqual(routing.virtualDevices, ['VoiceMeeter Input'])
})

test('disabled channels are never started and other channels are untouched', () => {
  const routing = resolveRouting({ channels: plan.channels, deviceNames: [] })
  const payload = channelStartPayload(routing)
  assert.deepEqual(payload.channels.map((entry) => entry.channel), ['game', 'desktop'])
  const desktop = routing.channels.find((entry) => entry.channel === 'desktop')
  assert.equal(desktop.source, 'loopback')
  assert.equal(desktop.route, undefined)
})
