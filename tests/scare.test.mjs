/**
 * Scare suppression: silent for the window, normal again after it.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { isScareMuted, isScareSound, noteScare, tensionFromAudio } from '../lib/scare.js'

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
