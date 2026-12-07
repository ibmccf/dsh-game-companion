/** Pet split contract: one long reply becomes a few bubbles, characters and punctuation intact. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PET_LINE_CAP,
  PET_PUZZLE_CAP,
  cleanPetText,
  graphemeLength,
  shapePetLine,
  splitPetText,
} from '../lib/pet-contract.js'

const ONE_SENTENCE = '契约第三条等于没写上限。'
const TWO_SENTENCES = '走廊尽头那扇铁门被牢牢锁住了。钥匙应该在地下室的书架后面。'
const THREE_SENTENCES = '一楼东侧的门锁着。二楼的走廊有一道血迹。地下室的门敞开着。'
const FOUR_SENTENCES = '前厅的灯还亮着。墙上的挂钟停在三点。沙发后面有半张照片。抽屉里只剩一把钥匙。'

/** 没有任何句末标点，也没有逗号：只能硬切。 */
const UNPUNCTUATED = '这是一段反复重复始终没有句号而且明显超过桌宠显示上限的中文文本'

/** 一句话长过预算，但逗号和顿号给了可读的断点。 */
const COMMA_SENTENCE = '先把水壶放回架子上，再去看看门锁、窗台和抽屉，最后检查桌上的日记本，别忘了地下室还有一盏灯。'

test('a reply that fits one bubble stays one untouched segment', () => {
  const out = splitPetText(ONE_SENTENCE)
  assert.equal(out.ok, true)
  assert.equal(out.reason, '')
  assert.deepEqual(out.segments, [ONE_SENTENCE])
  assert.equal(out.shortened, false)
  assert.equal(out.dropped, 0)
  assert.equal(out.chars, graphemeLength(ONE_SENTENCE))
})

test('two sentences become two bubbles instead of losing the second one', () => {
  assert.ok(graphemeLength(TWO_SENTENCES) > PET_LINE_CAP, '样例必须真的超过上限')
  const out = splitPetText(TWO_SENTENCES)
  assert.deepEqual(out.segments, ['走廊尽头那扇铁门被牢牢锁住了。', '钥匙应该在地下室的书架后面。'])
  assert.equal(out.shortened, false)
  assert.equal(out.dropped, 0)
  assert.equal(out.segments.join(''), TWO_SENTENCES)
  for (const segment of out.segments) {
    assert.ok(graphemeLength(segment) <= PET_LINE_CAP)
    assert.ok(segment.endsWith('。'), '句号跟着上一段走')
  }
})

test('three sentences become three bubbles and keep every character', () => {
  const out = splitPetText(THREE_SENTENCES)
  assert.equal(out.segments.length, 3)
  assert.equal(out.segments.join(''), THREE_SENTENCES)
  assert.equal(out.shortened, false)
  assert.equal(out.dropped, 0)
  assert.equal(out.chars, graphemeLength(THREE_SENTENCES))
})

test('the fourth sentence is dropped and the last kept bubble ends with an ellipsis', () => {
  const out = splitPetText(FOUR_SENTENCES)
  assert.equal(out.segments.length, 3)
  assert.equal(out.dropped, 1)
  assert.equal(out.shortened, true)
  assert.deepEqual(out.segments.slice(0, 2), ['前厅的灯还亮着。', '墙上的挂钟停在三点。'])
  assert.equal(out.segments[2], '沙发后面有半张照片…', '末字改成省略号，段不会溢出预算')
  assert.ok(graphemeLength(out.segments[2]) <= PET_LINE_CAP)
  assert.equal(out.chars, 28)
})

test('text without any punctuation is hard-cut with the ellipsis inside the budget', () => {
  const out = splitPetText(UNPUNCTUATED)
  assert.equal(out.ok, true)
  assert.equal(out.segments.length, 1)
  assert.equal(graphemeLength(out.segments[0]), PET_LINE_CAP)
  assert.ok(out.segments[0].endsWith('…'))
  assert.equal(out.shortened, true)
  assert.equal(out.dropped, 0)

  const tighter = splitPetText(UNPUNCTUATED, { limit: 12 })
  assert.equal(tighter.segments.length, 1)
  assert.equal(graphemeLength(tighter.segments[0]), 12)
  assert.ok(tighter.segments[0].endsWith('…'))
})

test('a sentence that is too long on its own is split at its commas and loses nothing', () => {
  const out = splitPetText(COMMA_SENTENCE)
  assert.equal(out.ok, true)
  assert.equal(out.segments.length, 2)
  assert.equal(out.segments.join(''), COMMA_SENTENCE, '逗号、顿号、句号都还在')
  for (const segment of out.segments) {
    assert.ok(graphemeLength(segment) <= PET_LINE_CAP)
    assert.match(segment, /[，、；;。！？]$/u)
  }
})

test('segments shorter than six characters merge into a neighbour', () => {
  // 「……」不该自己占一条气泡
  const tail = splitPetText('他在门口停了很久还是没有敲门。……他最后还是转身走开了，一句话也没有留下。')
  assert.equal(tail.segments.length, 2)
  assert.equal(tail.segments[0], '他在门口停了很久还是没有敲门。……')
  assert.equal(tail.shortened, false)

  // 「什么？」也不该单独成条，并进下一段
  const head = splitPetText('什么？楼下那扇铁门到底是谁在半夜打开又锁上的。抽屉这边少了一把钥匙。')
  assert.equal(head.segments.length, 2)
  assert.ok(head.segments[0].startsWith('什么？'))
  assert.ok(!head.segments.includes('什么？'))
  assert.equal(head.segments.join(''), '什么？楼下那扇铁门到底是谁在半夜打开又锁上的。抽屉这边少了一把钥匙。')
})

