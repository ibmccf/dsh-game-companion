/** Strong story facts can become text clues without capturing every line. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { extractNarrativeClues } from '../lib/narrative-clue.js'
import { formatPuzzleDigest } from '../lib/puzzle-state.js'

test('death, identity, world-rule and explicit rules become narrative clues', () => {
  for (const line of [
    '原来灯里一个月前就已经死了',
    '两个世界分别有一个登里和一个和树',
    '壁炉是连接两个世界的入口',
    '只有先关掉电话才能打开门',
    '密码是2413',
  ]) {
    const found = extractNarrativeClues(line)
    assert.equal(found.length, 1, line)
    assert.equal(found[0].value, line)
    assert.ok(found[0].confidence >= 0.7)
  }
})

test('ordinary dialogue and short filler stay out of the clue book', () => {
  for (const line of ['你好', '今天天气不错', '我们去吃饭吧', '嗯嗯', '这游戏还挺新颖的嘛']) {
    assert.deepEqual(extractNarrativeClues(line), [], line)
  }
})

test('loose text clues appear in the digest even before a puzzle is defined', () => {
  const digest = formatPuzzleDigest({
    puzzles: [],
    clues: [{
      clueId: 'c_001',
      kind: 'text',
      value: '原来灯里一个月前就已经死了',
      location: '电话',
      layer: 'observation',
      evidence: ['ev_000001'],
      linkedPuzzles: [],
    }],
  }, { budget: 300 })
  assert.match(digest, /本局线索：/)
  assert.match(digest, /灯里一个月前就已经死了/)
})

test('hypotheses never enter the narrative digest', () => {
  const digest = formatPuzzleDigest({
    puzzles: [],
    clues: [{
      clueId: 'c_001',
      kind: 'text',
      value: '我猜壁炉是传送门',
      layer: 'hypothesis',
      evidence: [],
      linkedPuzzles: [],
    }],
  })
  assert.equal(digest, '')
})
