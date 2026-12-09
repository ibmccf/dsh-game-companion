/**
 * Pet health: one state every pet caller reads, and the newest line held while
 * the standalone app is away.
 *
 * The scenario behind these tests is the 2026-12-09 wiring: the stream lease
 * (1 s), the settings page and a failed delivery each probed the app on their
 * own schedule, so the page and the bubble path could report opposite verdicts
 * about the same moment; after a drop the line that arrived during the outage
 * was discarded. Every test injects the clock and a controllable probe, so no
 * real timer or socket is involved and each transition is pinned directly.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { PET_HEALTH_STATES, createOfflineHold, createPetHealth } from '../lib/pet-health.js'

/** A clock the test moves by hand. */
function fakeClock(start = 0) {
  let time = start
  return {
    now: () => time,
    set: (value) => {
      time = value
    },
    advance: (ms) => {
      time += ms
    },
  }
}

/** A probe that always returns the same answer and counts calls. */
function fixedProbe(answer) {
  const calls = []
  return {
    calls,
    probe: () => {
      calls.push(true)
      return answer
    },
  }
}

/** A probe whose answers the test resolves by hand, one queued resolver per call. */
function manualProbe() {
  const calls = []
  return {
    calls,
    probe: () =>
      new Promise((resolve) => {
        calls.push(resolve)
      }),
    resolve: (value) => calls[calls.length - 1](value),
  }
}

test('状态词汇是冻结的单一来源', () => {
  assert.equal(Object.isFrozen(PET_HEALTH_STATES), true)
  assert.deepEqual(PET_HEALTH_STATES, {
    unknown: 'unknown',
    connected: 'connected',
    starting: 'starting',
    notRunning: 'not-running',
    tokenError: 'token-error',
    protocolMismatch: 'protocol-mismatch',
    error: 'error',
  })
})

test('初始状态是 unknown、离线且 stale', () => {
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: () => 1000 })
  const view = health.peek()
  assert.equal(view.state, PET_HEALTH_STATES.unknown)
  assert.equal(view.online, false)
  assert.equal(view.at, 0)
  assert.equal(view.ageMs, 0)
  assert.equal(view.stale, true)
  assert.equal(view.detail, '')
  assert.equal(health.polling(), false)
})

test('首次 ensure 探活一次并置 connected，TTL 内复用缓存', async () => {
  const clock = fakeClock(1000)
  const probe = fixedProbe({ state: 'connected', ok: true })
  const health = createPetHealth({ probe: probe.probe, now: clock.now, ttlMs: 2000 })

  const first = await health.ensure()
  assert.equal(probe.calls.length, 1)
  assert.equal(first.state, PET_HEALTH_STATES.connected)
  assert.equal(first.online, true)
  assert.equal(first.at, 1000)
  assert.equal(first.ageMs, 0)

  clock.advance(1999)
  const cached = await health.ensure()
  assert.equal(probe.calls.length, 1)
  assert.equal(cached.state, PET_HEALTH_STATES.connected)
  assert.equal(cached.ageMs, 1999)

  clock.advance(2)
  await health.ensure()
  assert.equal(probe.calls.length, 2)
})

test('并发两次 ensure 共享同一次探活', async () => {
  const clock = fakeClock()
  const probe = manualProbe()
  const health = createPetHealth({ probe: probe.probe, now: clock.now })

  const first = health.ensure()
  const second = health.ensure()
  assert.equal(probe.calls.length, 1)
  assert.equal(first, second)
  assert.equal(health.polling(), true)

  probe.resolve({ state: 'connected', ok: true })
  assert.equal((await first).state, PET_HEALTH_STATES.connected)
  assert.equal((await second).state, PET_HEALTH_STATES.connected)
  assert.equal(health.polling(), false)
})

test('在途探活期间 force 也只共享同一次探活', async () => {
  const probe = manualProbe()
  const health = createPetHealth({ probe: probe.probe, now: () => 1000 })

  const first = health.ensure()
  const forced = health.ensure({ force: true })
  assert.equal(probe.calls.length, 1)
  assert.equal(first, forced)

  probe.resolve({ state: 'connected', ok: true })
  assert.equal((await first).state, PET_HEALTH_STATES.connected)
})

