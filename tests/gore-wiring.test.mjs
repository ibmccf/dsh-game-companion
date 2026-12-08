/**
 * Structural wiring for the VLM salient wake, the ambient pass and the
 * gore/flash fast channel.
 *
 * The behaviour lives in `lib/gore-watch.js` and is unit-tested there; these
 * checks exist because every one of these knobs is invisible until it fires, so
 * a missing call site would look exactly like "the feature is off".
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

test('every new knob is declared in the config schema', () => {
  for (const key of [
    'visionSalient',
    'visionSalientMaxPer10Min',
    'visionSalientGapSec',
    'visionSalientHoldSec',
    'visionAmbient',
    'visionAmbientSec',
    'visionAmbientAfterWakeSec',
    'visionAmbientMaxPer10Min',
    'goreFastChannel',
  ]) {
    assert.match(source, new RegExp('^\\s*' + key + ': z\\.', 'm'), key + ' missing from the schema')
  }
})

test('every new knob is settable through game_config', () => {
  for (const key of ['visionSalient', 'visionAmbient', 'goreFastChannel']) {
    assert.match(source, new RegExp('typeof args\\.' + key + " === 'boolean'"), key + ' not settable')
  }
  assert.match(source, /patch\.visionSalientHoldSec = Math\.round\(numberOption\(args\.visionSalientHoldSec/)
})

test('the ordinary picture wake goes through the hold, not straight to maybeNotify', () => {
  assert.match(source, /function scheduleChangeWake\(info\)/)
  assert.match(source, /shouldWakeWithCriteria\(change\)\) scheduleChangeWake\(/)
  assert.match(source, /kind: 'wake-hold'/)
  // 主动唤醒这一帧被取消，而不是再补一遍
  assert.match(source, /watcher\.salientSaidFrame === framePath\) return/)
})

test('a salient wake outranks the cadence and suppresses the ordinary one', () => {
  assert.match(source, /const salient = info && typeof info\.salient === 'object'/)
  assert.match(source, /reason: 'salient-hold'/)
  assert.match(source, /const priority = endingFresh \|\| wrapUp \|\| salient !== null/)
  assert.match(source, /【小VLM主动】画面主体被破坏/)
})

test('the fast channel saves evidence but never wakes by itself', () => {
  assert.match(source, /if \(!boxChanged && goreFastChannel\(\) && typeof frame\.density === 'string'\)/)
  assert.match(source, /detach\(saveGoreEvidence\(/)
  // 存帧函数里没有 maybeNotify：快通道的承诺就是不叫醒
  const start = source.indexOf('async function saveGoreEvidence')
  const end = source.indexOf('async function onAgentFrame')
  const body = source.slice(start, end)
  assert.ok(start > 0 && end > start)
  assert.ok(!/maybeNotify\(/.test(body), 'the fast channel must not wake the model')
  assert.match(body, /analyzeSalience\(/)
})

test('the ambient pass has its own loop and respects the after-wake quiet window', () => {
  assert.match(source, /function startAmbientLoop\(\)/)
  assert.match(source, /ambientTimer = setInterval/)
  assert.match(source, /watcher\.lastImageWakeAt < ambientAfterWakeMs\(\)/)
  assert.match(source, /stopAmbientLoop\(\)/)
  // 配置改了要按新间隔重建（定义一处、停止一处、重建一处以上）
  assert.ok((source.match(/startAmbientLoop\(\)/g) || []).length >= 2, 'ambient loop is never restarted')
})

test('the client panel exposes the three switches', () => {
  for (const key of ['visionSalient', 'visionAmbient', 'goreFastChannel']) {
    assert.match(client, new RegExp("update\\('" + key + "'"), key + ' has no control')
    assert.match(client, new RegExp("'" + key + "'"), key + ' not in FIELDS')
  }
})

test('every new row is registered in the page directory', () => {
  // 表单里渲染的行是从 pages[].group().labels 里过滤出来的：一个没登记的行
  // 有控件也不会出现在页面上（这正是第一版漏掉的地方）。
  for (const label of ['小 VLM 主动唤醒', '小 VLM 巡场', '血腥/闪光快通道']) {
    assert.match(client, new RegExp(`h\\(Row, \\{ label: '${label.replace('/', '\\/')}'`), label + ' has no row')
    const registered = new RegExp('group\\([^)]*' + label.replace('/', '\\/'))
    assert.match(client, registered, label + ' is not listed in any group()')
  }
})

test('every one of the six numbers carries a visible label', () => {
  // 只有 aria-label 的话，屏幕上就是三个没有说明的输入框（第一版就是这样）。
  for (const label of [
    '每 10 分钟最多叫几次',
    '两次之间至少间隔（秒）',
    '叫过之后压住普通唤醒（秒）',
    '每隔多久看一次（秒）',
    '刚唤醒过后安静（秒）',
    '每 10 分钟最多看几次',
  ]) {
    assert.ok(client.includes(`'${label}'`), label + ' has no visible label')
  }
  assert.ok(!client.includes("'aria-label': '主动唤醒每 10 分钟上限'"), 'the unlabelled input came back')
})

test('the analysis budget follows the channel that is actually on', () => {
  assert.match(source, /const analysisCap = visionAmbient\(\) \? ambientMaxPer10Min\(\) : salientMaxPer10Min\(\)/)
})
