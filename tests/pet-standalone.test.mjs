import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { planEchoRegistration } from '../lib/pet-echo.js'
import {
  STANDALONE_LIFETIMES,
  STANDALONE_PROTOCOL_NAME,
  createPetBackend,
  readStandaloneAppConfig,
  resolveStandaloneSettings,
  standaloneConfigPath,
  standaloneLifetime,
} from '../lib/pet-backend.js'

const TOKEN = 'f'.repeat(48)

/**
 * A local stub of the standalone app's HTTP server. It records every request
 * so the backend is tested over a real socket, not only against a fetch double.
 */
async function startStub(t, options = {}) {
  const token = options.token ?? TOKEN
  const requireToken = options.requireToken !== false
  const captured = { messages: [], events: [], statuses: 0, auth: [], streams: [] }
  const handler = (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const authorization = String(request.headers.authorization || '')
    const send = (status, body) => {
      if (response.writableEnded) return
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (url.pathname === '/v1/status') {
      captured.statuses += 1
      if (options.onStatus) return options.onStatus(send)
      return send(200, {
        protocol: { name: STANDALONE_PROTOCOL_NAME, version: 1, minVersion: 1 },
        app: { name: 'dsh-standalone-pet', version: '1.0.0', profile: 'default' },
        instance: { installId: 'install-1', pid: 1234, startedAt: 1, readyAt: 2, uptimeMs: 1000 },
        server: { address: '127.0.0.1', port: options.port ?? 0, running: true, authRequired: requireToken },
        state: { visible: true, muted: false, speechAvailable: true, speechEngine: 'sapi', speechVoice: 'Huihui' },
        playback: { current: null, pending: 0, lastEventId: 0, dropCount: 0 },
        capabilities: { maxTextChars: 400, kinds: ['comment', 'hint', 'system', 'test', 'alert', 'narrative'] },
      })
    }
    const authed = !requireToken || authorization === 'Bearer ' + token
    if (!authed) return send(401, { ok: false, error: 'unauthorized', detail: 'missing or invalid bearer token' })
    if (url.pathname === '/v1/events') {
      captured.auth.push(authorization)
      const after = Number(url.searchParams.get('after') || 0)
      captured.events.push(after)
      const page = options.onEvents
        ? options.onEvents(after)
        : { events: [], next: after, last: 0, cursorReset: false, count: 0 }
      return send(200, page)
    }
    if (url.pathname.startsWith('/v1/streams/') && url.pathname.endsWith('/state') && request.method === 'POST') {
      captured.auth.push(authorization)
      let raw = ''
      request.on('data', (chunk) => { raw += chunk })
      request.on('end', () => {
        let body = null
        try { body = JSON.parse(raw) } catch { body = null }
        captured.streams.push(body)
        if (options.onStream) return options.onStream(body, send)
        return send(200, {
          ok: true,
          streamId: 'dsh-game-companion',
          generation: body.generation,
          seq: body.seq,
          cancelledUpTo: body.cancelled ? body.generation : -1,
          droppedMessages: body.cancelled ? 2 : 0,
          pending: 0,
        })
      })
      return
    }
    if (url.pathname === '/v1/messages' && request.method === 'POST') {
      captured.auth.push(authorization)
      let raw = ''
      request.on('data', (chunk) => { raw += chunk })
      request.on('end', () => {
        let body = null
        try { body = JSON.parse(raw) } catch { body = null }
        captured.messages.push(body)
        if (options.onMessage) return options.onMessage(body, send)
        return send(200, {
          accepted: true,
          duplicate: false,
          messageId: body.messageId,
          streamId: body.streamId,
          generation: body.generation,
          status: 'queued',
          lastEventId: 0,
        })
      })
      return
    }
    return send(404, { ok: false, error: 'not-found' })
  }
  const server = createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  return { server, port: server.address().port, token, captured }
}

/** A port that was open a moment ago and is now closed. */
async function closedPort(t) {
  const server = createServer(() => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('event-observed delivery registers echo at bubbleShown and speechStarted', () => {
  const plan = planEchoRegistration({
    delivery: { ok: true, shownAt: 1111, speechAt: 2222 },
    spoken: true,
    sentAt: 9999,
  })
  assert.equal(plan.mode, 'events')
  assert.equal(plan.reason, '')
  assert.deepEqual(plan.entries.map((entry) => [entry.at, entry.spoken, entry.basis]), [
    [1111, true, 'bubbleShown'],
  ])
  assert.equal(plan.speechAt, 2222, 'speechStarted only contributes the speech timing/flag')
})

test('a missing speechStarted never fabricates a spoken echo', () => {
  const plan = planEchoRegistration({
    delivery: { ok: true, shownAt: 1111, speechAt: 0 },
    spoken: true,
    sentAt: 9999,
  })
  assert.equal(plan.mode, 'events')
  assert.equal(plan.reason, 'speech-event-missing')
  assert.deepEqual(plan.entries.map((entry) => [entry.at, entry.spoken]), [[1111, false]])
})

test('event failure falls back to the send time and says why', () => {
  const plan = planEchoRegistration({
    delivery: { ok: false, reason: 'events-unauthorized' },
    spoken: true,
    sentAt: 777,
  })
  assert.equal(plan.mode, 'fallback')
  assert.equal(plan.reason, 'events-unauthorized')
  assert.deepEqual(plan.entries.map((entry) => [entry.at, entry.spoken, entry.basis]), [[777, true, 'send']])
  assert.equal(plan.shownAt, 0)
})

test('standalone sends the app protocol body and accepts the queued reply', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 800 })
  const expiresAt = Date.now() + 5000
  const result = await backend.say({
    text: '画面亮了',
    speak: true,
    expiresAt,
    animation: '被吓一跳',
    meta: { source: 'game-companion', kind: 'puzzle' },
  })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'queued')
  assert.match(result.messageId, /^p-[a-z0-9]+-[a-z0-9]+$/)
  const body = stub.captured.messages[0]
  assert.equal(body.text, '画面亮了')
  assert.equal(body.streamId, 'dsh-game-companion')
  assert.equal(body.generation, 1)
  assert.equal(body.kind, 'hint')
  assert.equal(body.speak, true)
  assert.equal(body.emotion, 'surprised')
  assert.equal(body.priority, 50)
  assert.equal(body.expiresAt, Math.round(expiresAt))
  assert.equal(stub.captured.auth[0], 'Bearer ' + stub.token)
})

