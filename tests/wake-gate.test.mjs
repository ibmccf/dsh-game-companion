/**
 * Wake-gate decisions, pinned as tests so the next debrief can replay them.
 *
 * Each case is a shape that actually happened on 2026-12-07 during
 * 《黑暗小红帽》: the missed ending card, the silent wrap-up, and the load
 * screen that was used as a wake reason fifteen times.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isEndingWakeFresh,
  isRepeatedScreenOnly,
  isSceneSuppressed,
  isWrapUpDue,
} from '../lib/wake-gate.js'
import { endingMarkerOf } from '../lib/ending-marker.js'

test('the 2026-12-07 ending sequence would now wake, and then wrap up', () => {
  // The card was read as three separate OCR lines, the last of them mangled.
  const readings = ['TRUE', 'END3', '「狼一+']
  const marker = readings.map((line) => endingMarkerOf(line)).find((hit) => hit !== null)
  assert.notEqual(marker, undefined)
  assert.equal(isEndingWakeFresh({ marker: marker.marker, lastEndingWakeAt: 0, now: 1_000 }), true)
  // A title screen is a menu: the old gate silenced it, the wrap-up outranks it.
  assert.equal(isSceneSuppressed({ sceneKind: 'menu', priority: false }), true)
  assert.equal(isSceneSuppressed({ sceneKind: 'menu', priority: true }), false)
  assert.equal(isWrapUpDue({ pending: true, sent: false }), true)
  // The load screen that used to wake the model fifteen times now stays quiet.
  assert.equal(isRepeatedScreenOnly({
    screenKey: '记录 3',
    lastWakeScreen: '记录 3',
    speechCount: 0,
    changeKind: 'partial',
  }), true)
})

test('an ending card outranks the reminder gap, once per window', () => {
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 0, now: 1000 }), true)
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 1000, now: 20_000 }), false)
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 1000, now: 60_000 }), true)
  assert.equal(isEndingWakeFresh({ marker: null, lastEndingWakeAt: 0, now: 1000 }), false)
})

test('a wrap-up wake is owed once per run', () => {
  assert.equal(isWrapUpDue({ pending: true, sent: false }), true)
  assert.equal(isWrapUpDue({ pending: true, sent: true }), false)
  assert.equal(isWrapUpDue({ pending: false, sent: false }), false)
})

test('scene gate: scare always wins, menu/credits yield to an ending', () => {
  assert.equal(isSceneSuppressed({ sceneKind: 'scare', priority: true }), true)
  assert.equal(isSceneSuppressed({ sceneKind: 'menu', priority: false }), true)
  assert.equal(isSceneSuppressed({ sceneKind: 'credits', priority: false }), true)
  assert.equal(isSceneSuppressed({ sceneKind: 'menu', priority: true }), false)
  assert.equal(isSceneSuppressed({ sceneKind: 'dialogue', priority: false }), false)
})

test('the same screen text alone is not a reason to wake', () => {
  const base = { screenKey: '记录 3', lastWakeScreen: '记录 3' }
  assert.equal(isRepeatedScreenOnly({ ...base, speechCount: 0, changeKind: 'partial' }), true)
  // A cut is a picture change: still worth a look.
  assert.equal(isRepeatedScreenOnly({ ...base, speechCount: 0, changeKind: 'cut' }), false)
  // New speech is new material.
  assert.equal(isRepeatedScreenOnly({ ...base, speechCount: 1, changeKind: 'partial' }), false)
  // Different text is news.
  assert.equal(isRepeatedScreenOnly({ ...base, screenKey: '记录 2', speechCount: 0, changeKind: 'partial' }), false)
  // Nothing on screen: the picture change alone decides, as before.
  assert.equal(isRepeatedScreenOnly({ ...base, screenKey: '', lastWakeScreen: '', speechCount: 0 }), false)
  // An ending or wrap-up is never demoted.
  assert.equal(isRepeatedScreenOnly({ ...base, speechCount: 0, changeKind: 'partial', priority: true }), false)
})
test('two different ending cards still earn their own wake', () => {
  // A bad end, then the true end seconds later: the second card names the run.
  assert.equal(isEndingWakeFresh({ marker: 'BAD END 2', lastEndingWakeAt: 1000, lastEndingMarker: 'BAD END 2', now: 5000 }), false)
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 1000, lastEndingMarker: 'BAD END 2', now: 5000 }), true)
  // A re-read of the same card inside the window stays quiet.
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 1000, lastEndingMarker: '', now: 2000 }), false)
  // Without a stored marker the old window rule still applies.
  assert.equal(isEndingWakeFresh({ marker: 'TRUE END 3', lastEndingWakeAt: 1000, now: 60_000 }), true)
})