test('force 绕过 TTL 重新探活', async () => {
  const clock = fakeClock(1000)
  const probe = fixedProbe({ state: 'connected', ok: true })
  const health = createPetHealth({ probe: probe.probe, now: clock.now })

  await health.ensure()
  await health.ensure()
  assert.equal(probe.calls.length, 1)

  clock.advance(10)
  await health.ensure({ force: true })
  assert.equal(probe.calls.length, 2)
})

test('非 connected 的结论不受 TTL 限制，每次 ensure 都重探', async () => {
  const clock = fakeClock(1000)
  const offline = fixedProbe({ state: 'not-running', ok: false, detail: 'ECONNREFUSED' })
  const health = createPetHealth({ probe: offline.probe, now: clock.now, ttlMs: 60_000 })

  await health.ensure()
  await health.ensure()
  await health.ensure()
  assert.equal(offline.calls.length, 3)

  // starting 同样不是「可以缓存」的结论：等它 ready 的节奏就是探活节奏。
  const starting = fixedProbe({ state: 'starting', ok: false })
  const booting = createPetHealth({ probe: starting.probe, now: clock.now, ttlMs: 60_000 })
  await booting.ensure()
  await booting.ensure()
  assert.equal(starting.calls.length, 2)
})

test('状态变化才触发 onFlip，并报告 from/to/afterMs', async () => {
  const clock = fakeClock(100)
  const flips = []
  let answer = { state: 'not-running', ok: false, detail: 'ECONNREFUSED' }
  const health = createPetHealth({
    probe: () => answer,
    now: clock.now,
    onFlip: (flip) => flips.push(flip),
  })

  await health.ensure()
  assert.deepEqual(flips, [{ from: PET_HEALTH_STATES.unknown, to: PET_HEALTH_STATES.notRunning, detail: 'ECONNREFUSED', afterMs: 0 }])

  clock.set(5100)
  await health.ensure()
  assert.equal(flips.length, 1)

  answer = { state: 'connected', ok: true }
  clock.set(6600)
  await health.ensure()
  assert.equal(flips.length, 2)
  assert.deepEqual(flips[1], { from: PET_HEALTH_STATES.notRunning, to: PET_HEALTH_STATES.connected, detail: '', afterMs: 1500 })
})

test('超过 staleMs 后 peek 标记 stale', async () => {
  const clock = fakeClock(1000)
  const health = createPetHealth({ probe: () => ({ state: 'connected', ok: true }), now: clock.now, staleMs: 10_000 })
  await health.ensure()

  assert.equal(health.peek().stale, false)
  clock.set(11_000)
  assert.equal(health.peek().ageMs, 10_000)
  assert.equal(health.peek().stale, false)
  clock.set(11_001)
  assert.equal(health.peek().stale, true)
})

test('probe 直接给出的状态词汇被采用，未知状态归 error', async () => {
  const clock = fakeClock(1000)
  const starting = createPetHealth({
    probe: () => ({ state: 'starting', ok: false, detail: 'app not ready' }),
    now: clock.now,
  })
  const booting = await starting.ensure()
  assert.equal(booting.state, PET_HEALTH_STATES.starting)
  assert.equal(booting.online, false)
  assert.equal(booting.detail, 'app not ready')

  const mismatch = createPetHealth({ probe: () => ({ state: 'protocol-mismatch', ok: false }), now: clock.now })
  assert.equal((await mismatch.ensure()).state, PET_HEALTH_STATES.protocolMismatch)

  const unknown = createPetHealth({ probe: () => ({ state: 'nonsense', ok: false }), now: clock.now })
  assert.equal((await unknown.ensure()).state, PET_HEALTH_STATES.error)
})

