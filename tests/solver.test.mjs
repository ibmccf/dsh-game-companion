/**
 * The Node solvers: correctness on a small authored puzzle set.
 *
 * Each kind gets a unique / multiple / none case where the semantics allow it.
 * The rule under test is "candidates stay internal": solve() may return them for
 * the caller (which seals them), but the tool layer only ever shows status/count.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_SLIDING_STATES, solve, statusLabel, validateSpec, verify } from '../lib/solver/index.mjs'

test('permutation: unique, multiple and none', () => {
  const base = {
    kind: 'permutation',
    domain: { length: 4, values: [0, 1, 2, 3, 4, 5], distinct: true },
  }
  const unique = solve({
    ...base,
    constraints: [
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } },
      { op: 'eq', lhs: { var: 1 }, rhs: { const: 4 } },
      { op: 'in', lhs: { var: 3 }, rhs: { set: [3] } },
      { op: 'lt', lhs: { var: 1 }, rhs: { var: 2 } },
    ],
  })
  assert.equal(unique.status, 'unique')
  assert.equal(unique.count, 1)
  assert.deepEqual(unique.candidates[0], [2, 4, 5, 3])

  const multiple = solve({
    ...base,
    constraints: [
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } },
      { op: 'eq', lhs: { var: 1 }, rhs: { const: 4 } },
      { op: 'in', lhs: { var: 3 }, rhs: { set: [3] } },
    ],
  })
  assert.equal(multiple.status, 'multiple')
  assert.equal(multiple.count, 3)

  const none = solve({
    ...base,
    constraints: [
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } },
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 4 } },
    ],
  })
  assert.equal(none.status, 'none')
  assert.match(none.reason, /线索可能读错/)
})

test('combination: unordered selection', () => {
  const base = { kind: 'combination', domain: { length: 2, values: [1, 2, 3, 4, 5, 6], distinct: true } }
  const unique = solve({ ...base, constraints: [{ op: 'sum', vars: [0, 1], eq: 3 }] })
  assert.equal(unique.status, 'unique')
  assert.equal(unique.count, 1)

  const multiple = solve({ ...base, constraints: [{ op: 'sum', vars: [0, 1], eq: 7 }] })
  assert.equal(multiple.status, 'multiple')
  assert.equal(multiple.count, 3)

  const none = solve({ ...base, constraints: [{ op: 'sum', vars: [0, 1], eq: 1 }] })
  assert.equal(none.status, 'none')
})

test('arithmetic: sum, parity and concat on digits', () => {
  const base = { kind: 'arithmetic', domain: { length: 4, values: [1, 2, 3, 4], distinct: true } }
  const unique = solve({
    ...base,
    constraints: [
      { op: 'sum', vars: [0, 1, 2, 3], eq: 10 },
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } },
      { op: 'eq', lhs: { var: 1 }, rhs: { const: 4 } },
      { op: 'eq', lhs: { var: 2 }, rhs: { const: 3 } },
    ],
  })
  assert.equal(unique.status, 'unique')
  assert.deepEqual(unique.candidates[0], [2, 4, 3, 1])

  const multiple = solve({
    ...base,
    constraints: [{ op: 'sum', vars: [0, 1, 2, 3], eq: 10 }, { op: 'parity', var: 2, odd: true }],
  })
  assert.equal(multiple.status, 'multiple')
  assert.equal(multiple.count, 12)

  const none = solve({ ...base, constraints: [{ op: 'sum', vars: [0, 1, 2, 3], eq: 999 }] })
  assert.equal(none.status, 'none')
})

test('sequence: arithmetic, geometric, prime and ambiguity', () => {
  assert.equal(solve({ kind: 'sequence', domain: { terms: [2, 4, 6, 8] } }).candidates[0], 10)
  assert.equal(solve({ kind: 'sequence', domain: { terms: [3, 9, 27] } }).candidates[0], 81)
  const prime = solve({ kind: 'sequence', domain: { terms: [2, 3, 5], type: 'prime' } })
  assert.equal(prime.status, 'unique')
  assert.equal(prime.candidates[0], 7)
  // 2,3,5 is both a Fibonacci prefix and a prime run: auto must say so.
  const ambiguous = solve({ kind: 'sequence', domain: { terms: [2, 3, 5] } })
  assert.equal(ambiguous.status, 'multiple')
  assert.equal(ambiguous.count, 2)
  const none = solve({ kind: 'sequence', domain: { terms: [1, 3, 6], type: 'geometric' } })
  assert.equal(none.status, 'none')
  assert.equal(solve({ kind: 'sequence', domain: { terms: [2] } }).status, 'invalid')
})

test('base: decimal to binary and back', () => {
  const unique = solve({ kind: 'base', domain: { value: '2413', from: 10, to: 2 } })
  assert.equal(unique.status, 'unique')
  assert.equal(unique.candidates[0], '100101101101')
  const back = solve({ kind: 'base', domain: { value: '100101101101', from: 2, to: 16 } })
  assert.equal(back.candidates[0], '96D')
  const none = solve({ kind: 'base', domain: { value: '10', from: 10, to: 2, expected: '11' } })
  assert.equal(none.status, 'none')
  const invalid = solve({ kind: 'base', domain: { value: 'zz', from: 2, to: 10 } })
  assert.equal(invalid.status, 'invalid')
})

test('classicalCipher: caesar, morse, affine, railfence', () => {
  const caesar = solve({ kind: 'classicalCipher', domain: { cipher: 'caesar', text: 'WKH', shift: 3 } })
  assert.equal(caesar.status, 'unique')
  assert.equal(caesar.candidates[0], 'THE')

  const caesarByExpected = solve({ kind: 'classicalCipher', domain: { cipher: 'caesar', text: 'WKH', expected: 'THE' } })
  assert.equal(caesarByExpected.status, 'unique')

  const Morse = solve({ kind: 'classicalCipher', domain: { cipher: 'morse', text: '.--. .- ... ...' } })
  assert.equal(Morse.candidates[0], 'PASS')

  const affine = solve({ kind: 'classicalCipher', domain: { cipher: 'affine', text: 'R', a: 5, b: 8, expected: 'H' } })
  assert.equal(affine.status, 'unique')
  assert.equal(affine.candidates[0], 'H')

  const rail = solve({ kind: 'classicalCipher', domain: { cipher: 'railfence', text: 'WECRLTEERDSOEEFEAOCAIVDEN', rails: 3 } })
  assert.equal(rail.status, 'unique')
  assert.equal(rail.candidates[0], 'WEAREDISCOVEREDFLEEATONCE')

  // Without a key or a crib there is no unique answer: say so instead of guessing.
  const noKey = solve({ kind: 'classicalCipher', domain: { cipher: 'caesar', text: 'WKH' } })
  assert.equal(noKey.status, 'unavailable')
})

test('sliding: one move, and an invalid board', () => {
  const unique = solve({
    kind: 'sliding',
    domain: { start: [1, 2, 3, 4, 0, 5, 6, 7, 8], goal: [1, 2, 3, 4, 5, 0, 6, 7, 8] },
  })
  assert.equal(unique.status, 'unique')
  assert.equal(unique.count, 1)
  const invalid = solve({ kind: 'sliding', domain: { start: [1, 2, 3], goal: [1, 2, 3, 4] } })
  assert.equal(invalid.status, 'invalid')
  assert.equal(MAX_SLIDING_STATES, 200_000)
})

test('smt is unavailable without the sidecar, not invalid', () => {
  const result = solve({ kind: 'smt', domain: {}, constraints: [] })
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /Z3/)
})

test('DSL validation rejects nonsense without guessing', () => {
  assert.equal(validateSpec(null).ok, false)
  assert.equal(validateSpec({ kind: 'nope' }).ok, false)
  assert.equal(validateSpec({ kind: 'permutation', constraints: [{ op: 'mystery' }] }).ok, false)
  assert.equal(validateSpec({ kind: 'permutation', constraints: [{ op: 'concat', vars: [0], matches: '(' }] }).ok, false)
  assert.equal(solve({ kind: 'permutation', constraints: [] }).status, 'invalid')
})

test('verify answers yes/no without revealing the candidates', () => {
  const spec = {
    kind: 'permutation',
    domain: { length: 4, values: [0, 1, 2, 3, 4, 5], distinct: true },
    constraints: [
      { op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } },
      { op: 'eq', lhs: { var: 1 }, rhs: { const: 4 } },
      { op: 'in', lhs: { var: 3 }, rhs: { set: [3] } },
      { op: 'lt', lhs: { var: 1 }, rhs: { var: 2 } },
    ],
  }
  assert.equal(verify(spec, '2453').match, true)
  assert.equal(verify(spec, '2450').match, false)
  assert.equal(verify(spec, '245').match, false)
  const cipher = { kind: 'classicalCipher', domain: { cipher: 'caesar', text: 'WKH', shift: 3 } }
  assert.equal(verify(cipher, 'THE').match, true)
  assert.equal(verify(cipher, 'WKH').match, false)
})

test('status labels are the wording the tool shows', () => {
  assert.match(statusLabel('none'), /回看证据帧/)
  assert.equal(statusLabel('unique'), '唯一解')
})
