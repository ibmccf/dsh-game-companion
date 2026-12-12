/**
 * `petBackend=fish-withu`: the "鱼你一起" pet is a DSH plugin in the same Host
 * process, so the companion reaches it through the `fishWithU` service instead
 * of a loopback endpoint. These probes pin the two settings-page routes (status
 * and user-triggered test bubble) and the fact that neither needs a port, a
 * pairing token, or the watch being on.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'

/** Invoke one registered web route with a minimal Node request/response pair. */
function reply(handler, method, body) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), { method, socket: { remoteAddress: '127.0.0.1' } })
    let status
    try {
      handler(req, {
        writeHead(code) { status = code },
        end(value) { resolve({ status, value: typeof value === 'string' && value !== '' ? JSON.parse(value) : null }) },
      })
      if (body) {
        req.emit('data', JSON.stringify(body))
        req.emit('end')
      }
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
  const tools = new Map()
  const events = []
  const unload = []
  const store = { decisionLog: false, ocrEngine: 'off', captureMode: 'screen', ...initial }
  apply({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    systemPrompt: { section() {} },
    on(name, listener) { if (name === 'session/event') events.push(listener) },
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
    bind: id => tools.get('game_watch').execute({ action: 'bind' }, { agent: { session: { id }, followup() {} } }),
    async emit(id, type, data) {
      for (const listener of events) await listener({ header: { id } }, { type, data })
      await flush()
    },
    cleanup() { for (const off of unload) if (typeof off === 'function') off() },
  }
}

for (const delegate of [false, true]) {
  test(`chat reaches the watch pet before any wake, delegate=${delegate}`, { timeout: 5000 }, async t => {
    const outDir = await mkdtemp(join(tmpdir(), 'companion-chat-'))
    t.mock.method(CaptureAgent.prototype, 'start', async () => ({
      sourceMode: 'window', captureStatus: 'ok', hwnd: 23, pid: 47, w: 800, h: 600, title: 'fixture',
    }))
    t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
    const pet = fakePet()
    const host = harness(t, {
      outDir, captureMode: 'window', processName: 'fixture.exe', autoNotify: false, memoryEnabled: false,
      petBackend: 'fish-withu', petOnlyMarked: false, petChatReplyEnabled: false, petDelegateToPet: delegate,
    }, pet)
    const toggle = enabled => reply(host.routes.get('/dsh-game-companion/watch-toggle'), 'POST', { enabled })
    const ask = id => host.emit(id, 'user/message', { role: 'user', source: { kind: 'user' }, content: '你好' })
    const answer = (id, content) => host.emit(id, 'assistant/message', { role: 'assistant', content })
    try {
      await host.bind('watch')
      await answer('watch', '尚未开启')
      assert.equal((await toggle(true)).value.running, true)
      await ask('watch')
      await answer('other', '无关会话')
      await answer('watch', '普通回答。')
      assert.deepEqual(pet.says.map(s => s.text), ['普通回答。'])
      host.store.petOnlyMarked = true
      await ask('watch')
      await answer('watch', '偏好仍然关闭')
      assert.equal(pet.says.length, 1)
      host.store.petChatReplyEnabled = true
      await host.bind('new')
      await ask('new')
      await answer('watch', '旧会话')
      await host.emit('new', 'assistant/message', { message: { role: 'assistant', content: [
        { type: 'text', text: '第一段。' }, { type: 'thinking', text: '不应显示' },
        { type: 'text', text: '第二段。' },
      ] } })
      assert.equal(pet.says.length, 2)
      assert.match(pet.says[1].text, /^第一段。\s*第二段。$/)
    } finally {
      await toggle(false)
      host.cleanup()
      await rm(outDir, { recursive: true, force: true })
    }
  })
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
