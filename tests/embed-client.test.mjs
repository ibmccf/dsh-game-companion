/** Sidecar HTTP client: timeout, breaker, cache, fail-open. */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createEmbedClient } from '../lib/embed-client.js'

const vector = (seed) => [seed, 0, 0]

function makeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init, calls.length)
  }
  return { impl, calls }
}

test('health reports the loaded model', async () => {
  const { impl } = makeFetch(async () => ({ ok: true, json: async () => ({ ok: true, model: 'bge-small-zh', dim: 512 }) }))
  const client = createEmbedClient({ endpoint: 'http://x/', fetchImpl: impl })
  assert.deepEqual(await client.health(), { ok: true, model: 'bge-small-zh', dim: 512 })
})

test('embed returns vectors and caches them', async () => {
  const { impl, calls } = makeFetch(async () => ({ ok: true, json: async () => ({ vectors: [vector(1)], dim: 3 }) }))
  const client = createEmbedClient({ fetchImpl: impl })
  const first = await client.embed(['同一句'])
  assert.equal(first.dim, 3)
  assert.deepEqual(first.vectors, [vector(1)])
  const second = await client.embed(['同一句'])
  assert.deepEqual(second.vectors, [vector(1)])
  assert.equal(calls.filter((call) => call.url.endsWith('/embed')).length, 1)
})

test('an HTTP error is fail-open', async () => {
  const { impl } = makeFetch(async () => ({ ok: false, status: 503, json: async () => ({}) }))
  const client = createEmbedClient({ fetchImpl: impl })
  assert.equal(await client.embed(['x']), null)
  assert.equal(client.status().failures, 1)
})

test('three failures open the breaker and stop calling the sidecar', async () => {
  let open = false
  const { impl, calls } = makeFetch(async () => {
    if (!open) return { ok: false, status: 500, json: async () => ({}) }
    return { ok: true, json: async () => ({ vectors: [[1, 0, 0]], dim: 3 }) }
  })
  const client = createEmbedClient({ fetchImpl: impl, now: () => 0 })
  assert.equal(await client.embed(['a']), null)
  assert.equal(await client.embed(['b']), null)
  assert.equal(await client.embed(['c']), null)
  const before = calls.length
  open = true
  assert.equal(await client.embed(['d']), null, 'breaker must short-circuit')
  assert.equal(calls.length, before, 'no request while the breaker is open')
  assert.equal(client.status().breakerOpen, true)
})

test('a throwing fetch is fail-open and never propagates', async () => {
  const impl = async () => { throw new Error('ECONNREFUSED') }
  const client = createEmbedClient({ fetchImpl: impl })
  assert.equal(await client.embed(['a']), null)
  assert.match(client.status().lastError, /ECONNREFUSED/)
})

test('a cached vector from another dimension is not reused', async () => {
  let dim = 3
  const { impl } = makeFetch(async (url) => {
    if (url.endsWith('/health')) return { ok: true, json: async () => ({ ok: true, model: 'm', dim }) }
    return { ok: true, json: async () => ({ vectors: [Array(dim).fill(1)], dim }) }
  })
  const client = createEmbedClient({ fetchImpl: impl })
  await client.embed(['a'])
  dim = 4
  // The sidecar restarted with another model: health is what tells us.
  await client.health()
  const second = await client.embed(['a'])
  assert.equal(second.dim, 4)
  assert.equal(second.vectors[0].length, 4)
})

test('empty input never calls the sidecar', async () => {
  const { impl, calls } = makeFetch(async () => ({ ok: true, json: async () => ({ vectors: [], dim: 0 }) }))
  const client = createEmbedClient({ fetchImpl: impl })
  assert.deepEqual(await client.embed([]), { vectors: [], dim: 0 })
  assert.equal(calls.length, 0)
})
