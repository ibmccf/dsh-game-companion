/**
 * The Z3 client degrades instead of throwing: a missing sidecar must never take
 * the puzzle flow down, it only loses the SMT capability.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createZ3Client } from '../lib/solver/z3-client.js'

test('a dead sidecar is reported as unavailable, not as an exception', async () => {
  const client = createZ3Client({
    baseUrl: 'http://127.0.0.1:1',
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
  })
  const health = await client.health()
  assert.equal(health.ok, false)
  assert.equal(health.z3, false)
  const solved = await client.solve({ kind: 'smt' })
  assert.equal(solved.status, 'unavailable')
  assert.match(solved.reason, /Z3 侧车不可用/)
  const verified = await client.verify({ kind: 'smt' }, '1234')
  assert.equal(verified.match, false)
  const listed = await client.enumerate({ kind: 'smt' }, 5)
  assert.deepEqual(listed.items, [])
})

test('a healthy sidecar passes the payload through', async () => {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null })
    if (String(url).endsWith('/health')) {
      return { ok: true, json: async () => ({ ok: true, z3: true, version: '4.13.0' }) }
    }
    if (String(url).endsWith('/solve')) {
      return { ok: true, json: async () => ({ status: 'unique', count: 1, reason: '', elapsedMs: 7 }) }
    }
    return { ok: true, json: async () => ({ match: true, reason: '' }) }
  }
  const client = createZ3Client({ baseUrl: 'http://127.0.0.1:8767', fetchImpl })
  assert.equal((await client.health()).z3, true)
  const solved = await client.solve({ kind: 'smt', constraints: [] })
  assert.equal(solved.status, 'unique')
  assert.equal(solved.elapsedMs, 7)
  assert.equal((await client.verify({ kind: 'smt' }, '12')).match, true)
  assert.equal(calls.length, 3)
  assert.equal(calls[1].body.kind, 'smt')
})

test('an HTTP error is degraded, not thrown', async () => {
  const client = createZ3Client({
    baseUrl: 'http://127.0.0.1:8767',
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom' }),
  })
  const solved = await client.solve({ kind: 'smt' })
  assert.equal(solved.status, 'unavailable')
  assert.match(solved.reason, /HTTP 500/)
})
