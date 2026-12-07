/**
 * The tag mood table must stay the six tags the pet whitelist accepts, and a
 * playback receipt must never claim more than the app reported.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { EMOTIONS, emotionFromReceipt, receiptSummary, tagToEmotion } from '../lib/pet-emotion.js'

const here = dirname(fileURLToPath(import.meta.url))
import { TAG_ANIMATIONS } from '../lib/pet-tag.js'

test('the table holds exactly the six tags the pet whitelist accepts', () => {
  assert.deepEqual(Object.keys(EMOTIONS).sort(), Object.keys(TAG_ANIMATIONS).sort())
  assert.equal(Object.keys(EMOTIONS).length, 6)
  assert.ok(Object.isFrozen(EMOTIONS), 'the shared table must not be writable')
})

test('every row keeps its dsh-pet animation and an emotion the app accepts', () => {
  // pet-backend does not export its enum, so read the line that defines it: a
  // value invented here would make the app silently fall back to neutral.
  const backend = readFileSync(new URL('../lib/pet-backend.js', import.meta.url), 'utf8')
  const match = /const allowed = \[([\s\S]*?)\]/.exec(backend)
  assert.ok(match, 'standaloneEmotion still declares its allowed emotions')
  const allowed = new Set([...match[1].matchAll(/'([^']+)'/g)].map((part) => part[1]))
  assert.ok(allowed.size >= 6, 'the app enum should still be readable')
  for (const [tag, row] of Object.entries(EMOTIONS)) {
    assert.equal(row.dshPet, TAG_ANIMATIONS[tag], tag + ' keeps the whitelisted animation')
    assert.ok(allowed.has(row.standalone), tag + ' → ' + row.standalone + ' is not an app emotion')
    assert.equal(typeof row.label, 'string')
    assert.ok(row.label.trim().length > 0, tag + ' needs a human label')
  }
})

test('tagToEmotion returns both backend names for a tag', () => {
  // B1 added expression/label to the row, so the contract is per-key now: the
  // three fields that already existed must keep their exact values.
  const expected = {
    吓: { standalone: 'surprised', dshPet: '被吓一跳' },
    困: { standalone: 'calm', dshPet: '哈欠连天' },
    吃: { standalone: 'happy', dshPet: '吃白饭' },
    乐: { standalone: 'happy', dshPet: '悠闲哼歌' },
    尬: { standalone: 'puzzled', dshPet: '女仆屈膝礼仪' },
    疑: { standalone: 'curious', dshPet: '东张西望' },
  }
  for (const tag of Object.keys(expected)) {
    const row = tagToEmotion(tag)
    assert.equal(row.tag, tag)
    assert.equal(row.standalone, expected[tag].standalone)
    assert.equal(row.dshPet, expected[tag].dshPet)
  }
})

test('an unknown or malformed tag is null, never a guess', () => {
  for (const tag of ['笑', '开心', '', '吓 ', 'toString', 'constructor', '__proto__', undefined, null, 0, true, {}, []]) {
    assert.equal(tagToEmotion(tag), null, 'tag=' + String(tag))
  }
})

test('a returned row is a copy, not the shared entry', () => {
  const row = tagToEmotion('吓')
  row.standalone = 'sad'
  assert.equal(EMOTIONS['吓'].standalone, 'surprised')
  assert.equal(tagToEmotion('吓').standalone, 'surprised')
})

test('a receipt resolves to the last moment the app confirmed', () => {
  assert.deepEqual(emotionFromReceipt(), { state: 'pending', inconsistent: false })
  assert.deepEqual(emotionFromReceipt({}), { state: 'silent', inconsistent: false })
  assert.deepEqual(emotionFromReceipt({ bubbleShown: false }), { state: 'silent', inconsistent: false })
  assert.deepEqual(emotionFromReceipt({ bubbleShown: true }), { state: 'shown', inconsistent: false })
  assert.deepEqual(emotionFromReceipt({ bubbleShown: true, speechStarted: true }), { state: 'speaking', inconsistent: false })
  assert.deepEqual(
    emotionFromReceipt({ bubbleShown: true, speechStarted: true, speechEnded: true }),
    { state: 'done', inconsistent: false },
  )
})

test('a delivery-probe timestamp counts as observed; 0 and strings do not', () => {
  assert.deepEqual(emotionFromReceipt({ bubbleShown: 1111 }), { state: 'shown', inconsistent: false })
  assert.deepEqual(
    emotionFromReceipt({ bubbleShown: 1111, speechStarted: 2222, speechEnded: 3333 }),
    { state: 'done', inconsistent: false },
  )
  assert.equal(emotionFromReceipt({ bubbleShown: 0 }).state, 'silent')
  assert.equal(emotionFromReceipt({ bubbleShown: 'true' }).state, 'silent', 'a string is not evidence')
})

test('speech ended without a recorded start is still done, and flagged', () => {
  assert.deepEqual(emotionFromReceipt({ bubbleShown: true, speechEnded: true }), { state: 'done', inconsistent: true })
  assert.deepEqual(emotionFromReceipt({ speechEnded: true }), { state: 'done', inconsistent: true })
  assert.equal(emotionFromReceipt({ bubbleShown: true, speechStarted: true, speechEnded: true }).inconsistent, false)
  assert.equal(emotionFromReceipt({ bubbleShown: true, speechStarted: true }).inconsistent, false)
})

test('receiptSummary is one Chinese line and repeats the verdict', () => {
  const pending = receiptSummary()
  const silent = receiptSummary({})
  const shown = receiptSummary({ bubbleShown: true })
  const speaking = receiptSummary({ bubbleShown: true, speechStarted: true })
  const done = receiptSummary({ bubbleShown: true, speechStarted: true, speechEnded: true })
  const contradicted = receiptSummary({ bubbleShown: true, speechEnded: true })

  assert.match(pending, /还没有收到事件回执/)
  assert.match(silent, /没有气泡或语音事件/)
  assert.match(shown, /气泡已显示，语音未开始/)
  assert.match(speaking, /气泡已显示，语音已开始但未播完/)
  assert.match(done, /气泡已显示，语音已播完/)
  assert.match(contradicted, /语音已播完，但没有语音开始的记录（回执矛盾）/)
  assert.notEqual(contradicted, done, 'an inconsistent receipt must not read like a clean one')
  assert.notEqual(pending, silent, 'waiting for a receipt is not the same as silence')

  for (const line of [pending, silent, shown, speaking, done, contradicted]) {
    assert.ok(line.startsWith('回执：'), line)
    assert.ok(line.endsWith('。'), line)
    assert.ok(!line.includes('\n'), line)
  }
})

test('every tag names an expression a V4 pack can draw', () => {
  const allowed = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'shy', 'thinking', 'loading', 'sleepy', 'laugh']
  const used = new Set()
  for (const tag of ['吓', '困', '吃', '乐', '尬', '疑']) {
    const row = tagToEmotion(tag)
    assert.equal(typeof row.expression, 'string', tag + ' has no expression')
    assert.ok(allowed.includes(row.expression), tag + ' expression is not in the whitelist: ' + row.expression)
    used.add(row.expression)
  }
  // Six tags plus neutral (no tag) and loading (wait state) make eight names.
  assert.ok(used.size + 2 >= 8, 'expected at least eight reachable expression names')
})

test('the protocol whitelist and the tag table agree', () => {
  const protocol = readFileSync(join(here, '..', 'pet-app', 'src', 'Protocol.cs'), 'utf8')
  for (const tag of ['吓', '困', '吃', '乐', '尬', '疑']) {
    const expression = tagToEmotion(tag).expression
    assert.match(protocol, new RegExp('"' + expression + '"'), 'Protocol.cs is missing ' + expression)
  }
  assert.match(protocol, /public static readonly string\[\] Motions/)
  assert.match(protocol, /msg\.Expression = expression;/)
})