test('waitForDelivery reports the bubbleShown and speechStarted moments', async (t) => {
  const stub = await startStub(t, {
    onEvents: (after) => {
      const messageId = stub.captured.messages[0]?.messageId
      if (messageId === undefined) return { events: [], next: after, last: 0, cursorReset: false, count: 0 }
      return {
        events: [
          { id: 1, ts: 1111, type: 'bubbleShown', messageId, segmentIndex: 0, text: '画面亮了' },
          { id: 2, ts: 2222, type: 'speechStarted', messageId, segmentIndex: 0 },
        ],
        next: 2,
        last: 2,
        cursorReset: false,
        count: 2,
      }
    },
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 800 })
  const result = await backend.say({ text: '画面亮了', speak: true })
  const delivery = await backend.waitForDelivery(result, { timeoutMs: 1000, intervalMs: 10, needSpeech: true })
  assert.equal(delivery.ok, true)
  assert.equal(delivery.shownAt, 1111)
  assert.equal(delivery.speechAt, 2222)
})

test('standalone 401 is a token error, not a throw', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: 'wrong-token', timeoutMs: 800 })
  const result = await backend.say({ text: '画面亮了' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'unauthorized')
  assert.equal(result.httpStatus, 401)
  const status = await backend.status()
  assert.equal(status.state, 'token-error')
  assert.equal(status.tokenSource, 'config')
})