test('a prompt leak is rejected before anything is split', () => {
  const leaked = splitPetText('背包里只有地图。 user[肥鱼实况] 局部变化 11.7%')
  assert.equal(leaked.ok, false)
  assert.equal(leaked.reason, 'role-header')
  assert.deepEqual(leaked.segments, [])
  assert.equal(leaked.chars, 0)
  assert.equal(leaked.shortened, false)
  assert.equal(leaked.dropped, 0)
  assert.equal(splitPetText('【解谜扩展·叠加在陪看上】').reason, 'prompt-template')
})

test('an empty reply never becomes an empty bubble', () => {
  for (const raw of ['', '   ', null, undefined, '```text\n只有代码\n```']) {
    const out = splitPetText(raw)
    assert.equal(out.ok, false, String(raw))
    assert.equal(out.reason, 'empty', String(raw))
    assert.deepEqual(out.segments, [])
    assert.equal(out.chars, 0)
    assert.equal(out.shortened, false)
    assert.equal(out.dropped, 0)
  }
})

test('emoji counts by grapheme, never by code unit', () => {
  const family = '👨‍👩‍👧‍👦'.repeat(10)
  const whole = splitPetText(family)
  assert.equal(graphemeLength(family), 10)
  assert.deepEqual(whole.segments, [family], '10 个字素放得下，不该被切')
  assert.equal(whole.chars, 10)

  const fish = splitPetText('🐟'.repeat(60), { limit: 10 })
  assert.deepEqual(fish.segments, ['🐟'.repeat(9) + '…'], '硬切不劈开字素')
  assert.equal(graphemeLength(fish.segments[0]), 10)
})

test('maxSegments bounds the bubble count, even at one', () => {
  const single = splitPetText(THREE_SENTENCES, { maxSegments: 1 })
  assert.equal(single.segments.length, 1)
  assert.equal(single.dropped, 2)
  assert.ok(single.segments[0].endsWith('…'))
  assert.ok(graphemeLength(single.segments[0]) <= PET_LINE_CAP)
})

test('every budget keeps the per-bubble invariants', () => {
  const samples = [
    ONE_SENTENCE,
    TWO_SENTENCES,
    THREE_SENTENCES,
    FOUR_SENTENCES,
    UNPUNCTUATED,
    COMMA_SENTENCE,
    '他说完就走了。……',
    '什么？真的吗？然后呢？',
  ]
  for (const raw of samples) {
    for (const limit of [8, 12, 20, PET_LINE_CAP, PET_PUZZLE_CAP]) {
      const out = splitPetText(raw, { limit })
      const cap = Math.max(4, Math.min(80, Math.round(limit)))
      assert.equal(out.ok, true, raw + ' @' + limit)
      assert.ok(out.segments.length >= 1 && out.segments.length <= 3, raw + ' @' + limit)
      for (const segment of out.segments) {
        assert.ok(segment.length > 0)
        assert.ok(graphemeLength(segment) <= cap, segment + ' @' + limit)
        assert.equal(segment, segment.trim())
      }
      assert.equal(out.chars, out.segments.reduce((sum, segment) => sum + graphemeLength(segment), 0))
      // 没有被硬切、也没有丢段时，拼回去必须和清洗后的原文逐字相同。
      if (!out.shortened) assert.equal(out.segments.join(''), cleanPetText(raw))
      if (out.dropped > 0) assert.ok(out.segments[out.segments.length - 1].endsWith('…'))
    }
  }
})

test('a bubble never starts with a separator that belongs to the previous pause', () => {
  // 「！」后面紧跟「；」是同一个停顿：整串跟着上一段，不能变成下一条气泡的开头
  const out = splitPetText('他在门口停住了！；然后他转身走开，一句话也没有留下。', { limit: 12 })
  assert.deepEqual(out.segments[0], '他在门口停住了！；')
  assert.ok(out.segments.length > 1)
  for (const segment of out.segments.slice(1)) {
    assert.doesNotMatch(segment[0], /[。！？!?…，,、；;：:）)」』”’]/u, segment)
  }
})

test('a hard cut keeps its ellipsis even when a sentence mark sits inside the piece', () => {
  // 句中有一个「！」但整句仍放不下、又没有可用的切点：只能硬切，省略号不能省
  const out = splitPetText("甲乙丙丁戊！』！、己庚辛壬癸子丑", { limit: 8 })
  assert.equal(out.shortened, true)
  assert.ok(out.segments[0].endsWith('…'), out.segments[0])
  assert.equal(graphemeLength(out.segments[0]), 8)
  assert.deepEqual(out.segments[1], '己庚辛壬癸子丑')
})

test('shapePetLine still stops at the first sentence that fits', () => {
  const shaped = shapePetLine('第一句很短。第二句开始讲另一件事而且拖得很长很长很长很长很长很长。', { limit: 28 })
  assert.equal(shaped.text, '第一句很短。')
  assert.equal(shaped.shortened, true)
})
