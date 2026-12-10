/**
 * Fish with U script translation: the six tags → her emotion + 〔cue〕.
 *
 * The table is data, so these tests pin the two things that can silently rot:
 * an emotion word she does not accept, and a cue that pushes the line over her
 * bubble budget. Both are invisible in the bubble and only show up as a missing
 * gesture (or a failed synthesis) much later.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FISH_WITHU_EMOTIONS,
  FISH_WITHU_PUZZLE_CUE,
  FISH_WITHU_SCRIPT,
  fishWithUScript,
  fishWithuLineLimit,
  fishWithuPrefix,
} from '../lib/fish-withu-script.js'
import { TAG_ANIMATIONS } from '../lib/pet-tag.js'

const animations = Object.values(TAG_ANIMATIONS)

test('every tagged animation has a script row, and the table has no orphans', () => {
  for (const animation of animations) {
    assert.ok(Object.hasOwn(FISH_WITHU_SCRIPT, animation), `row for ${animation}`)
  }
  for (const key of Object.keys(FISH_WITHU_SCRIPT)) {
    assert.ok(animations.includes(key), `${key} is a TAG_ANIMATIONS value`)
  }
})

test('every emitted emotion is one she accepts', () => {
  for (const row of Object.values(FISH_WITHU_SCRIPT)) {
    if (row.emotion !== '') assert.ok(FISH_WITHU_EMOTIONS.includes(row.emotion), row.emotion)
  }
})

test('the six tags become their agreed cue and emotion', () => {
  const cases = [
    ['被吓一跳', '〔＞＜〕', 'surprised'],
    ['哈欠连天', '〔闭眼〕', 'calm'],
    ['吃白饭', '〔微笑〕', 'happy'],
    ['悠闲哼歌', '〔得意〕', 'happy'],
    ['女仆屈膝礼仪', '〔冷汗〕', null],
    ['东张西望', '〔圈圈眼〕', null],
  ]
  for (const [animation, cue, emotion] of cases) {
    const script = fishWithUScript({ text: '她回头了', animation, petLimit: 26 })
    assert.equal(script.cue, cue, `${animation} cue`)
    assert.equal(script.emotion, emotion, `${animation} emotion`)
    assert.equal(script.text, cue + '她回头了')
    assert.equal(script.tone, '')
    assert.equal(script.dropped, '')
  }
})

test('a puzzle hint keeps its cue while it fits, and never forces her to split', () => {
  // 2026-12-10: the player asked for a line that fits a bubble to stay one bubble.
  // The cue is a gesture, so it gives way instead of pushing the hint over her
  // bubbleMaxChars — she used to split exactly there.
  const short = fishWithUScript({ text: '钟楼上写着 1954', marker: 'puzzle', petLimit: 26 })
  assert.equal(short.cue, FISH_WITHU_PUZZLE_CUE)
  assert.equal(short.text, FISH_WITHU_PUZZLE_CUE + '钟楼上写着 1954')

  const body = '镜子上写着 2413，对应键盘的四个位置'
  const long = fishWithUScript({ text: body, marker: 'puzzle', petLimit: 26 })
  assert.equal(long.cue, '')
  assert.equal(long.text, body, 'every word of the clue stays')
  assert.equal(long.dropped, 'budget')
})

test('a fact line stays plain', () => {
  const script = fishWithUScript({ text: 'Wave 3 / 40', marker: 'fact', animation: '吃白饭', petLimit: 26 })
  assert.equal(script.text, 'Wave 3 / 40')
  assert.equal(script.cue, '')
  assert.equal(script.emotion, null)
  assert.equal(script.dropped, 'fact')
})

test('the switch off sends plain text and no emotion', () => {
  const script = fishWithUScript({
    text: '她回头了', animation: '被吓一跳', emotion: 'surprised', wantScript: false, petLimit: 26,
  })
  assert.deepEqual(script, { text: '她回头了', emotion: null, cue: '', tone: '', dropped: 'disabled' })
})

test('only the first bubble of a reply carries a cue', () => {
  const first = fishWithUScript({ text: '第一句', animation: '悠闲哼歌', marker: 'puzzle', petLimit: 26, first: true })
  assert.equal(first.cue, FISH_WITHU_PUZZLE_CUE)
  const later = fishWithUScript({ text: '第二句', animation: '悠闲哼歌', marker: 'puzzle', petLimit: 26, first: false })
  assert.equal(later.cue, '')
  assert.equal(later.text, '第二句')
  assert.equal(later.dropped, 'segment')
})

test('the tone switch prepends the interjection after the cue', () => {
  const script = fishWithUScript({
    text: '她又开始哼了', animation: '悠闲哼歌', wantTone: true, petLimit: 26,
  })
  assert.equal(script.tone, '(轻笑)')
  assert.equal(script.text, '〔得意〕(轻笑)她又开始哼了')
})

test('a watch line over budget drops the gesture, never the words', () => {
  const body = '她转过身来看着你，一句话也没说' // 16 graphemes
  const script = fishWithUScript({ text: body, animation: '被吓一跳', petLimit: 18 })
  assert.equal(script.text, body)
  assert.equal(script.cue, '')
  assert.equal(script.emotion, 'surprised', 'the voice keeps the mood even without the gesture')
  assert.equal(script.dropped, 'budget')
})

test('the tone is the first thing dropped when the line only just fits the cue', () => {
  const body = '她又开始哼了呀' // 7 graphemes; cue 4 + tone 4 + 7 = 15
  const script = fishWithUScript({ text: body, animation: '悠闲哼歌', wantTone: true, petLimit: 13 })
  assert.equal(script.cue, '〔得意〕')
  assert.equal(script.tone, '')
  assert.equal(script.text, '〔得意〕' + body)
})

test('an unknown animation falls back to the standalone emotion word', () => {
  const script = fishWithUScript({ text: '嗯', animation: null, emotion: 'happy', petLimit: 26 })
  assert.equal(script.emotion, 'happy')
  assert.equal(script.cue, '')
  // Her enum has no puzzled/curious: never forward them.
  assert.equal(fishWithUScript({ text: '嗯', emotion: 'puzzled', petLimit: 26 }).emotion, null)
  assert.equal(fishWithUScript({ text: '嗯', emotion: 'curious', petLimit: 26 }).emotion, null)
})

test('a watch line is shaped shorter before the cue; a puzzle line is clamped to her bubble', () => {
  // 28 / 26 - 4 for 〔＞＜〕.
  assert.equal(fishWithuLineLimit({ limit: 28, petLimit: 26, animation: '被吓一跳' }), 22)
  // 26 - 5 for 〔圈圈眼〕.
  assert.equal(fishWithuLineLimit({ limit: 28, petLimit: 26, animation: '东张西望' }), 21)
  // Puzzle hints keep her whole bubble for words (32 is the companion cap, her
  // bubble is 26, so the words win the 26 and the cue above is dropped instead).
  assert.equal(fishWithuLineLimit({ limit: 32, petLimit: 26, marker: 'puzzle' }), 26)
  // A fact line is clamped to her bubble size but gets no prefix.
  assert.equal(fishWithuLineLimit({ limit: 28, petLimit: 26, marker: 'fact' }), 26)
  // Switch off: no prefix, so only the clamp applies.
  assert.equal(fishWithuLineLimit({ limit: 28, petLimit: 26, animation: '被吓一跳', wantScript: false }), 26)
})

test('the prefix helper never leaks a cue for a later segment or a fact', () => {
  assert.equal(fishWithuPrefix({ animation: '被吓一跳', first: false }), '')
  assert.equal(fishWithuPrefix({ animation: '被吓一跳', marker: 'fact' }), '')
  assert.equal(fishWithuPrefix({ animation: '被吓一跳', marker: 'puzzle' }), FISH_WITHU_PUZZLE_CUE)
  assert.equal(fishWithuPrefix({ animation: null }), '')
  assert.equal(fishWithuPrefix({ animation: '被吓一跳', wantScript: false }), '')
})
