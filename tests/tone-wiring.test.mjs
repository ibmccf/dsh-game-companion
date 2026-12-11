/**
 * 人味后处理的结构性接线。
 *
 * 纯规则由 tone.test.mjs 覆盖；这里只盯三件事：开关真的接在气泡出口上、
 * 只在 🐟 正文上生效、并且在拆条/限长之前跑（否则加字会被截断吃掉）。
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')
const client = read('client/client.js')
const patch = read('cordis.patch.yml')

test('the tone module is wired into the bubble exit, not the wake path', () => {
  assert.match(source, /import \{ toneLine \} from '\.\/lib\/tone\.js'/)
  assert.match(source, /const toneEnabled = \(\) => readOption\(config, 'toneEnabled', false\) === true/)
  assert.match(source, /toneLine\(value, \{ strength: toneStrength\(\)/)
})

test('only a 🐟 body is toned: puzzle lines, facts, scares and serious scenes skip it', () => {
  const guard = source.match(/if \(toneEnabled\(\)[\s\S]{0,320}?\) \{/)
  assert.ok(guard, 'the guard block exists')
  assert.match(guard[0], /replyMarker === 'fish'/)
  assert.match(guard[0], /receipt\.kind !== 'fact'/)
  assert.match(guard[0], /!isScareMutedNow\(\)/)
  assert.match(guard[0], /currentScene\(\) === 'dialogue'/)
  assert.match(guard[0], /classifyScene\(\{ text: value/)
})

test('tone runs before the bubble is split and shaped', () => {
  const toneAt = source.indexOf('toneLine(value, {')
  // 拆条起点：petDelegateToPet 打开时 splitMax 被压成 0，起点仍然是同一个常量。
  const splitAt = source.indexOf('const splitMax = delegate ? 0 : petSplitSegments()')
  const shapeAt = source.indexOf('shapeForPet(value, petLimit)')
  assert.ok(toneAt > 0 && splitAt > toneAt && shapeAt > splitAt, 'tone → split → shape')
})

test('every rewrite is recorded, so a debrief can see what the layer did', () => {
  assert.match(source, /kind: 'tone', beatId: receipt\.beatId \|\| '', chars: value\.length, added:/)
})

test('every setting row is reachable from the page directory (and so actually renders)', () => {
  // renderGroup() only renders labels listed in `pages`; a row missing there exists in
  // the Host config but is invisible in the UI. That was the tone switch's first bug.
  const labels = [...client.matchAll(/h\(Row, \{\s*(?:fieldId: '([^']+)',\s*)?label: '([^']+)'/g)]
    .map((match) => match[1] || match[2])
  const pages = client.slice(client.indexOf('const pages = {'), client.indexOf('const searchHints'))
  const missing = [...new Set(labels)].filter(label => !pages.includes(label))
  assert.deepEqual(missing, [], 'rows absent from the page directory never render')
  for (const label of ['人味（实验）', '掰多少']) assert.ok(pages.includes(label), label + ' 在目录里')
})

test('config, tool and page carry the switch with an off default', () => {
  for (const key of ['toneEnabled', 'toneStrength', 'toneGuardSpans', 'toneGuardSerious']) {
    assert.match(source, new RegExp(key + ': z\\.'), 'schema ' + key)
    assert.match(source, new RegExp('args\\.' + key), 'game_config ' + key)
    assert.match(source, new RegExp('(?:\\.\\.\\.|\\s)' + key + ':', 's'), 'snapshot ' + key)
    assert.match(client, new RegExp("'" + key + "'"), 'client field ' + key)
  }
  assert.match(source, /toneEnabled: z\.boolean\(\)\.default\(false\)/)
  assert.match(source, /toneStrength: z\.string\(\)\.default\('light'\)/)
  assert.match(source, /toneGuardSpans: z\.boolean\(\)\.default\(true\)/)
  assert.match(source, /toneGuardSerious: z\.boolean\(\)\.default\(true\)/)
  assert.match(patch, /toneEnabled: false/)
  assert.match(patch, /toneStrength: light/)
  assert.match(patch, /toneGuardSpans: true/)
  assert.match(patch, /toneGuardSerious: true/)
  assert.match(client, /给气泡加一点人味/)
  // 两个新开关真的接到 toneLine 上，而不是只存在于配置里。
  assert.match(source, /toneLine\(value, \{ strength: toneStrength\(\), seed: seedFromBeat\([\s\S]{0,160}?guardSpans: toneGuardSpans\(\), guardSerious: toneGuardSerious\(\) \}\)/)
  assert.match(source, /const toneGuardSpans = \(\) => readOption\(config, 'toneGuardSpans', true\) !== false/)
  assert.match(source, /const toneGuardSerious = \(\) => readOption\(config, 'toneGuardSerious', true\) !== false/)
})
