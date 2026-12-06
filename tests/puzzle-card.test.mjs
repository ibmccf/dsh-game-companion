/** Puzzle card fields and digest ordering. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { formatPuzzleDigest, normalizePuzzle, upsertPuzzle } from '../lib/puzzle-state.js'

test('a puzzle card keeps its target and survives an update', () => {
  const created = upsertPuzzle([], { description: '四位数密码锁', location: '书房', target: '四位数密码' }, 1000)
  assert.equal(created.puzzle.target, '四位数密码')
  const updated = upsertPuzzle(created.puzzles, { description: '四位数密码锁', location: '书房', target: '' }, 2000)
  assert.equal(updated.puzzle.target, '四位数密码')
})

test('the current puzzle and its authorized level come first', () => {
  const puzzles = [{
    puzzleId: 'p1',
    description: '四位数密码锁',
    location: '书房',
    target: '四位数密码',
    status: 'candidate',
    clues: ['c1'],
    hintLevel: 0,
  }]
  const clues = [{
    clueId: 'c1',
    kind: 'number',
    value: '2413',
    layer: 'observation',
    evidence: ['ev_1'],
    location: '书房',
  }]
  const digest = formatPuzzleDigest({ puzzles, clues }, {
    focus: { puzzleId: 'p1', description: '四位数密码锁', target: '四位数密码', level: 4, authorized: true },
  })
  const lines = digest.split('\n')
  assert.match(lines[0], /当前机关：四位数密码锁/)
  assert.match(lines[0], /已授权 L4/)
  assert.match(digest, /2413/)
})

test('a focus line is dropped when the budget cannot hold it', () => {
  const digest = formatPuzzleDigest({ puzzles: [], clues: [] }, {
    budget: 5,
    focus: { puzzleId: 'p1', description: '很长很长的机关名称', target: '', level: 2, authorized: false },
  })
  assert.equal(digest, '')
})

test('normalizePuzzle keeps target bounded', () => {
  const puzzle = normalizePuzzle({ description: 'x', target: 'y'.repeat(200) })
  assert.equal(puzzle.target.length, 80)
})
