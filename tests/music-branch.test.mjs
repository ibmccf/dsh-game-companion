import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createMusicBranch,
  describeMusic,
  MUSIC_QUEUE_LIMIT,
  normalizeMusicSettings,
  toCandidate,
} from '../lib/music-branch.js'

/** 一个只回放预设 JSON 的 fetch，同时记录每次请求。 */
function makeFetch(routes) {
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options })
    for (const route of routes) {
      const hit = route.match instanceof RegExp ? route.match.test(url) : url.includes(route.match)
      if (!hit) continue
      const payload = typeof route.body === 'function' ? route.body(url, options) : route.body
      return { json: async () => payload }
    }
    return { json: async () => ({ ok: false, error: 'unexpected ' + url }) }
  }
  fetchImpl.calls = calls
  return fetchImpl
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function startedPayload(extra = {}) {
  return {
    ok: true, epoch: 3, modelHash: 'sha256:abc', labelMapRev: 1,
    labelsCalibrated: false, modelReady: true, ...extra,
  }
}

function eventRow(id, overrides = {}) {
  return {
    id, kind: 'music-shadow', at: 1_000 + id * 2_500, model: 'mert_v1_95m',
    modelHash: 'sha256:abc', labelMapRev: 1, windowMs: 5000, windowStartMs: 0, windowEndMs: 5000,
    mode: 'probe', scores: {}, labels: [], musicPresent: 0.83, musicPresentSource: 'heuristic:tonal-sustain',
    decided: 'music', latencyMs: 310, queueDepth: 0, ...overrides,
  }
}

function shadowBranch(routes, settings = {}) {
  const logs = []
  const fetchImpl = makeFetch(routes)
  const branch = createMusicBranch({
    log: (row) => logs.push(row),
    settings: { musicMode: 'shadow', musicSidecarUrl: 'http://sidecar', ...settings },
    now: () => 10_000,
    fetch: fetchImpl,
  })
  return { branch, logs, fetchImpl }
}

test('off never spawns a sidecar and never polls', async () => {
  let spawned = 0
  const fetchImpl = makeFetch([])
  const branch = createMusicBranch({
    spawnSidecar: async () => { spawned += 1; return { baseUrl: 'http://spawned' } },
    settings: { musicMode: 'off' },
    fetch: fetchImpl,
  })
  const started = await branch.ensureStarted({ hwnd: '0x1A2B', pid: 42, streamId: 'win:0x1A2B' })
  assert.deepEqual(started, { state: 'off', epoch: 0 })
  assert.equal(spawned, 0)
  assert.deepEqual(await branch.poll(), [])
  assert.equal(fetchImpl.calls.length, 0)
  assert.equal(branch.snapshot().sidecar.spawned, false)
})

test('shadow spawns once with the contract arguments and starts the sidecar', async () => {
  let spawnRequest = null
  const fetchImpl = makeFetch([{ match: '/start', body: startedPayload() }])
  const branch = createMusicBranch({
    spawnSidecar: async (request) => { spawnRequest = request; return { baseUrl: 'http://spawned/' } },
    settings: { musicMode: 'shadow', musicHelper: 'C:\\x\\WindowAudioProbe.dll', musicPort: 8771 },
    now: () => 5_000,
    fetch: fetchImpl,
  })

  const started = await branch.ensureStarted({ hwnd: '0x1A2B', pid: 4242, streamId: 'win:0x1A2B' })
  assert.deepEqual(started, { state: 'running', epoch: 1 })
  assert.equal(spawnRequest.port, 8771)
  for (const flag of ['--port', '8771', '--host', '127.0.0.1', '--model', 'mert_v1_95m',
    '--window-ms', '5000', '--stride-ms', '2500', '--helper']) {
    assert.ok(spawnRequest.args.includes(flag), 'missing spawn arg ' + flag)
  }

  const startCall = fetchImpl.calls.find((call) => call.url.endsWith('/start'))
  assert.equal(startCall.url, 'http://spawned/start')
  const body = JSON.parse(startCall.options.body)
  assert.equal(body.source, 'window')
  assert.equal(body.hwnd, '0x1A2B')
  assert.equal(body.pid, 4242)
  assert.equal(body.model, 'mert_v1_95m')
  assert.equal(body.windowMs, 5000)
  assert.equal(body.strideMs, 2500)
  assert.equal(body.helper, 'C:\\x\\WindowAudioProbe.dll')

  // 同一个 streamId 再启动一次是复用，不能再起进程也不能再 /start。
  const again = await branch.ensureStarted({ hwnd: '0x1A2B', pid: 4242, streamId: 'win:0x1A2B' })
  assert.deepEqual(again, { state: 'running', epoch: 1 })
  assert.equal(branch.snapshot().stats.starts, 1)
  assert.equal(fetchImpl.calls.filter((call) => call.url.endsWith('/start')).length, 1)
  assert.equal(branch.snapshot().sidecar.spawned, true)
})