test('probe 抛同步错或 reject 都落到 error，ensure 不向外抛', async () => {
  const sync = createPetHealth({
    probe: () => {
      throw new Error('boom')
    },
    now: () => 1000,
  })
  const syncSeen = await sync.ensure()
  assert.equal(syncSeen.state, PET_HEALTH_STATES.error)
  assert.equal(syncSeen.detail, 'boom')
  assert.equal(sync.polling(), false)

  const asyncProbe = createPetHealth({ probe: () => Promise.reject(new Error('nope')), now: () => 1000 })
  const asyncSeen = await asyncProbe.ensure()
  assert.equal(asyncSeen.state, PET_HEALTH_STATES.error)
  assert.equal(asyncSeen.detail, 'nope')
})

test('onFlip 抛错不影响调用方', async () => {
  const health = createPetHealth({
    probe: () => ({ state: 'connected', ok: true }),
    now: () => 1000,
    onFlip: () => {
      throw new Error('listener broke')
    },
  })
  const seen = await health.ensure()
  assert.equal(seen.state, PET_HEALTH_STATES.connected)
  assert.equal(health.peek().online, true)
})

test('reset 丢弃在途探活的迟到结果', async () => {
  const clock = fakeClock(1000)
  const flips = []
  const probe = manualProbe()
  const health = createPetHealth({ probe: probe.probe, now: clock.now, onFlip: (flip) => flips.push(flip) })

  const pending = health.ensure()
  assert.equal(health.polling(), true)
  health.reset()
  probe.resolve({ state: 'connected', ok: true })
  const seen = await pending
  assert.equal(seen.state, PET_HEALTH_STATES.unknown)
  assert.equal(seen.at, 0)
  assert.deepEqual(flips, [])
  assert.equal(health.polling(), false)

  const again = health.ensure()
  assert.equal(probe.calls.length, 2)
  probe.resolve({ state: 'connected', ok: true })
  assert.equal((await again).state, PET_HEALTH_STATES.connected)
  assert.deepEqual(flips, [{ from: PET_HEALTH_STATES.unknown, to: PET_HEALTH_STATES.connected, detail: '', afterMs: 0 }])
})

test('noteResult 把已有结果折算成在线状态', () => {
  const clock = fakeClock(1000)
  const flips = []
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: clock.now, onFlip: (flip) => flips.push(flip) })

  health.noteResult({ ok: true, httpStatus: 200 })
  assert.equal(health.peek().state, PET_HEALTH_STATES.connected)
  assert.equal(health.peek().online, true)
  assert.equal(health.peek().at, 1000)
  assert.equal(flips.length, 1)
  assert.equal(flips[0].from, PET_HEALTH_STATES.unknown)

  // 409/413/429 说明进程在并且回了话：冲突、太长、限流都不是掉线。
  health.noteResult({ ok: false, httpStatus: 409, code: 'conflict:generation' })
  assert.equal(health.peek().state, PET_HEALTH_STATES.connected)
  health.noteResult({ ok: false, httpStatus: 429 })
  assert.equal(health.peek().state, PET_HEALTH_STATES.connected)
  assert.equal(flips.length, 1)
})

test('noteResult 把 401 判成 token-error', () => {
  const clock = fakeClock(1000)
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: clock.now })
  health.noteResult({ ok: false, httpStatus: 401, error: 'unauthorized' })

  const view = health.peek()
  assert.equal(view.state, PET_HEALTH_STATES.tokenError)
  assert.equal(view.online, false)
  assert.equal(view.detail, 'unauthorized')
  assert.equal(view.at, 1000)
})

test('noteResult 只把网络类失败判成 not-running', () => {
  const clock = fakeClock(1000)
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: clock.now })
  health.noteResult({ ok: true })

  health.noteResult({ ok: false, code: 'ECONNREFUSED' })
  assert.equal(health.peek().state, PET_HEALTH_STATES.notRunning)
  assert.equal(health.peek().detail, 'ECONNREFUSED')

  health.noteResult({ ok: false, error: 'connect ECONNREFUSED 127.0.0.1:17890' })
  assert.equal(health.peek().state, PET_HEALTH_STATES.notRunning)

  health.noteResult({ ok: false, code: 'timeout' })
  assert.equal(health.peek().detail, 'timeout')

  health.noteResult({ ok: false, code: 'settings' })
  assert.equal(health.peek().state, PET_HEALTH_STATES.notRunning)
})

