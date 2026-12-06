/** Hint levels are bound to a real player ask and one puzzle scope. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createPuzzleScope } from '../lib/puzzle-scope.js'

const scopeOf = (overrides = {}) => ({ puzzleId: 'p1', room: '书房', segmentSeq: 2, at: 1000, ...overrides })

test('without an authorization the level stays at the default L2', () => {
  const scope = createPuzzleScope()
  scope.open(scopeOf())
  assert.equal(scope.hintLevel({ puzzleId: 'p1', segmentSeq: 2, room: '书房', at: 2000 }).level, 2)
  assert.equal(scope.authorize({ puzzleId: 'p1', level: 4, segmentSeq: 2, room: '书房', at: 2000 }).ok, false)
})

test('a fresh player ask in the same scope authorizes L4 and it expires', () => {
  const scope = createPuzzleScope({ ttlMs: 5000 })
  scope.open(scopeOf())
  scope.noteAsk({ messageId: 'm-1', text: '给我个提示', at: 2000 })
  const auth = scope.authorize({ puzzleId: 'p1', level: 4, segmentSeq: 2, room: '书房', at: 2100 })
  assert.equal(auth.ok, true)
  assert.equal(auth.playerMessageId, 'm-1')
  assert.equal(scope.hintLevel({ puzzleId: 'p1', segmentSeq: 2, room: '书房', at: 2500 }).level, 4)
  const expired = scope.hintLevel({ puzzleId: 'p1', segmentSeq: 2, room: '书房', at: 8000 })
  assert.equal(expired.level, 2)
  assert.equal(expired.authorized, false)
})

test('a stale ask cannot authorize a hint', () => {
  const scope = createPuzzleScope({ ttlMs: 3000 })
  scope.open(scopeOf())
  scope.noteAsk({ messageId: 'm-1', text: '提示', at: 1000 })
  const result = scope.authorize({ puzzleId: 'p1', level: 5, segmentSeq: 2, room: '书房', at: 5000 })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'ask-stale')
})

test('segment and puzzle changes invalidate the authorization', () => {
  const scope = createPuzzleScope()
  scope.open(scopeOf())
  scope.noteAsk({ messageId: 'm-1', text: '提示', at: 2000 })
  assert.equal(scope.authorize({ puzzleId: 'p1', level: 3, segmentSeq: 2, room: '书房', at: 2100 }).ok, true)
  const changed = scope.hintLevel({ puzzleId: 'p1', segmentSeq: 3, room: '书房', at: 2200 })
  assert.equal(changed.level, 2)
  assert.equal(changed.reason, 'scope-changed')
  scope.open(scopeOf({ puzzleId: 'p2', at: 3000 }))
  assert.equal(scope.snapshot().authorization, null)
  assert.equal(scope.hintLevel({ puzzleId: 'p2', segmentSeq: 2, room: '书房', at: 3100 }).level, 2)
})

test('levels are clamped to L0–L5 and L2 needs no authorization', () => {
  const scope = createPuzzleScope()
  scope.open(scopeOf())
  scope.noteAsk({ messageId: 'm-1', text: '提示', at: 1000 })
  assert.equal(scope.authorize({ puzzleId: 'p1', level: 99, segmentSeq: 2, room: '书房', at: 1100 }).level, 5)
  assert.equal(scope.authorize({ puzzleId: 'p1', level: 1, segmentSeq: 2, room: '书房', at: 1200 }).ok, true)
  assert.equal(scope.hintLevel({ puzzleId: 'p1', segmentSeq: 2, room: '书房', at: 1300 }).level, 1)
})

test('reset clears ask, scope and authorization', () => {
  const scope = createPuzzleScope()
  scope.open(scopeOf())
  scope.noteAsk({ messageId: 'm-1', text: '提示', at: 1000 })
  scope.authorize({ puzzleId: 'p1', level: 3, segmentSeq: 2, room: '书房', at: 1100 })
  scope.reset()
  assert.deepEqual(scope.snapshot().scope, null)
  assert.equal(scope.hintLevel({ puzzleId: 'p1', at: 1200 }).level, 2)
})