test('a 409 stale generation is surfaced with the app detail', async (t) => {
  const stub = await startStub(t, {
    onMessage: (body, send) => send(409, {
      ok: false,
      error: 'stale-generation',
      detail: 'generation ' + body.generation + ' is not current',
      currentGeneration: 7,
    }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 800 })
  const result = await backend.say({ text: '画面亮了' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'conflict:stale-generation')
  assert.equal(result.httpStatus, 409)
  assert.equal(result.currentGeneration, 7)
})

test('410 expired and 413 too-long map to readable errors', async (t) => {
  const expired = await startStub(t, {
    onMessage: (body, send) => send(410, { ok: false, error: 'expired', detail: 'expiresAt already passed' }),
  })
  const expiredBackend = createPetBackend({ kind: 'standalone', port: expired.port, token: expired.token, timeoutMs: 500 })
  assert.equal((await expiredBackend.say({ text: '旧句子' })).error, 'expired')
  const tooLong = await startStub(t, {
    onMessage: (body, send) => send(413, { ok: false, error: 'text-too-long', detail: 'limit 400' }),
  })
  const tooLongBackend = createPetBackend({ kind: 'standalone', port: tooLong.port, token: tooLong.token, timeoutMs: 500 })
  assert.equal((await tooLongBackend.say({ text: '很长的句子' })).error, 'too-long')
})

test('a slow app is a timeout result, never a thrown error', async (t) => {
  const stub = await startStub(t, { onMessage: () => { /* never answer */ } })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 120 })
  const started = Date.now()
  const result = await backend.say({ text: '画面亮了' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'timeout')
  assert.equal(result.code, 'timeout')
  assert.ok(Date.now() - started < 1500, 'the send must not hang')
})

test('missing events leave the delivery unconfirmed so the caller can fall back', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  const result = await backend.say({ text: '画面亮了' })
  const delivery = await backend.waitForDelivery(result, { timeoutMs: 60, intervalMs: 10, needSpeech: false })
  assert.equal(delivery.ok, false)
  assert.equal(delivery.reason, 'timeout')
  const plan = planEchoRegistration({ delivery, spoken: false, sentAt: 4242 })
  assert.equal(plan.mode, 'fallback')
  assert.deepEqual(plan.entries.map((entry) => [entry.at, entry.spoken, entry.basis]), [[4242, false, 'send']])
})

test('an empty token is filled from the app config file', async (t) => {
  const stub = await startStub(t)
  const root = await mkdtemp(join(tmpdir(), 'pet-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configPath = join(root, 'config.json')
  await writeFile(configPath, JSON.stringify({ port: stub.port, token: stub.token, requireToken: true }))
  const resolved = await resolveStandaloneSettings({ configPath })
  assert.equal(resolved.port, stub.port)
  assert.equal(resolved.token, stub.token)
  assert.equal(resolved.tokenSource, 'app-config')
  assert.equal(resolved.portSource, 'app-config')
  const backend = createPetBackend({ kind: 'standalone', configPath, timeoutMs: 800 })
  const result = await backend.say({ text: '画面亮了' })
  assert.equal(result.ok, true)
  assert.equal(stub.captured.auth[0], 'Bearer ' + stub.token)
})

test('a missing token and a missing config are reported, not silently sent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pet-config-empty-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const configPath = join(root, 'absent.json')
  const read = await readStandaloneAppConfig({ configPath })
  assert.equal(read.found, false)
  assert.match(read.error, /ENOENT|no such file/i)
  const backend = createPetBackend({ kind: 'standalone', port: 17890, token: '', configPath, timeoutMs: 200 })
  const result = await backend.say({ text: '画面亮了' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'token-missing')
  assert.match(result.detail, /standaloneToken/)
})

test('status distinguishes connected, protocol mismatch, token error and not running', async (t) => {
  const connected = await startStub(t)
  const connectedBackend = createPetBackend({ kind: 'standalone', port: connected.port, token: connected.token, timeoutMs: 500 })
  const okStatus = await connectedBackend.status()
  assert.equal(okStatus.state, 'connected')
  assert.equal(okStatus.protocol.name, STANDALONE_PROTOCOL_NAME)
  assert.equal(okStatus.tokenSource, 'config')
  assert.equal(okStatus.instance.readyAt, 2, 'readiness comes from the nested instance block')
  assert.equal(okStatus.server.running, true)
  assert.equal(okStatus.appState.speechAvailable, true)
  assert.equal(okStatus.playback.pending, 0)

  const mismatch = await startStub(t, {
    onStatus: (send) => send(200, { protocol: { name: 'other-protocol', version: 9 } }),
  })
  const mismatchBackend = createPetBackend({ kind: 'standalone', port: mismatch.port, token: mismatch.token, timeoutMs: 500 })
  assert.equal((await mismatchBackend.status()).state, 'protocol-mismatch')

  const tokenError = await startStub(t)
  const wrongToken = createPetBackend({ kind: 'standalone', port: tokenError.port, token: 'x', timeoutMs: 500 })
  assert.equal((await wrongToken.status()).state, 'token-error')

  const port = await closedPort(t)
  const notRunning = createPetBackend({ kind: 'standalone', port, token: 'x', timeoutMs: 500 })
  assert.equal((await notRunning.status()).state, 'not-running')
})

test('kind mapping covers the six app kinds and sanitizes unknown values', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 800 })
  const mapping = [
    ['reply', 'comment'],
    ['puzzle', 'hint'],
    ['system', 'system'],
    ['test', 'test'],
    ['alert', 'alert'],
    ['narrative', 'narrative'],
    ['bogus', 'comment'],
  ]
  for (let index = 0; index < mapping.length; index += 1) {
    const result = await backend.say({ text: '第' + index + '句连接测试', meta: { kind: mapping[index][0] } })
    assert.equal(result.ok, true)
  }
  assert.deepEqual(stub.captured.messages.map((message) => message.kind), mapping.map((pair) => pair[1]))
})

