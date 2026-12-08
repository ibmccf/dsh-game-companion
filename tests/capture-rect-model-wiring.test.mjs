/**
 * Structural wiring for the model-written captureRect.
 *
 * The rules themselves live in `lib/rect-fit.js` and are unit-tested there; this
 * file checks the parts that only exist in the plugin: the schema keys, the
 * `game_capture_rect` tool, the two writers staying out of each other's way,
 * the rollback hook, and the panel control.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

test('every crop knob is declared in the schema and settable at runtime', () => {
  for (const key of [
    'videoBoxSource',
    'captureRectModelMaxPer10Min',
    'captureRectModelMinIoU',
    'captureRectModelMinArea',
    'captureRectModelMaxArea',
    'captureRectModelAspectMin',
    'captureRectModelAspectMax',
    'captureRectModelHoldSec',
    'captureRectModelAllowClear',
    'captureRectModelHistory',
    'captureRectModelVerifySec',
  ]) {
    assert.match(source, new RegExp('^\\s*' + key + ': z\\.', 'm'), key + ' missing from the schema')
    assert.match(source, new RegExp('args\\.' + key), key + ' is not settable through game_config')
  }
})

test('the legacy autoVideoBox switch still resolves, and the new one wins', () => {
  assert.match(source, /const configured = String\(readOption\(config, 'videoBoxSource', ''\)\)/)
  assert.match(source, /return readOption\(config, 'autoVideoBox', false\) === true \? 'heuristic' : 'off'/)
  assert.match(source, /const autoVideoBox = \(\) => videoBoxSource\(\) === 'heuristic'/)
  assert.match(source, /const modelVideoBox = \(\) => videoBoxSource\(\) === 'model'/)
})

test('the crop is active in both modes and dead when the source is off', () => {
  assert.match(source, /if \(videoBoxSource\(\) === 'off' \|\| !box \|\| !size\?\.width/)
  // heuristic 在模型写完之后让位
  assert.match(source, /videoBoxState\.modelAt > 0 && Date\.now\(\) - videoBoxState\.modelAt < captureRectModelHoldSec\(\) \* 1000/)
})

test('the model tool exists with set/clear/read and refuses outside a wake', () => {
  assert.match(source, /name: 'game_capture_rect'/)
  assert.match(source, /enum: \['set', 'clear', 'read'\]/)
  assert.match(source, /reason: 'source-not-model'/)
  assert.match(source, /reason: 'no-recent-wake'/)
  assert.match(source, /function explainRectReject\(reason\)/)
})

test('a written box is verified against the next grid and rolled back', () => {
  assert.match(source, /function verifyModelBox\(cells, gw, gh\)/)
  assert.match(source, /action: 'model-revert'/)
  assert.match(source, /if \(videoBoxState\.pendingVerify !== null\) verifyModelBox\(cells, gw, gh\)/)
  // 找不到播放器不等于框错了
  assert.match(source, /if \(detected === null\) return/)
})

test('writes are budgeted, recorded and revertible', () => {
  assert.match(source, /videoBoxState\.modelWrites\.length >= captureRectModelMaxPer10Min\(\)/)
  assert.match(source, /action: 'model-set'/)
  assert.match(source, /while \(videoBoxState\.history\.length > captureRectModelHistorySize\(\)\) videoBoxState\.history\.shift\(\)/)
})

test('the wake prompt offers the crop only in model mode', () => {
  assert.match(source, /const cropHint = modelVideoBox\(\)/)
  assert.match(source, /salientHint \+ cropHint/)
})

test('changing the source clears the stale box', () => {
  assert.match(source, /if \(changed\.includes\('videoBoxSource'\) \|\| changed\.includes\('autoVideoBox'\)\) resetVideoBox\(\)/)
})

test('the panel offers the three sources and the model knobs', () => {
  for (const value of ['off', 'heuristic', 'model']) {
    assert.match(client, new RegExp("\\['" + value + "',"))
  }
  assert.match(client, /captureRectModelMaxPer10Min/)
  assert.match(client, /captureRectModelAllowClear/)
  assert.match(client, /'videoBoxSource'/)
})
