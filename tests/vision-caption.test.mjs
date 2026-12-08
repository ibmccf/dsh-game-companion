import assert from 'node:assert/strict'
import test from 'node:test'
import { createCaptionTracker } from '../lib/vision-caption.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a caption is reused only for the frame it was made from', async () => {
  let clock = 1000
  const tracker = createCaptionTracker({ ttlMs: 5000, graceMs: 50, now: () => clock })
  let calls = 0
  const run = async () => { calls += 1; return { ok: true, caption: '门开着', reason: 'ok' } }
  assert.deepEqual(await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run }), { status: 'ok', caption: '门开着' })
  assert.equal(calls, 1)
  assert.equal(tracker.peek('a.png', 1), '门开着')
  assert.deepEqual(await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run }), { status: 'cached', caption: '门开着' })
  assert.equal(calls, 1, 'a cached caption costs no second inference')
  // A new frame, and a re-used path with a different sampling time, are both misses.
  assert.equal(tracker.peek('b.png', 1), '')
  assert.equal(tracker.peek('a.png', 2), '')
  clock += 5001
  assert.equal(tracker.peek('a.png', 1), '', 'an old caption expires')
})

test('the grace window bounds how long a wake waits for a slow model', async () => {
  const tracker = createCaptionTracker({ ttlMs: 60_000, graceMs: 5 })
  let release
  const slow = () => new Promise((resolve) => { release = resolve })
  const pending = await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run: slow })
  assert.deepEqual(pending, { status: 'pending', caption: '' }, 'the wake goes out without a caption')
  release({ ok: true, caption: '走廊尽头有个人' })
  await tick()
  assert.equal(tracker.peek('a.png', 1), '走廊尽头有个人', 'the late answer is kept for the next wake')
})

test('one inference at a time: a second frame never starts a competing call', async () => {
  const tracker = createCaptionTracker({ ttlMs: 60_000, graceMs: 0 })
  let calls = 0
  let release
  const run = () => { calls += 1; return new Promise((resolve) => { release = resolve }) }
  const first = tracker.attempt({ framePath: 'a.png', sampledAt: 1, run })
  await tick()
  const second = await tracker.attempt({ framePath: 'b.png', sampledAt: 2, run })
  assert.equal(second.status, 'busy')
  assert.equal(calls, 1)
  release({ ok: true, caption: '旧画面' })
  const settled = await first
  assert.equal(settled.status, 'pending', 'an expired grace window does not turn into a blocking wait')
  await tick()
  assert.equal(tracker.peek('a.png', 1), '旧画面', 'the finished answer is cached for the next wake')
})

test('a failed or empty answer is not cached', async () => {
  const tracker = createCaptionTracker({ ttlMs: 60_000, graceMs: 50 })
  const failed = await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run: async () => ({ ok: false, reason: 'offline' }) })
  assert.deepEqual({ status: failed.status, reason: failed.reason }, { status: 'failed', reason: 'offline' })
  assert.equal(failed.caption, '')
  assert.equal(tracker.peek('a.png', 1), '')
  const empty = await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run: async () => ({ ok: true, caption: '   ' }) })
  assert.equal(empty.status, 'failed')
  assert.equal(tracker.peek('a.png', 1), '')
  const thrown = await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run: async () => { throw new Error('boom') } })
  assert.equal(thrown.status, 'failed')
})

test('reset cancels the in-flight inference and drops the cache', async () => {
  const tracker = createCaptionTracker({ ttlMs: 60_000, graceMs: 0 })
  let aborted = false
  const run = (signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { aborted = true; resolve({ ok: false, reason: 'aborted' }) }, { once: true })
  })
  await tracker.attempt({ framePath: 'a.png', sampledAt: 1, run })
  tracker.reset()
  await tick()
  assert.equal(aborted, true)
  assert.equal(tracker.peek('a.png', 1), '')
})