test('a bubbleShown emitted before the HTTP reply is still found', async (t) => {
  const stub = await startStub(t, {
    onMessage: (body, send) => send(200, {
      accepted: true,
      messageId: body.messageId,
      streamId: body.streamId,
      generation: body.generation,
      status: 'queued',
      lastEventId: 10,
    }),
    onEvents: (after) => {
      const messageId = stub.captured.messages[0]?.messageId
      if (messageId === undefined) return { events: [], next: after, last: 10, cursorReset: false, count: 0 }
      if (after >= 10) return { events: [], next: after, last: 10, cursorReset: false, count: 0 }
      return {
        events: [{ id: 9, ts: 3333, type: 'bubbleShown', messageId }],
        next: 10,
        last: 10,
        cursorReset: false,
        count: 1,
      }
    },
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  const result = await backend.say({ text: '回声时序' })
  const delivery = await backend.waitForDelivery(result, { timeoutMs: 600, intervalMs: 10, needSpeech: false })
  assert.equal(delivery.ok, true, 'the cursor past the event must not hide the bubbleShown')
  assert.equal(delivery.shownAt, 3333)
})

test('an app-side invalid-kind rejection is surfaced, not retried', async (t) => {
  const stub = await startStub(t, {
    onMessage: (body, send) => send(400, { ok: false, error: 'invalid-kind', detail: 'unknown kind' }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  const result = await backend.say({ text: '连接测试', meta: { kind: 'alert' } })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'invalid-kind')
  assert.equal(result.httpStatus, 400)
  assert.equal(stub.captured.messages.length, 1, 'a rejected message must not be retried')
})

test('updateStream sends lease renewal and explicit cancellation', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, streamId: 'dsh-game-companion' })
  const renew = await backend.updateStream({ generation: 3, seq: 7, leaseMs: 3000 })
  assert.equal(renew.ok, true)
  assert.equal(renew.generation, 3)
  assert.equal(renew.seq, 7)
  assert.deepEqual(stub.captured.streams[0], { generation: 3, seq: 7, leaseMs: 3000 })

  const cancel = await backend.updateStream({ generation: 3, seq: 8, leaseMs: 0, cancelled: true, reason: 'watch-stop' })
  assert.equal(cancel.ok, true)
  assert.equal(cancel.cancelledUpTo, 3)
  assert.equal(cancel.droppedMessages, 2)
  assert.deepEqual(stub.captured.streams[1], {
    generation: 3,
    seq: 8,
    leaseMs: 0,
    cancelled: true,
    reason: 'watch-stop',
  })
})

test('status reports starting when the app is reachable but not ready', async (t) => {
  const stub = await startStub(t, {
    onStatus: (send) => send(200, {
      protocol: { name: STANDALONE_PROTOCOL_NAME, version: 1, minVersion: 1 },
      server: { running: true, authRequired: true },
      app: { name: 'dsh-standalone-pet' },
    }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  const status = await backend.status()
  assert.equal(status.state, 'starting')
  assert.equal(status.ok, false)
})

test('line lifetimes live in one table', () => {
  assert.deepEqual(STANDALONE_LIFETIMES.reply, { startByMs: 8000, expiresAtMs: 20000 })
  assert.deepEqual(STANDALONE_LIFETIMES.puzzle, { startByMs: 15000, expiresAtMs: 45000 })
  assert.deepEqual(STANDALONE_LIFETIMES.wake, { startByMs: 12000, expiresAtMs: 30000 })
  assert.deepEqual(standaloneLifetime('puzzle'), STANDALONE_LIFETIMES.puzzle)
  assert.deepEqual(standaloneLifetime('unknown'), STANDALONE_LIFETIMES.reply)
})

test('standaloneConfigPath honours the explicit override and LOCALAPPDATA', () => {
  assert.equal(standaloneConfigPath({ configPath: 'C:\\pets\\config.json' }), 'C:\\pets\\config.json')
  assert.equal(standaloneConfigPath({ localAppData: 'C:\\Users\\x\\AppData\\Local' }), join('C:\\Users\\x\\AppData\\Local', 'dsh-standalone-pet', 'config.json'))
})

test('probe reports connected with one status request and no events poll', async (t) => {
  const stub = await startStub(t)
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  const result = await backend.probe()
  assert.deepEqual(result, { state: 'connected', ok: true, detail: '' })
  assert.equal(stub.captured.statuses, 1, 'a probe is exactly one GET /v1/status')
  assert.equal(stub.captured.events.length, 0, 'probe must not poll /v1/events for an auth answer')
  assert.equal(stub.captured.auth.length, 0, 'probe sends no bearer token and no authed request')
})

test('probe maps an unauthorized status to token-error', async (t) => {
  const stub = await startStub(t, {
    onStatus: (send) => send(401, { ok: false, error: 'unauthorized' }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  assert.deepEqual(await backend.probe(), { state: 'token-error', ok: false, detail: 'unauthorized' })
})

test('probe maps a failing status route to error', async (t) => {
  const stub = await startStub(t, {
    onStatus: (send) => send(500, { ok: false, error: 'boom' }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  assert.deepEqual(await backend.probe(), { state: 'error', ok: false, detail: 'status HTTP 500' })
})

test('probe reports starting while the app instance is not ready', async (t) => {
  const readyAtZero = await startStub(t, {
    onStatus: (send) => send(200, {
      protocol: { name: STANDALONE_PROTOCOL_NAME, version: 1, minVersion: 1 },
      server: { running: true },
      instance: { readyAt: 0 },
    }),
  })
  const notReady = createPetBackend({ kind: 'standalone', port: readyAtZero.port, token: readyAtZero.token, timeoutMs: 500 })
  assert.deepEqual(await notReady.probe(), { state: 'starting', ok: false, detail: 'app not ready' })

  const noInstance = await startStub(t, {
    onStatus: (send) => send(200, {
      protocol: { name: STANDALONE_PROTOCOL_NAME, version: 1, minVersion: 1 },
      server: { running: true },
    }),
  })
  const missing = createPetBackend({ kind: 'standalone', port: noInstance.port, token: noInstance.token, timeoutMs: 500 })
  assert.equal((await missing.probe()).state, 'starting', 'no instance block means not ready yet')
})

test('probe reports a protocol mismatch', async (t) => {
  const stub = await startStub(t, {
    onStatus: (send) => send(200, { protocol: { name: 'other-protocol', version: 9 } }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  assert.deepEqual(await backend.probe(), {
    state: 'protocol-mismatch',
    ok: false,
    detail: 'protocol other-protocol v9',
  })
})

test('probe reports not-running when the app server says it is stopped', async (t) => {
  const stub = await startStub(t, {
    onStatus: (send) => send(200, {
      protocol: { name: STANDALONE_PROTOCOL_NAME, version: 1, minVersion: 1 },
      server: { running: false },
      instance: { readyAt: 2 },
    }),
  })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 500 })
  assert.deepEqual(await backend.probe(), { state: 'not-running', ok: false, detail: 'server.running=false' })
})

test('probe times out into not-running instead of throwing', async (t) => {
  const stub = await startStub(t, { onStatus: () => { /* never answer */ } })
  const backend = createPetBackend({ kind: 'standalone', port: stub.port, token: stub.token, timeoutMs: 100 })
  const started = Date.now()
  const result = await backend.probe()
  assert.deepEqual(result, { state: 'not-running', ok: false, detail: 'timeout' })
  assert.ok(Date.now() - started < 1500, 'the probe must not hang waiting for a status reply')
})

test('probe maps a refused connection to not-running', async (t) => {
  const port = await closedPort(t)
  const backend = createPetBackend({ kind: 'standalone', port, token: 'x', timeoutMs: 500 })
  const result = await backend.probe()
  assert.equal(result.state, 'not-running')
  assert.equal(result.ok, false)
  assert.match(result.detail, /ECONNREFUSED/)
})

test('probe never reads the app config', async (t) => {
  const stub = await startStub(t)
  let reads = 0
  const backend = createPetBackend({
    kind: 'standalone',
    port: stub.port,
    token: '',
    configPath: 'C:\\pets\\config.json',
    readFileImpl: async () => { reads += 1; return '{}' },
    timeoutMs: 500,
  })
  assert.equal((await backend.probe()).state, 'connected')
  assert.equal(reads, 0, 'probe must stay light: no settings resolution, no config read')
})
