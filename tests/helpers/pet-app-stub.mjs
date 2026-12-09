/**
 * A local stub of the standalone desktop pet's HTTP server for tests.
 * It records every request and never touches a real pet process.
 */
import { createServer } from 'node:http'

export async function startPetStub(t, options = {}) {
  const token = options.token ?? 'f'.repeat(48)
  const requireToken = options.requireToken !== false
  const captured = { messages: [], events: [], streams: [], statuses: 0, auth: [] }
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
        protocol: { name: 'dsh-pet-protocol', version: 1, minVersion: 1 },
        app: { name: 'dsh-standalone-pet', version: '1.0.0', profile: 'default' },
        instance: { installId: 'install-1', pid: 1234, startedAt: 1, readyAt: 2, uptimeMs: 1000 },
        server: { address: '127.0.0.1', port: options.port ?? 0, running: true, authRequired: requireToken },
        state: { visible: true, muted: false, speechAvailable: true, speechEngine: 'sapi' },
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
        return send(200, {
          ok: true,
          streamId: 'dsh-game-companion',
          generation: body.generation,
          seq: body.seq,
          cancelledUpTo: body.cancelled ? body.generation : -1,
          droppedMessages: body.cancelled ? 1 : 0,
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
    server.listen(options.port ?? 0, '127.0.0.1', resolve)
  })
  // A test may simulate the app going away and coming back: `close()` releases
  // the port now, and a later startPetStub({ port }) can take it again. The
  // registered hook tolerates an already-closed server.
  const close = async () => {
    if (!server.listening) return
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  t.after(close)
  return { server, port: server.address().port, token, captured, close }
}
