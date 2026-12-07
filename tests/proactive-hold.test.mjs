/** The dialogue hold that keeps proactive chatter out of a conversation. */
import assert from 'node:assert/strict'
import test from 'node:test'

import { PROACTIVE_HOLD_MS, holdSeconds, holdsProactiveTurn } from '../lib/proactive-hold.js'

test('a line spoken a moment ago holds a proactive turn', () => {
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 12_000 }), true)
})

test('the hold releases once the dialogue pauses', () => {
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 10_000 + PROACTIVE_HOLD_MS + 1 }), false)
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 10_000 + PROACTIVE_HOLD_MS }), false)
})

test('a conversation in the window holds even without a usable stamp', () => {
  assert.equal(holdsProactiveTurn({ speechAt: 0, speechCount: 3, now: 50_000 }), true)
  assert.equal(holdsProactiveTurn({ speechAt: 0, speechCount: 0, now: 50_000 }), false)
})

test('a player question is never held', () => {
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 11_000, playerAsked: true }), false)
})

test('the hold is configurable and unusable numbers do not hold forever', () => {
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 13_000, holdMs: 5_000 }), true)
  assert.equal(holdsProactiveTurn({ speechAt: 10_000, now: 13_000, holdMs: 0 }), false)
  assert.equal(holdsProactiveTurn({ speechAt: 0, speechCount: 2, now: 13_000, holdMs: 0 }), false)
  assert.equal(holdsProactiveTurn({}), false)
})

test('holdSeconds reports a short number for the decision log', () => {
  assert.equal(holdSeconds(6_000), 6)
  assert.equal(holdSeconds(1_500), 1.5)
  assert.equal(holdSeconds(-4), 0)
})