test('a failed /start reports failed state instead of throwing', async () => {
  const fetchImpl = makeFetch([{ match: '/start', body: { ok: false, error: 'helper missing' } }])
  const branch = createMusicBranch({
    settings: { musicMode: 'shadow', musicSidecarUrl: 'http://sidecar' },
    fetch: fetchImpl,
  })
  const started = await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  assert.equal(started.state, 'failed')
  assert.match(branch.snapshot().lastError, /helper missing/)
})

test('poll returns contract-shaped candidates exactly once', async () => {
  let served = 0
  const { branch, fetchImpl } = shadowBranch([
    { match: '/start', body: startedPayload() },
    {
      match: '/events',
      body: () => {
        served += 1
        if (served > 1) return { events: [], nextId: 3, epoch: 3 }
        return { events: [eventRow(1), eventRow(2, { decided: 'none', musicPresent: 0.2 })], nextId: 3, epoch: 3 }
      },
    },
  ])
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const rows = await branch.poll()
  assert.equal(rows.length, 2)
  assert.deepEqual(Object.keys(rows[0]).sort(),
    ['at', 'decided', 'eventId', 'label', 'latencyMs', 'mode', 'musicPresent', 'score', 'windowMs'])
  assert.equal(rows[0].eventId, 1)
  assert.equal(rows[0].musicPresent, 0.83)
  assert.equal(rows[0].label, '')
  assert.deepEqual(await branch.poll(), [])
  assert.equal(fetchImpl.calls.filter((call) => call.url.includes('/events')).length, 2)
})

test('a full queue drops the oldest events and accumulates the time gap', async () => {
  const events = Array.from({ length: MUSIC_QUEUE_LIMIT + 3 }, (_, index) => eventRow(index + 1))
  const { branch } = shadowBranch([
    { match: '/start', body: startedPayload() },
    { match: '/events', body: { events, nextId: events.length + 1, epoch: 3 } },
  ])
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const rows = await branch.poll()
  assert.equal(rows.length, MUSIC_QUEUE_LIMIT)
  assert.equal(rows[0].eventId, 4)
  assert.equal(rows[rows.length - 1].eventId, MUSIC_QUEUE_LIMIT + 3)
  const snapshot = branch.snapshot()
  assert.equal(snapshot.drops, 3)
  assert.equal(snapshot.gapMs, 3 * 5000)
})

test('poll ignores events from a stale sidecar epoch', async () => {
  const { branch } = shadowBranch([
    { match: '/start', body: startedPayload() },
    { match: '/events', body: { events: [eventRow(1)], nextId: 2, epoch: 99 } },
  ])
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  assert.deepEqual(await branch.poll(), [])
  assert.equal(branch.snapshot().lateDrops, 1)
})

test('noteStop clears the queue and later events of the old epoch are late', async () => {
  const pending = deferred()
  const routes = [
    { match: '/start', body: startedPayload() },
    { match: '/stop', body: { ok: true } },
    { match: '/events', body: () => pending.promise },
  ]
  const { branch, logs } = shadowBranch(routes)
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const inFlight = branch.poll()
  await branch.noteStop('screen-off')
  assert.equal(branch.snapshot().epoch, 2)
  assert.equal(branch.snapshot().state, 'idle')
  pending.resolve({ events: [eventRow(7)], nextId: 8, epoch: 3 })
  assert.deepEqual(await inFlight, [])
  assert.equal(branch.snapshot().lateDrops, 1)
  assert.equal(branch.snapshot().queueDepth, 0)
  assert.ok(logs.some((row) => row.event === 'stop' && row.decided === 'stopped:screen-off'))
})

