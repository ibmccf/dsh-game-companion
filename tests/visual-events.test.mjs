/** Shadow-only candidates for no-dialogue visual moments. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createVisualEvents } from '../lib/visual-events.js'

test('a room change with no recent dialogue is a candidate', () => {
  const events = createVisualEvents({ quietMs: 5000 })
  events.noteDialogue(1000)
  assert.equal(events.observe({ type: 'room', detail: '书房', at: 4000 }).candidate, false)
  assert.equal(events.observe({ type: 'room', detail: '书房', at: 8000 }).candidate, true)
})

test('dialogue keeps the picture from being the only channel', () => {
  const events = createVisualEvents({ quietMs: 5000 })
  events.noteDialogue(10_000)
  const result = events.observe({ type: 'scene', detail: 'menu', at: 12_000 })
  assert.equal(result.candidate, false)
  assert.equal(result.reason, 'dialogue-recent')
})

test('the same screen is one candidate, not one per OCR pass', () => {
  const events = createVisualEvents({ quietMs: 1000, dedupeMs: 5000 })
  assert.equal(events.observe({ type: 'segment', detail: 'ending', at: 10_000 }).candidate, true)
  assert.equal(events.observe({ type: 'segment', detail: 'ending', at: 13_000 }).candidate, false)
  assert.equal(events.observe({ type: 'segment', detail: 'ending', at: 16_000 }).candidate, true)
})

test('reset clears both the quiet clock and the dedupe table', () => {
  const events = createVisualEvents({ quietMs: 0 })
  assert.equal(events.observe({ type: 'room', detail: '走廊', at: 10_000 }).candidate, true)
  events.reset()
  assert.equal(events.observe({ type: 'room', detail: '走廊', at: 10_100 }).candidate, true)
})
