import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'
import { startPetStub } from './helpers/pet-app-stub.mjs'

function reply(handler, method, body) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), { method, socket: { remoteAddress: '127.0.0.1' } })
    let status
    try {
      handler(req, { writeHead(code) { status = code }, end(value) { resolve({ status, value: JSON.parse(value) }) } })
      if (body) { req.emit('data', JSON.stringify(body)); req.emit('end') }
    } catch (error) { reject(error) }
  })
}

/** Poll `check()` until it returns something truthy or the deadline passes. */
async function waitFor(check, timeoutMs = 6000, stepMs = 100) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, stepMs))
  }
  return null
}

/** Host-shaped harness; only the web routes are needed for these probes. */
function harness(t, initial) {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const tools = new Map()
  const routes = new Map()
  const unload = []
  const store = { decisionLog: false, ocrEngine: 'off', captureMode: 'screen', ...initial }
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    systemPrompt: { section() {} },
    on() {},
    effect(register) { unload.push(register()) },
    inject(dependencies, register) {
      if (!dependencies.includes('webServer')) return
      register({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
    },
    get() { return undefined },
  }, store)
  return {
    store,
    routes,
    tools,
    cleanup() { for (const off of unload) if (typeof off === 'function') off() },
  }
}

test('host proxies standalone status and test bubble with the watch off', async (t) => {
  const stub = await startPetStub(t, {
    onEvents: () => {
      const messageId = stub.captured.messages[0]?.messageId
      if (messageId === undefined) return { events: [], next: 0, last: 0, cursorReset: false, count: 0 }
      return {
        events: [{ id: 1, ts: 4321, type: 'bubbleShown', messageId, text: '独立桌宠连接正常' }],
        next: 1,
        last: 1,
        cursorReset: false,
        count: 1,
      }
    },
  })
  const host = harness(t, {
    petBackend: 'standalone',
    standalonePort: stub.port,
    standaloneToken: stub.token,
  })
  try {
    const status = await reply(host.routes.get('/dsh-game-companion/pet-standalone/status'), 'GET')
    assert.equal(status.status, 200)
    assert.equal(status.value.state, 'connected')
    assert.equal(status.value.tokenSource, 'config')
    assert.equal(status.value.protocol.name, 'dsh-pet-protocol')

    const tested = await reply(host.routes.get('/dsh-game-companion/pet-standalone/test'), 'POST', {})
    assert.equal(tested.status, 200)
    assert.equal(tested.value.ok, true)
    assert.equal(tested.value.shown, true)
    assert.equal(tested.value.delivery, 'event')
    assert.equal(stub.captured.messages.length, 1)
    assert.equal(stub.captured.messages[0].text, '独立桌宠连接正常')
    assert.equal(stub.captured.messages[0].kind, 'test')
    assert.equal(stub.captured.messages[0].speak, false)
  } finally {
    host.cleanup()
  }
})

test('the watch lease renews every second and the stop cancels the generation', async (t) => {
  const stub = await startPetStub(t)
  t.mock.method(CaptureAgent.prototype, 'start', async () => ({
    ok: true, captureStatus: 'ok', sourceMode: 'screen', w: 640, h: 360, sampledAt: Date.now(), captureReason: '',
  }))
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const host = harness(t, {
    petBackend: 'standalone',
    standalonePort: stub.port,
    standaloneToken: stub.token,
  })
  try {
    const toggle = host.routes.get('/dsh-game-companion/watch-toggle')
    const on = await reply(toggle, 'POST', { enabled: true })
    assert.equal(on.value.running, true)
    await new Promise((resolve) => setTimeout(resolve, 1400))
    const renew = stub.captured.streams.find((state) => state !== null && state.cancelled !== true)
    assert.ok(renew, 'a lease renewal must reach the app')
    assert.equal(renew.leaseMs, 3000)
    assert.ok(renew.seq >= 1)

    const off = await reply(toggle, 'POST', { enabled: false })
    assert.equal(off.value.running, false)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const cancel = stub.captured.streams.find((state) => state !== null && state.cancelled === true)
    assert.ok(cancel, 'stopping the watch must explicitly cancel, not wait for the lease')
    assert.ok(cancel.generation >= renew.generation, 'the cancelled generation must be the active one')
    assert.ok(cancel.seq > renew.seq, 'stream seq must keep increasing')
  } finally {
    host.cleanup()
  }
})

