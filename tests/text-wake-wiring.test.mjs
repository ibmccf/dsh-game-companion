/**
 * Structural wiring for the text/line wake channel.
 *
 * The pure rules are covered by text-wake.test.mjs; this file reads the plugin
 * source because the risk here is that the channel silently loses a hook (or a
 * config field stops being copied) and the regression only shows up as "the
 * companion went quiet during the confession again".
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')
const overlay = read('lib/overlay.js')
const client = read('client/client.js')
const wgc = read('lib/wgc-agent.js')

test('all three already-captured text sources feed the channel', () => {
  assert.match(source, /noteTextForWake\(text, at, 'ocr'/)
  assert.match(source, /noteTextForWake\(text, at, 'clue'/)
  assert.match(source, /noteTextForWake\(text, at, 'asr'/)
  assert.match(source, /function noteTextForWake\(/)
  assert.match(source, /async function evaluateTextWakes\(/)
})

test('the channel stays additive: picture wake is untouched', () => {
  // The historical wake still sends through the same call, and the new channel
  // has its own function; there is no rewrite of maybeNotify's body.
  assert.match(source, /await sendNotice\(text, \{ withImage: true, textWithImage, token, beatId, sourceAt: info\.sampledAt, framePath: info\.frame \}\)/)
  assert.match(source, /kind: 'text-wake'/)
  assert.match(source, /requestNotice\(\{\n        kind: 'text-wake'/)
})

test('config fields are declared, read, settable and reported', () => {
  for (const field of ['textWakeEnabled', 'textWakeMinScore', 'textWakeGapSec', 'textWakeMaxPer10Min', 'textWakeKinds', 'textWakeStaticSec', 'textWakeDedupeSec', 'textWakeShadow']) {
    assert.match(source, new RegExp(field + ': z\\.'), 'schema field ' + field)
    assert.match(source, new RegExp('args\\.' + field), 'set argument ' + field)
  }
  assert.match(source, /const textWakeEnabled = \(\) => readOption\(config, 'textWakeEnabled', true\) !== false/)
  assert.match(source, /文本唤醒 \$\{value\.values\?\.textWakeEnabled/)
})

test('the overlay exposes a separate policy and the ladder knows the kind', () => {
  assert.match(overlay, /export function textWakeAllowed\(/)
  assert.match(overlay, /'text-wake': 'wake'/)
  assert.match(source, /textWakeAllowed,/)
})

test('busy sessions merge instead of dropping', () => {
  assert.match(source, /function queueBusyNotice\(/)
  assert.match(source, /async function flushBusyNotice\(/)
  assert.match(source, /queueBusyNotice\(text, options\)/)
  assert.match(source, /kind: 'wake-merge'/)
  assert.match(source, /wake-merge-sent/)
  assert.match(source, /刚才还提到/)
})

test('the long baseline is published by WGC and consumed by the sampler', () => {
  assert.match(wgc, /frame\.longDiff = round4\(drift\.ratio\)/)
  assert.match(wgc, /frame\.longRows = drift\.rows/)
  assert.match(source, /function driftChangeOf\(frame, threshold\)/)
  assert.match(source, /const drift = changeDrift\(\) && !boxChanged && frame\.diff < threshold \? driftChangeOf\(frame, threshold\) : null/)
  assert.match(source, /label = info\.drift === true/)
})

test('the configuration page shows the switch under the proactive wake section', () => {
  assert.match(client, /'textWakeEnabled'/)
  assert.match(client, /台词\/线索也提醒/)
  assert.match(client, /画面不动、台词有信息也叫醒我/)
  // It must sit inside the autoNotify block, before the context rows.
  const section = client.indexOf("label: '变化时主动提醒'")
  const switchAt = client.indexOf('台词/线索也提醒')
  const later = client.indexOf("label: '唤醒时附带画面'")
  assert.ok(section > 0 && switchAt > section && later > switchAt, 'switch placement')
})

test('the replay tool is shipped next to the tests', () => {
  const replay = read('tools/replay-text-wake.mjs')
  assert.match(replay, /scoreTextWake\(/)
  assert.match(replay, /composeTextWake\(/)
})
