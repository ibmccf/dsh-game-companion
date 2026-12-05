/**
 * Scare suppression: silent for the window, normal again after it.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SCARE_REACTION_DELAY_MS,
  SCARE_REACTION_GAP_MS,
  isScareMuted,
  isScareSound,
  isScareVoice,
  noteScare,
  pickScareReactionLine,
  scareReactionAllowed,
  tensionFromAudio,
} from '../lib/scare.js'

test('a scare mutes the companion for the configured window', () => {
  const state = {}
  noteScare(state, 1_000, { sec: 6, reason: 'flash' })
  assert.equal(isScareMuted(state, 1_500), true)
  assert.equal(isScareMuted(state, 7_000), false)
  assert.equal(state.scareReason, 'flash')
})

test('sec=0 disables the window instead of muting forever', () => {
  const state = {}
  noteScare(state, 1_000, { sec: 0 })
  assert.equal(isScareMuted(state, 1_500), false)
})

test('a missing state is never muted', () => {
  assert.equal(isScareMuted(null, 1_000), false)
  assert.equal(isScareMuted(undefined, 1_000), false)
})

test('scare-related sound names are recognised', () => {
  assert.equal(isScareSound('Scream'), true)
  assert.equal(isScareSound('Glass/Shatter'), true)
  assert.equal(isScareSound(['Alarm', 'Bang']), true)
  assert.equal(isScareSound('Footsteps'), false)
  assert.equal(isScareSound(''), false)
})

test('tension rises with shouted style and scare sounds', () => {
  const calm = tensionFromAudio({ style: 'calm', emotion: 'neutral' })
  const shout = tensionFromAudio({ style: 'shout' })
  const scared = tensionFromAudio({ emotion: 'fearful' })
  const bang = tensionFromAudio({ soundTags: 'Bang' })
  assert.ok(calm < 0.5)
  assert.ok(shout > 0.8)
  assert.ok(scared > calm)
  assert.ok(bang >= shout)
  for (const value of [calm, shout, scared, bang]) {
    assert.ok(value >= 0 && value <= 1)
  }
})

test('scare reactions are opt-in and respect the cooldown', () => {
  assert.deepEqual(scareReactionAllowed({ enabled: false, now: 1_000 }), {
    allowed: false,
    reason: 'disabled',
    delayMs: 0,
  })
  const first = scareReactionAllowed({ enabled: true, now: 1_000, lastAt: 0 })
  assert.equal(first.allowed, true)
  assert.equal(first.delayMs, SCARE_REACTION_DELAY_MS)
  assert.equal(scareReactionAllowed({ enabled: true, now: 2_000, lastAt: 1_000 }).reason, 'cooldown')
  assert.equal(scareReactionAllowed({ enabled: true, now: 1_000 + SCARE_REACTION_GAP_MS, lastAt: 1_000 }).allowed, true)
  assert.equal(scareReactionAllowed({ enabled: true, now: 2_000, pending: true }).reason, 'pending')
})

test('scare reaction lines are short, varied and avoid the current bubble', () => {
  const first = pickScareReactionLine('flash', 0)
  const second = pickScareReactionLine('flash', 1)
  assert.notEqual(first, second)
  assert.equal(pickScareReactionLine('flash', 0, first), second)
  for (const reason of ['flash', 'sound', 'unknown']) {
    for (let index = 0; index < 6; index += 1) {
      const line = pickScareReactionLine(reason, index)
      assert.ok(line.length >= 8 && line.length <= 20, line)
      assert.doesNotMatch(line, /答案|密码|\d{3,}/)
    }
  }
})

test('shouted or panicked speech can trigger a scare', () => {
  assert.equal(isScareVoice({ style: 'shout' }), true)
  assert.equal(isScareVoice({ style: 'scream' }), true)
  assert.equal(isScareVoice({ emotion: 'fear', soundTags: 'Heartbeat' }), true)
  assert.equal(isScareVoice({ style: 'calm', emotion: 'neutral', soundTags: 'speech' }), false)
})
