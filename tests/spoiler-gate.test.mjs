/**
 * The answer vault: disk never sees the answer, hints are a ladder, leaks are
 * scanned at every exit.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MIN_LEAK_LENGTH,
  SPOILER_FALLBACK,
  createVault,
  findLeak,
  hashAnswer,
  maskAnswer,
} from '../lib/spoiler-gate.js'

test('sealing stores metadata only', () => {
  const vault = createVault()
  const meta = vault.seal('p_01', '2413', 1000)
  assert.equal(meta.length, 4)
  assert.equal(meta.sha256, hashAnswer('2413'))
  assert.equal(meta.masked, '2 4 _ _')
  assert.equal(meta.sealedAt, 1000)
  // The object handed to disk must not contain the plaintext anywhere.
  const disk = JSON.stringify({ p_01: meta })
  assert.equal(disk.includes('2413'), false)
  assert.equal(vault.has('p_01'), true)
})

test('maskAnswer shows the first half and spaces the glyphs', () => {
  assert.equal(maskAnswer('2413'), '2 4 _ _')
  assert.equal(maskAnswer('2413', 1), '2 _ _ _')
  assert.equal(maskAnswer('AB'), 'A _')
  assert.equal(maskAnswer(''), '')
})

test('the hint ladder reveals nothing before L3', () => {
  const vault = createVault()
  vault.seal('p_01', '2413')
  for (const level of [0, 1, 2]) {
    const hint = vault.peek('p_01', level)
    assert.equal(hint.reveals, null)
    assert.equal(hint.text, '')
  }
  assert.equal(vault.peek('p_01', 3).reveals, 'method')
  assert.equal(vault.peek('p_01', 3).text.includes('2413'), false)
  assert.equal(vault.peek('p_01', 4).text, '2 4 _ _')
  assert.equal(vault.peek('p_01', 5).text, '2413')
})

test('after a restart the metadata survives but the plaintext does not', () => {
  const first = createVault()
  const meta = first.seal('p_01', '2413')
  const second = createVault()
  assert.equal(second.has('p_01'), false)
  assert.equal(second.peek('p_01', 5).missing, true)
  assert.equal(second.peek('p_01', 5).text, '')
  // Re-solving and re-sealing restores it; the hash still matches the old one.
  const restored = second.seal('p_01', '2413')
  assert.equal(restored.sha256, meta.sha256)
  assert.equal(second.peek('p_01', 5).text, '2413')
})

test('leaks: digit answers need word boundaries', () => {
  const vault = createVault()
  vault.seal('p_01', '2413')
  assert.equal(vault.leaks('密码就是 2413 吧').leak, true)
  assert.equal(vault.leaks('密码就是 2413 吧').puzzleId, 'p_01')
  assert.equal(vault.leaks('走了 12413 步').leak, false)
  assert.equal(vault.leaks('24134').leak, false)
})

test('leaks: text answers compare case-insensitively, short answers are skipped', () => {
  const vault = createVault()
  vault.seal('p_02', 'rose')
  assert.equal(vault.leaks('答案是 ROSE').leak, true)
  assert.equal(vault.leaks('rosebud').leak, true, 'substring is how a caption would give it away')
  vault.seal('p_03', '7')
  assert.equal(MIN_LEAK_LENGTH, 3)
  assert.equal(vault.leaks('这里写着 7').leak, false)
})

test('an empty vault scans nothing', () => {
  const vault = createVault()
  assert.equal(vault.leaks('随便一句').leak, false)
  assert.equal(vault.size(), 0)
})

test('reveal history keeps the player words', () => {
  const vault = createVault()
  vault.seal('p_01', '2413')
  vault.recordReveal('p_01', { level: 4, playerRequest: '给点提示', at: 5 })
  const log = vault.revealLog('p_01')
  assert.equal(log.length, 1)
  assert.equal(log[0].level, 4)
  assert.equal(log[0].playerRequest, '给点提示')
})

test('findLeak is the pure form used by bench fixtures', () => {
  const vault = createVault()
  vault.seal('p_01', '2413')
  const hit = findLeak(vault, '就是 2413')
  assert.equal(hit.leak, true)
  assert.equal(hit.answer, '2413')
  assert.equal(SPOILER_FALLBACK.length > 0, true)
})

test('clear drops plaintext and history', () => {
  const vault = createVault()
  vault.seal('p_01', '2413')
  vault.clear()
  assert.equal(vault.size(), 0)
  assert.equal(vault.peek('p_01', 5).missing, true)
})
