/**
 * `petBackend=fish-withu`: the "鱼你一起" pet is a DSH plugin in the same Host
 * process, so the companion reaches it through the `fishWithU` service instead
 * of a loopback endpoint. These probes pin the two settings-page routes (status
 * and user-triggered test bubble) and the fact that neither needs a port, a
 * pairing token, or the watch being on.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'

/** Invoke one registered web route with a minimal Node request/response pair. */
function reply(handler, method) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), { method, socket: { remoteAddress: '127.0.0.1' } })
    let status
    try {
      handler(req, {
        writeHead(code) { status = code },
        end(value) { resolve({ status, value: typeof value === 'string' && value !== '' ? JSON.parse(value) : null }) },
      })
    } catch (error) { reject(error) }
  })
}

/** A fake dsh-fish-withu service; `say` records every bubble. */
function fakePet({ ready = true, running = true } = {}) {
  const says = []
  return {
    says,
    async say(text, options) {
      says.push({ text, options })
      return { id: says.length, chunks: 1, dropped: 0, shown: true }
    },
    status() {
      return { config: {}, status: { running, ready, error: '', platform: 'win32', voices: [] } }
    },
    clear() {},
  }
}

/**
 * Host-shaped harness. `pet` is what ctx.get('fishWithU') answers, so a missing
 * pet plugin is just `pet: null`.
 */
function harness(t, initial, pet) {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const routes = new Map()
  const unload = []
  const store = { decisionLog: false, ocrEngine: 'off', captureMode: 'screen', ...initial }
  apply({
    tools: { register() {} },
    systemPrompt: { section() {} },
    on() {},
    effect(register) { unload.push(register()) },
    inject(dependencies, register) {
      if (!dependencies.includes('webServer')) return
      register({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
    },
    get(name) { return name === 'fishWithU' ? pet : undefined },
  }, store)
  return {
    store,
    routes,
    cleanup() { for (const off of unload) if (typeof off === 'function') off() },
  }
}

test('the status route reports the loaded fish-withu pet and its window', async (t) => {
  const pet = fakePet()
  const host = harness(t, { petBackend: 'fish-withu' }, pet)
  try {
    const status = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/status'), 'GET')
    assert.equal(status.status, 200)
    assert.equal(status.value.loaded, true)
    assert.equal(status.value.state, 'connected')
    assert.equal(status.value.running, true)
    assert.equal(status.value.ready, true)
  } finally {
    host.cleanup()
  }
})

test('the status route says "not-loaded" when the pet plugin is absent', async (t) => {
  const host = harness(t, { petBackend: 'fish-withu' }, null)
  try {
    const status = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/status'), 'GET')
    assert.equal(status.status, 200)
    assert.equal(status.value.loaded, false)
    assert.equal(status.value.state, 'not-loaded')
    assert.match(status.value.error, /dsh-fish-withu/)
  } finally {
    host.cleanup()
  }
})

test('a ready pet with a closed window reports "starting", not connected', async (t) => {
  const pet = fakePet({ ready: false, running: true })
  const host = harness(t, { petBackend: 'fish-withu' }, pet)
  try {
    const status = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/status'), 'GET')
    assert.equal(status.value.state, 'starting')
    assert.equal(status.value.ok, false)
  } finally {
    host.cleanup()
  }
})

test('the test route sends one shaped bubble through the in-process service', async (t) => {
  const pet = fakePet()
  const host = harness(t, { petBackend: 'fish-withu' }, pet)
  try {
    const sent = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/test'), 'POST')
    assert.equal(sent.status, 200)
    assert.equal(sent.value.ok, true)
    assert.equal(sent.value.shown, true)
    assert.equal(pet.says.length, 1)
    assert.equal(pet.says[0].text, '鱼你一起连接正常')
    assert.equal(pet.says[0].options.interrupt, true)
  } finally {
    host.cleanup()
  }
})

test('the test route refuses politely when the pet plugin is not loaded', async (t) => {
  const host = harness(t, { petBackend: 'fish-withu' }, null)
  try {
    const sent = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/test'), 'POST')
    assert.equal(sent.status, 200)
    assert.equal(sent.value.ok, false)
    assert.equal(sent.value.state, 'not-loaded')
  } finally {
    host.cleanup()
  }
})

test('the fish-withu routes are loopback-only and method-checked', async (t) => {
  const pet = fakePet()
  const host = harness(t, { petBackend: 'fish-withu' }, pet)
  try {
    const getTest = await reply(host.routes.get('/dsh-game-companion/pet-fish-withu/test'), 'GET')
    assert.equal(getTest.status, 405)
    const remote = await new Promise((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: 'GET', socket: { remoteAddress: '10.0.0.2' } })
      host.routes.get('/dsh-game-companion/pet-fish-withu/status')(req, {
        writeHead(code) { this.code = code },
        end(value) { resolve({ code: this.code, body: JSON.parse(value) }) },
      })
    })
    assert.equal(remote.code, 403)
    assert.equal(remote.body.loaded, false)
    assert.equal(pet.says.length, 0)
  } finally {
    host.cleanup()
  }
})
