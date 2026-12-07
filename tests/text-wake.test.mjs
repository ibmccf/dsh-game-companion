/**
 * Text/line-driven wake scoring.
 *
 * Every positive case below is a line this plugin actually read during the
 * 2026-12-07 《星期一》 session; the negative cases are the bilibili chrome and
 * the fragments that were in the same OCR stream. The 89-second confession in
 * that run produced exactly one picture wake and no text wake, which is the bug
 * this module exists to close.
 */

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

test('story lines from the missing 89 seconds clear the default threshold', () => {
  const lines = [
    '把遗书印在镜子里看着下面的钥匙',
    '是的 我只是、我只是太寂寞了一直都是一个人我很孤单',
    '肚子里有了孩子但是我被男朋友抛弃了',
    '因此我遗弃了他 上吊死了 我对不起我的父母',
    '那总算有人发现我了 我想向你道谢 然后和这个世界告别',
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
    'Pilokio的个人空间',
    '验证你的身份',
    'https://www.bilibili.com/video/BV1nt3jzb',
    '已关闭弹幕',
    '日记11',
    '要阅读哪本日记本？',
    '我爱你',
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
    lines: [{ text: '我把他给杀了', at: 1000 }, { text: '那么再见了', at: 2000 }],
    clock: (at) => (at === 1000 ? '16:45:36' : '16:46:09'),
    source: 'asr',
  })
  assert.equal(lines, 2)
  assert.ok(text.startsWith('[字幕新信息] 16:45:36–16:46:09'))
  assert.ok(text.includes('我把他给杀了'))
  assert.ok(text.includes('再见了'))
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
  assert.equal(effectiveChars('星期一，再见。'), 5)
  assert.equal(storyHits('对他道谢，然后告别'), 2)
})
