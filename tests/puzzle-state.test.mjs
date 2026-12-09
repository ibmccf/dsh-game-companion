/**
 * Puzzle state: evidence coercion, dedupe, links, hint gate, digest budget.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PUZZLE_DIGEST_BUDGET,
  advanceHint,
  clueKey,
  formatPuzzleDigest,
  linkClueToPuzzle,
  markSolved,
  normalizeClue,
  upsertClue,
  upsertPuzzle,
} from '../lib/puzzle-state.js'

test('a withdrawn clue stays out of the digest and remains distinct from a new observation', () => {
  const { clue } = upsertClue([], { kind: 'number', value: '117', evidence: ['ev_000001'], evidenceScope: 'first' }, 1)
  const withdrawn = { ...clue, reviewStatus: 'invalidated', reviewHistory: [{ before: '117' }] }
  assert.equal(formatPuzzleDigest({ clues: [withdrawn] }), '')
  const puzzle = { puzzleId: 'p_001', description: '机关', clues: [] }
  assert.equal(linkClueToPuzzle([puzzle], [withdrawn], puzzle.puzzleId, clue.clueId).ok, false)
  const next = upsertClue([withdrawn], { kind: 'number', value: '117', evidence: ['ev_000002'], evidenceScope: 'second' }, 2)
  assert.equal(next.created, true)
  assert.notEqual(next.clue.clueId, withdrawn.clueId)
  assert.deepEqual(next.clues[0], withdrawn)
  assert.match(formatPuzzleDigest({ clues: next.clues }), /117/)
  const mixed = upsertClue([next.clue], { kind: 'number', value: '117', evidence: ['ev_000001'], evidenceScope: 'third' }, 3)
  assert.equal(mixed.clue.evidenceScope, undefined)
})

test('a clue without evidence is coerced to hypothesis', () => {
  const clue = normalizeClue({ kind: 'number', value: '2413', layer: 'observation' })
  assert.equal(clue.layer, 'hypothesis')
  assert.deepEqual(clue.evidence, [])
})

test('a clue with evidence keeps the requested layer', () => {
  const clue = normalizeClue({ kind: 'number', value: '2413', evidence: ['ev_000001'], layer: 'observation' })
  assert.equal(clue.layer, 'observation')
  assert.deepEqual(clue.evidence, ['ev_000001'])
})

test('confidence cannot be borrowed from a higher layer with no evidence', () => {
  const clue = normalizeClue({ kind: 'symbol', value: '△', evidence: [], layer: 'inference' })
  assert.equal(clue.layer, 'hypothesis')
})

test('clues dedupe on kind + value, not on value alone', () => {
  let clues = []
  const first = upsertClue(clues, { kind: 'number', value: '2413', evidence: ['ev_000001'] }, 1_000)
  clues = first.clues
  const second = upsertClue(clues, { kind: 'number', value: '2413', evidence: ['ev_000002'], location: '书房' }, 2_000)
  assert.equal(second.created, false)
  assert.equal(second.updated, true)
  assert.equal(second.clue.hits, 2)
  assert.deepEqual(second.clue.evidence, ['ev_000001', 'ev_000002'])
  assert.equal(second.clue.location, '书房')
  // Different kind, same characters → a different clue.
  const third = upsertClue(second.clues, { kind: 'text', value: '2413', evidence: ['ev_000003'] }, 3_000)
  assert.equal(third.created, true)
  assert.equal(third.clues.length, 2)
})

test('an observation cannot be downgraded by a later hypothesis', () => {
  let clues = upsertClue([], { kind: 'number', value: '7', evidence: ['ev_1'] }, 1).clues
  clues = upsertClue(clues, { kind: 'number', value: '7' }, 2).clues
  assert.equal(clues[0].layer, 'observation')
})

test('clueKey separates kind from value', () => {
  assert.notEqual(clueKey('number', '1'), clueKey('text', '1'))
  assert.equal(clueKey('number', '1'), clueKey('number', ' 1 '))
})

test('a puzzle needs a description and merges by description + location', () => {
  assert.equal(upsertPuzzle([], {}).puzzle, null)
  let puzzles = upsertPuzzle([], { description: '四位数密码锁', location: '书房' }).puzzles
  const again = upsertPuzzle(puzzles, { description: '四位数密码锁', location: '书房', clues: ['c_001'] })
  assert.equal(again.created, false)
  assert.deepEqual(again.puzzle.clues, ['c_001'])
  assert.match(again.puzzle.puzzleId, /^p_/)
})

test('a solved puzzle is not silently reopened', () => {
  const solved = markSolved({ puzzleId: 'p_001', description: '锁', status: 'unsolved', hintLevel: 1 })
  assert.equal(solved.status, 'solved')
  assert.ok(solved.solvedAt)
  const merged = upsertPuzzle([solved], { description: '锁', status: 'unsolved' })
  assert.equal(merged.puzzle.status, 'solved')
})

test('advancing a hint needs the player request', () => {
  const puzzle = { puzzleId: 'p_001', description: '锁', hintLevel: 1 }
  const refused = advanceHint(puzzle, { levels: 2 })
  assert.equal(refused.ok, false)
  assert.equal(refused.puzzle, puzzle)
  assert.match(refused.reason, /玩家明确要求/)

  const allowed = advanceHint(puzzle, { playerRequest: '这把锁怎么开', levels: 2 }, 5_000)
  assert.equal(allowed.ok, true)
  assert.equal(allowed.puzzle.hintLevel, 3)
  assert.equal(allowed.puzzle.hintHistory[0].playerRequest, '这把锁怎么开')
})

test('hint level stops at 5', () => {
  const puzzle = { puzzleId: 'p_001', description: '锁', hintLevel: 5 }
  assert.equal(advanceHint(puzzle, { playerRequest: '告诉我', levels: 3 }).ok, false)
})

test('linking a clue updates both sides', () => {
  const puzzles = [{ puzzleId: 'p_001', description: '锁', clues: [] }]
  const clues = [{ clueId: 'c_001', value: '2413', linkedPuzzles: [] }]
  const linked = linkClueToPuzzle(puzzles, clues, 'p_001', 'c_001')
  assert.equal(linked.ok, true)
  assert.deepEqual(linked.puzzles[0].clues, ['c_001'])
  assert.deepEqual(linked.clues[0].linkedPuzzles, ['p_001'])
  // Idempotent.
  const twice = linkClueToPuzzle(linked.puzzles, linked.clues, 'p_001', 'c_001')
  assert.deepEqual(twice.puzzles[0].clues, ['c_001'])
})

test('linking an unknown id explains what is missing', () => {
  const result = linkClueToPuzzle([], [], 'p_9', 'c_9')
  assert.equal(result.ok, false)
  assert.match(result.reason, /谜题|线索/)
})

test('the digest shows open puzzles and loose clues, never hypotheses', () => {
  const clues = [
    { clueId: 'c_001', value: '2413', location: '书房', layer: 'observation', linkedPuzzles: ['p_001'] },
    { clueId: 'c_002', value: '门牌 1-4', location: '走廊', layer: 'inference', linkedPuzzles: [] },
    { clueId: 'c_003', value: '猜测', location: '', layer: 'hypothesis', linkedPuzzles: [] },
    { clueId: 'c_004', value: '瞎猜的线索', location: '书房', layer: 'hypothesis', linkedPuzzles: ['p_001'] },
  ]
  const puzzles = [{
    puzzleId: 'p_001', location: '书房', description: '四位数密码锁', clues: ['c_001', 'c_004'], status: 'unsolved', hintLevel: 2,
  }]
  const digest = formatPuzzleDigest({ puzzles, clues })
  assert.match(digest, /未解：书房·四位数密码锁/)
  assert.match(digest, /提示 L2/)
  assert.match(digest, /2413/)
  assert.match(digest, /未归类线索/)
  assert.match(digest, /门牌 1-4/)
  assert.doesNotMatch(digest, /猜测/)
  // A hypothesis linked to a puzzle is still not shown as a clue.
  assert.doesNotMatch(digest, /瞎猜的线索/)
  // ... and the clue count only counts what can be shown.
  assert.match(digest, /线索 1 条/)
})

test('solved puzzles are left out and an empty state renders empty', () => {
  assert.equal(formatPuzzleDigest({ puzzles: [], clues: [] }), '')
  const solved = [{ puzzleId: 'p_1', description: '锁', status: 'solved', clues: [] }]
  assert.equal(formatPuzzleDigest({ puzzles: solved, clues: [] }), '')
})

test('the digest respects its budget', () => {
  const puzzles = Array.from({ length: 10 }, (_, index) => ({
    puzzleId: 'p_' + index,
    location: '房间' + index,
    description: '很长的谜题描述'.repeat(6),
    clues: [],
    status: 'unsolved',
    hintLevel: 0,
  }))
  const digest = formatPuzzleDigest({ puzzles, clues: [] }, { budget: 120 })
  assert.ok(digest.length <= 120 + 40, 'digest too long: ' + digest.length)
  assert.ok(digest.length <= PUZZLE_DIGEST_BUDGET + 100)
})