test('decide returns would-* reasons without consuming quota in shadow mode', async () => {
  const { branch, logs } = shadowBranch([{ match: '/start', body: startedPayload() }])
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const loud = { eventId: 1, label: '', score: null, windowMs: 5000, latencyMs: 310, decided: 'music', musicPresent: 0.83 }
  const quiet = { eventId: 2, label: '', score: null, windowMs: 5000, latencyMs: 120, decided: 'none', musicPresent: 0.12 }

  assert.deepEqual(branch.decide(quiet, {}), { decision: 'would-suppress', reason: 'music-present-below:0.12' })
  assert.deepEqual(branch.decide(loud, { minGapMs: 0 }), { decision: 'would-wake', reason: 'music-present' })
  // 第二次在最小间隔内：同一个时钟，所以必须被压住。
  assert.equal(branch.decide(loud, { minGapMs: 60_000 }).decision, 'would-suppress')
  assert.equal(branch.decide(loud, { minGapMs: 0, quota: 0 }).reason, 'quota')
  assert.deepEqual(branch.decide(loud, { minGapMs: 0, baselineWake: true }),
    { decision: 'would-merge', reason: 'merge-with-baseline' })

  const decisionRows = logs.filter((row) => row.wouldDecide)
  assert.equal(decisionRows.length, 5)
  for (const row of decisionRows) {
    assert.equal(row.kind, 'music-shadow')
    assert.ok(['would-wake', 'would-merge', 'would-suppress'].includes(row.wouldDecide))
    assert.equal(typeof row.reason, 'string')
  }
  // 影子模式零玩家输出：这里唯一的出口就是日志。
  assert.equal(logs.every((row) => row.kind === 'music-shadow'), true)
})

test('attachToExistingDelivery attaches only in assist mode and only to an existing delivery', async () => {
  const shadow = shadowBranch([{ match: '/start', body: startedPayload() }])
  await shadow.branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const delivery = {}
  assert.deepEqual(shadow.branch.attachToExistingDelivery({ musicPresent: 0.83, decided: 'music' }, delivery),
    { attached: false, text: '', reason: 'mode-shadow' })
  assert.equal(delivery.musicNote, undefined)

  const assist = shadowBranch([{ match: '/start', body: startedPayload() }], { musicMode: 'assist' })
  await assist.branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const attached = assist.branch.attachToExistingDelivery({ musicPresent: 0.83, decided: 'music', mode: 'probe' }, delivery)
  assert.equal(attached.attached, true)
  assert.match(delivery.musicNote, /有可辨配乐/)
  assert.deepEqual(assist.branch.attachToExistingDelivery({ musicPresent: 0.83, decided: 'music' }, null),
    { attached: false, text: '', reason: 'no-delivery' })
  assert.deepEqual(assist.branch.attachToExistingDelivery({ musicPresent: 0.1, decided: 'none' }, {}),
    { attached: false, text: '', reason: 'no-music' })
})

test('applyConfig off stops the sidecar and resets state', async () => {
  const { branch, fetchImpl } = shadowBranch([
    { match: '/start', body: startedPayload() },
    { match: '/stop', body: { ok: true } },
  ])
  await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' })
  const snapshot = await branch.applyConfig({ musicMode: 'off' })
  assert.equal(snapshot.mode, 'off')
  assert.equal(snapshot.state, 'off')
  assert.equal(snapshot.epoch, 2)
  assert.ok(fetchImpl.calls.some((call) => call.url.endsWith('/stop')))
  assert.deepEqual(await branch.ensureStarted({ hwnd: '0x1', pid: 1, streamId: 'win:0x1' }),
    { state: 'off', epoch: 2 })
})

test('settings are clamped to the contract ranges and unknown modes become off', () => {
  const settings = normalizeMusicSettings({
    musicMode: 'loud', musicWindowMs: 100, musicStrideMs: 99999, musicLabels: ['a', '', 3],
  })
  assert.equal(settings.mode, 'off')
  assert.equal(settings.windowMs, 3000)
  assert.equal(settings.strideMs, 5000)
  assert.deepEqual(settings.labels, ['a', '3'])
})

test('labels accept an array or a comma string and never leak an empty label', () => {
  assert.deepEqual(normalizeMusicSettings({ musicLabels: '' }).labels, [])
  assert.deepEqual(normalizeMusicSettings({ musicLabels: '  ' }).labels, [])
  assert.deepEqual(normalizeMusicSettings({ musicLabels: 'electronic, orchestral ,,' }).labels,
    ['electronic', 'orchestral'])
  assert.deepEqual(normalizeMusicSettings({ musicLabels: [' ', 'piano'] }).labels, ['piano'])
})

test('candidate and description helpers keep probe mode free of genre claims', () => {
  const row = toCandidate(eventRow(5))
  assert.equal(row.label, '')
  assert.equal(row.score, null)
  assert.equal(describeMusic({ musicPresent: 0.83, decided: 'music', mode: 'probe' }), '音乐：有可辨配乐（探测分 0.83）')
  assert.equal(describeMusic({ musicPresent: 0.12, decided: 'none', mode: 'probe' }), '')
  assert.equal(describeMusic({ musicPresent: 0.62, decided: 'electronic(0.62)', label: 'electronic', mode: 'head' }),
    '音乐：electronic（0.62）')
})
