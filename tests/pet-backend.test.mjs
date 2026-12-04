import assert from 'node:assert/strict'
import test from 'node:test'

import { createPetBackend, DSH_PET_ROUTE } from '../lib/pet-backend.js'

/** A fetch double that records each call and answers with the given JSON. */
function recorder(body = { ok: true }, status = 200) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null })
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return body },
    }
  }
  return { calls, impl }
}

test('off sends nothing', async () => {
  const { calls, impl } = recorder()
  const backend = createPetBackend({ kind: 'off', fetchImpl: impl })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 0)
})

test('dsh-pet posts to its broadcast route with pet and surface', async () => {
  const { calls, impl } = recorder({ ok: true })
  const backend = createPetBackend({
    kind: 'dsh-pet',
    endpoint: 'http://127.0.0.1:62143/',
    petName: 'main',
    durationMs: 5000,
    fetchImpl: impl,
  })
  const result = await backend.say({ text: '  有只大肥鱼在看我  ', imageUrl: 'http://x/frame.png' })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, new RegExp(`${DSH_PET_ROUTE}/broadcast\\?pet=main&surface=any$`))
  assert.deepEqual(calls[0].body, { text: '有只大肥鱼在看我', url: 'http://x/frame.png', duration: 5000 })
})

test('dsh-pet surfaces the plugin refusal reason', async () => {
  const { impl } = recorder({ ok: false, reason: 'pet-not-displayed', message: 'nope' })
  const backend = createPetBackend({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:1', fetchImpl: impl })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'nope')
})

test('webhook posts the neutral payload a custom renderer expects', async () => {
  const { calls, impl } = recorder({ ok: true })
  const backend = createPetBackend({ kind: 'webhook', endpoint: 'http://127.0.0.1:9000/say', fetchImpl: impl })
  const result = await backend.say({
    text: '画面亮了',
    imageUrl: 'http://x/frame.png',
    durationMs: 3000,
    meta: { source: 'game-companion', kind: 'reply' },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(calls[0].body, {
    text: '画面亮了',
    imageUrl: 'http://x/frame.png',
    durationMs: 3000,
    source: 'game-companion',
    kind: 'reply',
  })
})

test('dsh-pet can be asked to read the line aloud', async () => {
  const { calls, impl } = recorder({ ok: true })
  const backend = createPetBackend({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:1', fetchImpl: impl })
  await backend.say({ text: '注意镜子', speak: true })
  assert.equal(calls[0].body.speak, true)
})

test('an empty line is never sent', async () => {
  const { calls, impl } = recorder()
  const backend = createPetBackend({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:1', fetchImpl: impl })
  const result = await backend.say({ text: '   ' })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 0)
})

test('a network failure is reported, not thrown', async () => {
  const backend = createPetBackend({
    kind: 'webhook',
    endpoint: 'http://127.0.0.1:1/say',
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
  })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.match(result.error, /ECONNREFUSED/)
})
