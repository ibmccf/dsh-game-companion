/**
 * Wiring for the 2026-12-08 wake-rework batch. These are static assertions on the
 * Host and the settings page, the same shape the other *-wiring tests use: the
 * behaviour tests live in text-wake-tiered / echo-clause.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const host = read('index.js')
const page = read('client/client.js')

const HOST_KEYS = [
  'textWakeQuestionScore', 'textWakeSurpriseScore', 'textWakeSelfAskScore',
  'textWakeUrgentBypass', 'textWakeUrgentMinGapSec', 'textWakeUrgentMinScore',
  'echoSplitSentences', 'echoMinClauseLength', 'echoMinClauseSimilarity',
  'flashWakeEnabled', 'flashWakeGapSec', 'flashWakeMaxPer10Min',
  'scareWakeEnabled', 'scareWakeFallbackSec',
]

test('every new knob exists on the Host schema', () => {
  for (const key of HOST_KEYS) {
    assert.match(host, new RegExp(key + ': z\\.'), key + ' missing from the schema')
  }
})

test('every new knob is saved, defaulted and clamped by the settings page', () => {
  for (const key of HOST_KEYS) {
    assert.ok(page.includes("'" + key + "'"), key + ' missing from FIELDS')
    assert.ok(page.includes('next.' + key), key + ' missing from the page defaults')
    assert.ok(page.includes("'" + key + "'"), key + ' missing from the clamp table')
  }
})

test('the urgent beats bypass the static and shared gaps but keep the caps', () => {
  assert.match(host, /const urgent = textWakeUrgentBypass\(\) && fresh\.some/)
  assert.match(host, /if \(!boundary && !urgent\) \{/)
  assert.match(host, /if \(!urgent && puzzleShareQuota\(\)/)
  // The per-10-minute cap must still apply to an urgent wake.
  assert.match(host, /const cap = textWakeMaxPer10Min\(\)/)
})

test('an unconfirmed flash gets its own wake instead of only a candidate record', () => {
  assert.match(host, /if \(reason === 'flash' && decision\.reason === 'visual-only'\) void flashWake\(at, decision\)/)
  assert.match(host, /async function flashWake\(at, decision\)/)
  // It must never write the mute window: that belongs to a confirmed scare.
  const body = host.slice(host.indexOf('async function flashWake'))
  const end = body.indexOf('function scareTagAllowed')
  assert.ok(!/noteScare\(/.test(body.slice(0, end)), 'flashWake must not mute the companion')
})

test('a confirmed scare asks the model first and keeps the canned line as fallback', () => {
  assert.match(host, /if \(scareWakeEnabled\(\) && !shadowMode\(\)\)/)
  assert.match(host, /buildScareWakeText\(\{ trigger, soundTags/)
  assert.match(host, /async function deliverCannedScareReaction/)
  assert.match(host, /'fallback-sent'/)
})

test('the echo filter receives the page-tuned clause options', () => {
  assert.match(host, /selfSaid\.matches\(text, at, \{ source, clause: echoClauseOptions\(\) \}\)/)
  assert.match(host, /isSelfEcho\(text, \[watcher\.petLastText, \.\.\.watcher\.recentBanter\], echoClauseOptions\(\)\)/)
})