test('host reports token errors and a missing app without throwing', async (t) => {
  const stub = await startPetStub(t)
  const wrong = harness(t, { petBackend: 'standalone', standalonePort: stub.port, standaloneToken: 'wrong-token' })
  try {
    const status = await reply(wrong.routes.get('/dsh-game-companion/pet-standalone/status'), 'GET')
    assert.equal(status.value.state, 'token-error')
    const tested = await reply(wrong.routes.get('/dsh-game-companion/pet-standalone/test'), 'POST', {})
    assert.equal(tested.value.ok, false)
    assert.equal(tested.value.state, 'token-error')
    assert.equal(stub.captured.messages.length, 0, 'a test bubble must not be sent without auth')
  } finally {
    wrong.cleanup()
  }

  // A closed port: the status route answers not-running instead of hanging.
  const server = createServer(() => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  const offline = harness(t, { petBackend: 'standalone', standalonePort: port, standaloneToken: 'x' })
  try {
    const status = await reply(offline.routes.get('/dsh-game-companion/pet-standalone/status'), 'GET')
    assert.equal(status.value.state, 'not-running')
  } finally {
    offline.cleanup()
  }
})

test('one status probe primes the cached availability that game_watch reports', async (t) => {
  // The settings page and the delivery path used to form independent opinions
  // of "is the pet there". Now the page's probe is an observation the status
  // tool reads back from the same cache, with no second request.
  const server = createServer(() => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  const host = harness(t, { petBackend: 'standalone', standalonePort: port, standaloneToken: 'x' })
  try {
    const status = await reply(host.routes.get('/dsh-game-companion/pet-standalone/status'), 'GET')
    assert.equal(status.value.state, 'not-running')
    const tool = host.tools.get('game_watch')
    assert.ok(tool, 'game_watch is registered')
    const state = await tool.execute({ action: 'status' }, {})
    assert.equal(state.pet.health.state, 'not-running')
    assert.equal(state.pet.health.online, false)
    assert.equal(state.pet.health.stale, false, 'the page probe is a fresh observation')
    assert.ok(state.pet.delivery, 'the delivery ledger still rides along')
  } finally {
    host.cleanup()
  }
})

test('a watch notices the app leaving and coming back, and resumes the lease', async (t) => {
  // Reserve a port and give it back: the watch starts against a closed app, then
  // the same port is taken by the stub — that is exactly the "pet closed for a
  // while, then reopened" case, without a real desktop pet.
  const probe = createServer(() => {})
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  const token = 'a'.repeat(48)

  t.mock.method(CaptureAgent.prototype, 'start', async () => ({
    ok: true, captureStatus: 'ok', sourceMode: 'screen', w: 640, h: 360, sampledAt: Date.now(), captureReason: '',
  }))
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const host = harness(t, { petBackend: 'standalone', standalonePort: port, standaloneToken: token })
  try {
    const toggle = host.routes.get('/dsh-game-companion/watch-toggle')
    await reply(toggle, 'POST', { enabled: true })
    const tool = host.tools.get('game_watch')

    const offline = await waitFor(async () => {
      const state = await tool.execute({ action: 'status' }, {})
      return state.pet?.health?.online === false && state.pet.health.stale === false ? state : null
    })
    assert.ok(offline, 'the closed app must be reported as not running')
    assert.equal(offline.pet.health.state, 'not-running')
    assert.equal(offline.pet.delivery.held, undefined, 'nothing is held before a line was composed')

    // The app comes back on the same port: the 2 s probe is what notices it,
    // not a delivery attempt.
    const stub = await startPetStub(t, { port, token })
    const online = await waitFor(async () => {
      const state = await tool.execute({ action: 'status' }, {})
      return state.pet?.health?.online === true ? state : null
    })
    assert.ok(online, 'recovery must come from the health probe')

    const renewed = await waitFor(async () => stub.captured.streams.length > 0, 3000)
    assert.ok(renewed, 'recovery renews the stream lease immediately')

    const off = await reply(toggle, 'POST', { enabled: false })
    assert.equal(off.value.running, false)
  } finally {
    host.cleanup()
  }
})
