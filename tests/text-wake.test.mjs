/** Text-driven wake scoring for dialogue, clues, player chrome and noise. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  composeTextWake,
  effectiveChars,
  mergeTextWakeLines,
  normalizeTextWakeLine,
  scoreTextWake,
  storyHits,
  textWakeDedupeKey,
  TEXT_WAKE_DEFAULTS,
} from '../lib/text-wake.js'
import { chooseNotice, noticePriority, textWakeAllowed } from '../lib/overlay.js'

const THRESHOLD = TEXT_WAKE_DEFAULTS.minScore

test('substantive story dialogue clears the default threshold', () => {
  const lines = [
    '钥匙在镜子后面，密码却写在夹层里的旧日记上。',
    '其实我一个人守着灯塔太久了，难免有些孤单和寂寞。',
    '孩子出生那晚，我才知道她以前一直瞒着我这个秘密。',
    '对不起，我以前不敢承认真相，害得你一直痛苦。',
    '我想向带我回来的朋友道谢，再和旧城的家人告别。',
  ]
  for (const line of lines) {
    const { score, skip } = scoreTextWake({ text: line, source: 'asr', emotion: 'sad' })
    assert.equal(skip, '', line)
    assert.ok(score >= THRESHOLD, line + ' -> ' + score)
  }
})

test('the cipher row from the letter table is a clue, not prose', () => {
  const { score, parts } = scoreTextWake({ text: '一 二 三 四 五 爱 七 八 九' })
  assert.ok(score >= THRESHOLD)
  assert.ok(parts.row >= 40)
})

test('chrome, fragments and counters never wake anybody', () => {
  const bad = [
    'bilibili',
    '示例创作者的个人空间',
    '验证你的身份',
    'https://example.invalid/watch/demo',
    '已关闭弹幕',
    '日记07',
    '要阅读哪份日记？',
    '别担心',
    '对不起',
    '结束',
    '继续',
    '12',
    '48%',
    '00:29',
  ]
  for (const line of bad) {
    const { score, skip } = scoreTextWake({ text: line })
    assert.ok(score < THRESHOLD, line + ' scored ' + score)
    if (skip === '') assert.ok(score < THRESHOLD)
  }
})

test('low-confidence transcripts stay context-only', () => {
  assert.equal(scoreTextWake({ text: '这是被认错的台词', lowConfidence: true }).skip, 'low-confidence')
  assert.equal(scoreTextWake({ text: '这是被认错的台词', confidence: 0.3 }).skip, 'low-confidence')
})

test('a clue read outside the player rectangle is ignored', () => {
  assert.equal(scoreTextWake({ text: '钥匙在抽屉里', source: 'clue', insideVideo: false }).skip, 'outside-video')
})

test('ending and credits lines become boundary candidates', () => {
  for (const line of ['GAME OVER', '全结局 3', '制作者', 'STAFF']) {
    const scored = scoreTextWake({ text: line })
    assert.equal(scored.boundary, true, line)
    assert.equal(scored.score, 100)
  }
})

test('the same subtitle read twice produces the same de-dupe key', () => {
  assert.equal(
    textWakeDedupeKey('「不、不要靠近我……」'),
    textWakeDedupeKey('不 不要靠近我'),
  )
  assert.equal(normalizeTextWakeLine('ＡＢＣ'), 'abc')
})

test('merging keeps the newest lines and drops adjacent repeats', () => {
  const merged = mergeTextWakeLines([
    { text: '第一句台词', at: 1 },
    { text: '第一句台词', at: 2 },
    { text: '第二句台词', at: 3 },
  ])
  assert.equal(merged.length, 2)
  assert.equal(merged[merged.length - 1].text, '第二句台词')
})

test('the composed prompt is a data prefix, not a contract rewrite', () => {
  const { text, lines } = composeTextWake({
    lines: [{ text: '我找到铜铃了', at: 1000 }, { text: '风停后再出门', at: 2000 }],
    clock: (at) => (at === 1000 ? '00:00:01' : '00:00:02'),
    source: 'asr',
  })
  assert.equal(lines, 2)
  assert.ok(text.startsWith('[字幕新信息] 00:00:01–00:00:02'))
  assert.ok(text.includes('我找到铜铃了'))
  assert.ok(text.includes('风停后再出门'))
  assert.ok(text.includes('只回一句'))
})

test('overlay policy keeps text wakes additive', () => {
  assert.equal(textWakeAllowed({ policy: 'coexist', score: 50, minScore: 45 }).allowed, true)
  assert.equal(textWakeAllowed({ policy: 'passive', score: 100 }).allowed, false)
  const quietLow = textWakeAllowed({ policy: 'quiet', score: 50, minScore: 45, gapMs: 60000 })
  assert.equal(quietLow.allowed, false)
  assert.equal(quietLow.minScore, 60)
  assert.equal(quietLow.gapMs, 120000)
  assert.equal(textWakeAllowed({ policy: 'quiet', score: 70, minScore: 45, gapMs: 60000 }).allowed, true)
})

test('a text wake ranks as a wake in the notice ladder', () => {
  assert.equal(noticePriority('text-wake'), noticePriority('wake'))
  const { winner, dropped } = chooseNotice([
    { kind: 'text-wake', at: 1 },
    { kind: 'puzzle-notice', at: 2 },
  ])
  assert.equal(winner.kind, 'puzzle-notice')
  assert.equal(dropped[0].kind, 'text-wake')
})

test('effectiveChars counts content, not punctuation', () => {
  assert.equal(effectiveChars('……！！'), 0)
  assert.equal(effectiveChars('给港口，开灯。'), 5)
  assert.equal(storyHits('对他道谢，然后告别'), 2)
})
