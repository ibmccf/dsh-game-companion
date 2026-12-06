/** Scare gate: a visual flash is a candidate, never a confirmed scare by itself. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createScareGate } from '../lib/scare-gate.js'

const FLASH = { kind: 'flash', sceneKind: 'narrative' }

test('a visual flash alone stays insufficient and cannot fire the tag', () => {
  const gate = createScareGate()
  const decision = gate.observe({ ...FLASH, at: 10_000 })
  assert.equal(decision.status, 'insufficient')
  assert.equal(decision.reason, 'visual-only')
  assert.equal(decision.confirmed, false)
  assert.equal(gate.tagAllowed(10_000), false)
})

test('verified audio plus a related frame can confirm', () => {
  const gate = createScareGate()
  const decision = gate.observe({
    ...FLASH,
    at: 20_000,
    trustedAudio: true,
    soundIsScare: true,
    hasFrame: true,
  })
  assert.equal(decision.status, 'confirmed')
  assert.equal(decision.confirmed, true)
  assert.equal(gate.tagAllowed(20_500), true)
})

test('verified audio without a related frame stays insufficient', () => {
  const gate = createScareGate()
  const decision = gate.observe({
    ...FLASH,
    at: 30_000,
    trustedAudio: true,
    speechIsScare: true,
    hasFrame: false,
  })
  assert.equal(decision.status, 'insufficient')
  assert.equal(decision.reason, 'audio-without-frame')
  assert.equal(gate.tagAllowed(30_000), false)
})

test('untrusted audio cannot confirm even with a frame', () => {
  const gate = createScareGate()
  const decision = gate.observe({
    ...FLASH,
    at: 40_000,
    trustedAudio: false,
    soundIsScare: true,
    hasFrame: true,
  })
  assert.equal(decision.status, 'insufficient')
  assert.equal(decision.reason, 'untrusted-audio')
})

test('menu, credits and external windows reject the candidate', () => {
  const gate = createScareGate()
  for (const sceneKind of ['menu', 'credits', 'external-ui']) {
    const decision = gate.observe({
      ...FLASH,
      at: 50_000,
      sceneKind,
      trustedAudio: true,
      soundIsScare: true,
      hasFrame: true,
    })
    assert.equal(decision.status, 'rejected', sceneKind)
    assert.equal(decision.reason, 'scene:' + sceneKind)
  }
  assert.equal(gate.tagAllowed(50_000), false)
})

test('a repeated signal is deduped, and only a confirmation refreshes freshness', () => {
  const gate = createScareGate({ dedupeMs: 6000, tagFreshMs: 1000 })
  assert.equal(gate.observe({ ...FLASH, at: 60_000 }).status, 'insufficient')
  assert.equal(gate.observe({ ...FLASH, at: 60_500 }).status, 'duplicate')
  const confirmed = gate.observe({ ...FLASH, at: 61_000, segmentSeq: 4, trustedAudio: true, soundIsScare: true, hasFrame: true })
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(gate.lastConfirmed().segmentSeq, 4)
  assert.equal(gate.tagAllowed(61_500, undefined, { segmentSeq: 4 }), true)
  assert.equal(gate.tagAllowed(61_500, undefined, { segmentSeq: 5 }), false)
  assert.equal(gate.tagAllowed(62_500, undefined, { segmentSeq: 4 }), false)
  gate.reset()
  assert.equal(gate.tagAllowed(61_500), false)
})