test('noteResult 对无信息的失败既不换状态也不更新观测时间', () => {
  const clock = fakeClock(1000)
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: clock.now })
  health.noteResult({ ok: true })

  clock.set(9000)
  health.noteResult({ ok: false, error: 'weird-refusal' })
  const view = health.peek()
  assert.equal(view.state, PET_HEALTH_STATES.connected)
  assert.equal(view.at, 1000)
  assert.equal(view.ageMs, 8000)
})

test('noteResult 也接受 status() 的完整状态结果', () => {
  const clock = fakeClock(1000)
  const flips = []
  const health = createPetHealth({
    probe: () => ({ state: 'connected' }),
    now: clock.now,
    onFlip: (flip) => flips.push(flip),
  })

  health.noteResult({ state: 'not-running', ok: false, detail: 'ECONNREFUSED' })
  const view = health.peek()
  assert.equal(view.state, PET_HEALTH_STATES.notRunning)
  assert.equal(view.online, false)
  assert.equal(view.detail, 'ECONNREFUSED')
  assert.deepEqual(flips, [
    { from: PET_HEALTH_STATES.unknown, to: PET_HEALTH_STATES.notRunning, detail: 'ECONNREFUSED', afterMs: 0 },
  ])

  clock.set(3000)
  health.noteResult({ state: 'connected', ok: true })
  assert.equal(health.peek().online, true)
  assert.equal(health.peek().at, 3000)
  assert.equal(flips.length, 2)
  assert.equal(flips[1].afterMs, 2000)
})

test('noteResult 忽略非对象结果', () => {
  const health = createPetHealth({ probe: () => ({ state: 'connected' }), now: () => 1000 })
  for (const bad of [null, undefined, 'connected', 42, true]) health.noteResult(bad)
  assert.equal(health.peek().state, PET_HEALTH_STATES.unknown)
  assert.equal(health.peek().at, 0)
})

test('离线单槽只保留最新一句，并记住最初进槽时间', () => {
  const clock = fakeClock(5000)
  const hold = createOfflineHold({ now: clock.now })

  const first = hold.hold({ text: '第一句' })
  assert.deepEqual(first, { entry: { text: '第一句' }, overwritten: 0, count: 1 })
  assert.deepEqual(hold.state(), { entry: { text: '第一句' }, count: 1, since: 5000 })

  clock.set(7000)
  const second = hold.hold({ text: '第二句' })
  assert.equal(second.overwritten, 1)
  assert.equal(second.entry.text, '第二句')
  assert.equal(second.count, 1)
  assert.deepEqual(hold.state(), { entry: { text: '第二句' }, count: 1, since: 5000 })
})

test('take 取出最新一句并清空单槽', () => {
  const clock = fakeClock(5000)
  const hold = createOfflineHold({ now: clock.now })
  assert.equal(hold.take(), null)

  hold.hold({ text: '第一句' })
  hold.hold({ text: '第二句' })
  assert.equal(hold.take().text, '第二句')
  assert.deepEqual(hold.state(), { entry: null, count: 0, since: 0 })
  assert.equal(hold.take(), null)
})

test('clear 清空并返回旧那句', () => {
  const clock = fakeClock(5000)
  const hold = createOfflineHold({ now: clock.now })
  hold.hold({ text: '旧句' })
  assert.equal(hold.clear().text, '旧句')
  assert.deepEqual(hold.state(), { entry: null, count: 0, since: 0 })
  assert.equal(hold.clear(), null)
})

test('非对象或空文本进不了单槽', () => {
  const hold = createOfflineHold({ now: () => 1000 })
  for (const bad of [null, undefined, '一句话', 42, {}, { text: '' }, { text: '   ' }]) {
    assert.equal(hold.hold(bad), null)
  }
  assert.deepEqual(hold.state(), { entry: null, count: 0, since: 0 })
})
