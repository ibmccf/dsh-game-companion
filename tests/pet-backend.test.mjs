import assert from 'node:assert/strict'
import test from 'node:test'

import { createPetBackend, createStandaloneSettingsCache, DSH_PET_ROUTE } from '../lib/pet-backend.js'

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

/** A deterministic clock for the settings-cache TTL tests. */
function fakeClock(start = 1000) {
  let value = start
  return {
    now: () => value,
    advance(ms) { value += ms },
  }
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
  // HTTP 200 with body.ok=false is a refusal, not a transport error: the extra
  // fields are what delivery-outcome needs to score it as a soft failure.
  assert.equal(result.code, 'soft-fail')
  assert.equal(result.httpStatus, 200)
  assert.equal(result.softFail, true)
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
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(calls[0].body, {
    text: '画面亮了',
    imageUrl: 'http://x/frame.png',
    durationMs: 3000,
    source: 'game-companion',
    kind: 'reply',
  })
})

test('a webhook 5xx carries its HTTP status for the delivery classifier', async () => {
  const { impl } = recorder({ error: 'upstream down' }, 500)
  const backend = createPetBackend({ kind: 'webhook', endpoint: 'http://127.0.0.1:9000/say', fetchImpl: impl })
  const result = await backend.say({ text: '肥鱼在吗' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upstream down')
  assert.equal(result.code, 'http-500')
  assert.equal(result.httpStatus, 500)
  assert.equal(result.softFail, undefined, 'a 5xx is a hard failure, not a soft one')
})

test('a webhook 200 with ok:false is judged a soft failure', async () => {
  const { impl } = recorder({ ok: false, error: 'listener-busy' })
  const backend = createPetBackend({ kind: 'webhook', endpoint: 'http://127.0.0.1:9000/say', fetchImpl: impl })
  const result = await backend.say({ text: '肥鱼在吗' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'listener-busy')
  assert.equal(result.code, 'soft-fail')
  assert.equal(result.httpStatus, 200)
  assert.equal(result.softFail, true)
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
  assert.equal(result.code, 'network')
})

test('a dsh-pet 5xx is a hard failure with its status', async () => {
  const { impl } = recorder({ ok: false, error: 'broadcast-failed' }, 503)
  const backend = createPetBackend({ kind: 'dsh-pet', endpoint: 'http://127.0.0.1:1', fetchImpl: impl })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'broadcast-failed')
  assert.equal(result.code, 'http-503')
  assert.equal(result.httpStatus, 503)
  assert.equal(result.softFail, false)
})

test('the settings cache resolves once inside its TTL', async () => {
  let resolutions = 0
  const cache = createStandaloneSettingsCache({ resolve: async () => ({ n: ++resolutions }), ttlMs: 5000 })
  const first = await cache.get()
  const second = await cache.get()
  assert.equal(resolutions, 1)
  assert.equal(second, first, 'the cached settings object is reused, not copied')
})

test('the settings cache resolves again after its TTL expires', async () => {
  const clock = fakeClock(1000)
  let resolutions = 0
  const cache = createStandaloneSettingsCache({
    resolve: async () => ({ n: ++resolutions }),
    ttlMs: 5000,
    now: clock.now,
  })
  await cache.get()
  clock.advance(4999)
  await cache.get()
  assert.equal(resolutions, 1, 'still inside the TTL')
  clock.advance(2)
  await cache.get()
  assert.equal(resolutions, 2, 'the TTL is counted from the successful resolution')
})

test('invalidate forces the settings cache to resolve again', async () => {
  let resolutions = 0
  const cache = createStandaloneSettingsCache({ resolve: async () => ({ n: ++resolutions }), ttlMs: 60000 })
  await cache.get()
  cache.invalidate()
  assert.deepEqual(cache.peek(), { cached: null, at: 0, ageMs: 0 })
  const next = await cache.get()
  assert.equal(resolutions, 2)
  assert.equal(next.n, 2)
})

test('force bypasses a warm settings cache once and refreshes it', async () => {
  let resolutions = 0
  const cache = createStandaloneSettingsCache({ resolve: async () => ({ n: ++resolutions }), ttlMs: 60000 })
  await cache.get()
  const forced = await cache.get({ force: true })
  assert.equal(forced.n, 2)
  const cached = await cache.get()
  assert.equal(cached, forced, 'the forced resolution becomes the new cached value')
  assert.equal(resolutions, 2)
})

test('concurrent gets share one resolution', async () => {
  let resolutions = 0
  let release
  const gate = new Promise((resolveGate) => { release = resolveGate })
  const cache = createStandaloneSettingsCache({
    resolve: async () => {
      resolutions += 1
      await gate
      return { n: resolutions }
    },
    ttlMs: 60000,
  })
  const pending = [cache.get(), cache.get(), cache.get()]
  await Promise.resolve()
  assert.equal(resolutions, 1, 'the burst started exactly one resolution')
  release()
  const results = await Promise.all(pending)
  assert.equal(resolutions, 1)
  assert.equal(results[0], results[1])
  assert.equal(results[1], results[2])
})

test('the settings cache reads getOptions when it resolves, not when created', async () => {
  let marker = 'first'
  const seen = []
  const cache = createStandaloneSettingsCache({
    getOptions: () => ({ marker }),
    resolve: async (options) => {
      seen.push(options.marker)
      return { marker: options.marker }
    },
    ttlMs: 60000,
  })
  assert.deepEqual(await cache.get(), { marker: 'first' })
  marker = 'second'
  assert.deepEqual(await cache.get(), { marker: 'first' }, 'a warm cache does not re-read the source')
  cache.invalidate()
  assert.deepEqual(await cache.get(), { marker: 'second' }, 'the changed option is adopted after invalidate')
  assert.deepEqual(seen, ['first', 'second'])
})

test('a failed resolution is not cached and is retried', async () => {
  let attempts = 0
  const cache = createStandaloneSettingsCache({
    resolve: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('config unreadable')
      return { ok: true }
    },
    ttlMs: 60000,
  })
  await assert.rejects(cache.get(), /config unreadable/)
  assert.equal(cache.peek().cached, null, 'no bad value is left in the cache')
  assert.deepEqual(await cache.get(), { ok: true })
  assert.equal(attempts, 2, 'the next get resolves again')
})

test('peek reports the cached settings without resolving', async () => {
  const clock = fakeClock(1000)
  let resolutions = 0
  const cache = createStandaloneSettingsCache({
    resolve: async () => ({ n: ++resolutions }),
    ttlMs: 5000,
    now: clock.now,
  })
  assert.deepEqual(cache.peek(), { cached: null, at: 0, ageMs: 0 })
  const settings = await cache.get()
  clock.advance(120)
  assert.equal(cache.peek().cached, settings)
  assert.equal(cache.peek().at, 1000)
  assert.equal(cache.peek().ageMs, 120)
  assert.equal(resolutions, 1, 'peek never resolves')
})

test('a shared settingsCache makes repeated sends read the app config once', async () => {
  let reads = 0
  const configPath = 'C:\\pets\\config.json'
  const readFileImpl = async () => {
    reads += 1
    return JSON.stringify({ port: 17890, token: 'a'.repeat(48), requireToken: true })
  }
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return {
      ok: true,
      status: 200,
      async json() { return { accepted: true, status: 'queued', lastEventId: 0 } },
    }
  }
  const settingsCache = createStandaloneSettingsCache({
    getOptions: () => ({ configPath, readFileImpl }),
    ttlMs: 60000,
  })
  const backend = createPetBackend({ kind: 'standalone', settingsCache, fetchImpl })
  assert.equal((await backend.say({ text: '第一句' })).ok, true)
  assert.equal((await backend.say({ text: '第二句' })).ok, true)
  assert.equal(reads, 1, 'both sends share one settings resolution, so one config read')
  // A new backend over the same cache also reuses it. Without the injection
  // each instance resolves its own settings (one app-config read per backend),
  // which is what the plugin did on every lease tick and every bubble.
  const secondBackend = createPetBackend({ kind: 'standalone', settingsCache, fetchImpl })
  assert.equal((await secondBackend.say({ text: '第三句' })).ok, true)
  assert.equal(reads, 1, 'a new backend reuses the cached settings')
  assert.equal(calls.length, 3)
})

