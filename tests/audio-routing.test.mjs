import assert from 'node:assert/strict'
import test from 'node:test'
import { allowedAsrChannels, channelStartPayload, describeRouting, normalizeChannels, resolveRouting } from '../lib/audio-channels.js'

const devices = {
  loopback: [{ index: 1, name: 'Speakers' }, { index: 3, name: 'CABLE Input [Loopback]' }],
  input: [{ index: 7, name: 'CABLE Output' }, { index: 9, name: 'Microphone' }],
}
const cable = { channel: 'game', source: '6', deviceName: 'CABLE Output', confirmed: true, enabled: true }
const desktop = { channel: 'desktop', source: 'loopback', enabled: true }
const player = { channel: 'player', source: 'default', enabled: true }
const plan = (rows, available = devices) => resolveRouting({ ...normalizeChannels(rows), devices: available })

test('single game source is rebound by name in the input list, not by stale index or loopback name', () => {
  const routing = plan([cable])
  assert.equal(routing.channels[0].isolated, true)
  assert.deepEqual(channelStartPayload(routing), { channels: [{ channel: 'game', source: '7', deviceName: 'CABLE Output', enabled: true }] })
})

test('a found cable is not used without explicit selection and confirmation', () => {
  for (const row of [{ ...cable, confirmed: false }, { ...cable, deviceName: '' }, { ...cable, source: 'loopback' }]) {
    const routing = plan([row, desktop, player])
    assert.match(describeRouting(routing), /游戏=未确认隔离/)
    assert.deepEqual(channelStartPayload(routing).channels.map((entry) => entry.channel), ['desktop', 'player'])
  }
})

test('missing or ambiguous game source leaves desktop and player usable', () => {
  for (const input of [[], [...devices.input, { index: 6, name: 'CABLE Output' }]]) {
    const routing = plan([cable, desktop, player], { ...devices, input })
    assert.equal(routing.channels[0].ready, false)
    assert.deepEqual(channelStartPayload(routing).channels.map((entry) => entry.channel), ['desktop', 'player'])
  }
})

test('game cannot be confirmed on the exact input also used for the player', () => {
  const routing = plan([cable, player], { ...devices, defaults: { input: 7 } })
  assert.deepEqual(routing.warnings, ['game-shares-microphone'])
  assert.deepEqual(channelStartPayload(routing).channels.map((row) => row.channel), ['player'])
})

test('legacy selector cannot open a mic as desktop or authorize remote ASR', () => {
  const numericMic = plan('input:9')
  assert.deepEqual(channelStartPayload(numericMic).channels, [])
  assert.deepEqual(channelStartPayload(plan('default')).channels, [])
  const fallback = plan('loopback')
  assert.deepEqual(allowedAsrChannels(fallback.channels), ['desktop'])
  assert.deepEqual(allowedAsrChannels(fallback.channels, { external: true }), [])
})

test('window audio never falls back to devices and waits for a verified live binding', () => {
  const rows = [{ channel: 'game', source: 'window', confirmed: true, enabled: true }, desktop]
  const config = { ...normalizeChannels(rows), devices }
  for (const [windowMode, windowHelper, reason] of [[false, true, 'window-mode-needed'],
    [true, false, 'window-helper-unavailable'], [true, true, 'window-target-pending']]) {
    const routing = resolveRouting({ ...config, windowMode, windowHelper })
    assert.equal(routing.channels[0].reason, reason)
    assert.equal(routing.channels[0].source, 'window')
    assert.deepEqual(channelStartPayload(routing).channels.map((row) => row.channel), ['desktop'])
  }
})

test('network ASR requires per-route authorization and a usable channel', () => {
  const routing = plan([{ ...cable, allowCloud: true }, desktop, { ...player, enabled: false, allowCloud: true }])
  assert.deepEqual(allowedAsrChannels(routing.channels), ['game', 'desktop'])
  assert.deepEqual(allowedAsrChannels(routing.channels, { external: true }), ['game'])
})
