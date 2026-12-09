import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_FRAME_BYTES,
  RETENTION_LIMITS,
  RETENTION_PRESETS,
  estimateDiskBytes,
  formatBytes,
  frameDiskWatermark,
  plannedFrameSeconds,
  isRetentionPreset,
  retentionMinutes,
  retentionPlan,
} from '../lib/retention.js'

test('the tiers are the three buttons plus custom', () => {
  assert.deepEqual(Object.keys(RETENTION_PRESETS), ['15m', '30m', '60m'])
  assert.equal(retentionMinutes('15m'), 15)
  assert.equal(retentionMinutes('60m'), 60)
  assert.equal(retentionMinutes('custom'), null)
  assert.equal(retentionMinutes('90m'), null)
  assert.equal(isRetentionPreset('30m'), true)
  assert.equal(isRetentionPreset('custom'), false)
  assert.equal(isRetentionPreset(undefined), false)
})

test('each tier lands on the number the cadence implies', () => {
  // 4 s per frame, 6 s per line, 2 s per event.
  assert.deepEqual(retentionPlan(15), {
    minutes: 15, keepFrames: 225, frameHistory: 225, keepTextEvents: 150, eventCapacity: 450,
  })
  assert.deepEqual(retentionPlan(30), {
    minutes: 30, keepFrames: 450, frameHistory: 450, keepTextEvents: 300, eventCapacity: 900,
  })
  assert.deepEqual(retentionPlan(60), {
    minutes: 60, keepFrames: 900, frameHistory: 900, keepTextEvents: 600, eventCapacity: 1800,
  })
})

test('a plan never leaves the bounds the page accepts', () => {
  // The 60-minute tier is well under the 4500-frame cap, so it stays exact.
  assert.equal(retentionPlan(60).keepFrames, 900)
  const long = retentionPlan(600)
  assert.equal(long.keepFrames, RETENTION_LIMITS.keepFrames)
  assert.equal(long.keepTextEvents, RETENTION_LIMITS.keepTextEvents)
  assert.equal(long.eventCapacity, RETENTION_LIMITS.eventCapacity)
  const tiny = retentionPlan(1)
  assert.equal(tiny.keepFrames, 15)
  assert.equal(tiny.keepTextEvents, 20)
  assert.equal(tiny.eventCapacity, 50)
})

test('the caps are sized for a five-hour long-form run', () => {
  // 5 h = 18 000 s: 4500 frames, 3000 lines, 9000 events.
  assert.deepEqual(retentionPlan(300), {
    minutes: 300, keepFrames: 4500, frameHistory: 4500, keepTextEvents: 3000, eventCapacity: 9000,
  })
  assert.equal(RETENTION_LIMITS.keepFrames, 4500)
})

test('denser capture grows the frame rings but not the text and event rings', () => {
  assert.equal(plannedFrameSeconds(3000, 1500), 4)
  assert.equal(plannedFrameSeconds(800, 1500), 1.8)
  assert.equal(plannedFrameSeconds(0, 1500), 1.5)
  assert.deepEqual(retentionPlan(15, plannedFrameSeconds(800)), {
    minutes: 15, keepFrames: 500, frameHistory: 500, keepTextEvents: 150, eventCapacity: 450,
  })
})

test('disk watermark distinguishes insufficient, sufficient and unknown space', () => {
  assert.equal(frameDiskWatermark(199, 100, 100).state, 'low')
  assert.equal(frameDiskWatermark(200, 100, 100).state, 'ok')
  assert.equal(frameDiskWatermark(null, 100, 100).state, 'unknown')
})

test('disk estimate only counts frames', () => {
  const plan = retentionPlan(60)
  assert.equal(estimateDiskBytes(plan, 414 * 1024), 900 * 414 * 1024)
  assert.equal(estimateDiskBytes(plan), 900 * DEFAULT_FRAME_BYTES)
  // A missing or nonsense sample falls back to the default instead of a wild number.
  assert.equal(estimateDiskBytes(plan, 0), 900 * DEFAULT_FRAME_BYTES)
  assert.equal(estimateDiskBytes({ keepFrames: 0 }, 1024), 0)
})

test('bytes are human sized', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(414 * 1024), '414 KB')
  assert.equal(formatBytes(Math.round(1.4 * 1024 * 1024)), '1.4 MB')
  assert.equal(formatBytes(900 * 414 * 1024), '364 MB')
  // A five-hour ring crosses into GB, which must not read as "1819 MB".
  assert.equal(formatBytes(4500 * 424035), '1.8 GB')
  assert.equal(formatBytes(-1), '0 B')
})