/** The in-process pet service dsh-fish-withu provides, with a call log. */
function petService(result = { shown: true, chunks: 1 }) {
  const calls = []
  return {
    calls,
    service: {
      async say(text, options) {
        calls.push({ text, options })
        return result
      },
    },
  }
}

test('fish-withu calls the in-process pet service instead of HTTP', async () => {
  const { calls, service } = petService()
  const fetchImpl = async () => { throw new Error('must not be called') }
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => service, fetchImpl })
  const result = await backend.say({ text: '  她回头了  ', interrupt: true })
  assert.equal(result.ok, true)
  assert.equal(result.chunks, 1)
  assert.deepEqual(calls, [{ text: '她回头了', options: { interrupt: true } }])
})

test('fish-withu reports a missing pet plugin as a soft refusal', async () => {
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => null })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-loaded')
  assert.equal(result.softFail, true, 'a missing plugin is a refusal, not a transport fault')
})

test('fish-withu keeps a closed pet page visible as its own code', async () => {
  const backend = createPetBackend({
    kind: 'fish-withu',
    fishWithU: () => ({ async say() { throw new Error('桌宠页面未连接') } }),
  })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-connected')
  assert.equal(result.error, '桌宠页面未连接')
  assert.equal(result.softFail, true)
})

test('fish-withu treats a refused bubble as a soft failure', async () => {
  const { service } = petService({ shown: false, chunks: 0 })
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => service })
  const result = await backend.say({ text: 'hi' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-shown')
  assert.equal(result.softFail, true)
})

test('fish-withu never asks the pet to show an empty line', async () => {
  const { calls, service } = petService()
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => service })
  const result = await backend.say({ text: '   ' })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 0)
})

test('fish-withu forwards the per-line emotion she documents', async () => {
  const { calls, service } = petService()
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => service })
  const result = await backend.say({ text: '她回头了', emotion: 'surprised' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls[0].options, { interrupt: false, emotion: 'surprised' })
})

test('fish-withu resolves the service on every send, so a reload is picked up', async () => {
  let current = null
  const backend = createPetBackend({ kind: 'fish-withu', fishWithU: () => current })
  assert.equal((await backend.say({ text: '第一句' })).code, 'not-loaded')
  const { calls, service } = petService()
  current = service
  assert.equal((await backend.say({ text: '第二句' })).ok, true)
  assert.equal(calls.length, 1)
})
