import assert from 'node:assert/strict'
import test from 'node:test'
import { createCaptureProvenance } from '../lib/capture-provenance.js'
import { memorySpaceFromVideoTitle } from '../lib/memory-space.js'

const title = (pages, name = '游戏实况') => `${name} - 哔哩哔哩 和另外 ${pages} 个页面 - 个人 - Microsoft\u200b Edge`
const frame = (overrides = {}) => ({ sourceMode: 'window', captureStatus: 'ok', hwnd: 12, foreground: 12, pid: 4,
  title: title(1), w: 1280, h: 720, sampledAt: 1000, ...overrides })

test('a covered window is still the chosen source; screen mode and failed frames are rejected', () => {
  const scope = createCaptureProvenance()
  scope.reset('window')
  assert.equal(scope.update(frame({ foreground: 17 })).state.status, 'ok')
  assert.equal(scope.accepts(frame({ foreground: 17 }), scope.token()), true)
  assert.equal(scope.update(frame({ sourceMode: 'screen' })).state.status, 'error')
  assert.equal(scope.update(frame({ captureStatus: 'blocked', captureReason: 'occluded' })).state.reason, 'occluded')
  assert.equal(scope.update(frame()).state.status, 'ok')
  assert.equal(scope.accepts(frame(), scope.token()), true)
})

test('target changes and a failed sample invalidate delayed OCR/notification work', () => {
  const scope = createCaptureProvenance()
  scope.reset('window')
  scope.update(frame())
  const old = scope.token()
  scope.update(frame({ captureStatus: 'blocked', foreground: 17, sampledAt: 0 }), 1500)
  scope.update(frame({ sampledAt: 2000 }))
  assert.equal(scope.valid(old), false)
  assert.equal(scope.accepts(frame(), scope.token()), false)
  assert.equal(scope.accepts(frame({ sampledAt: 2000 }), scope.token()), true)
  const restarted = scope.token()
  scope.update(frame({ hwnd: 14, pid: 5, foreground: 14, sampledAt: 3000 }))
  assert.equal(scope.valid(restarted), false)
  assert.equal(scope.accepts(frame({ sampledAt: 4000 }), scope.token()), false)
})

test('foreground changes alone do not invalidate delayed OCR or notification work', () => {
  const scope = createCaptureProvenance()
  scope.reset('window')
  scope.update(frame())
  const token = scope.token()
  scope.update(frame({ foreground: 17, sampledAt: 1500 }))
  assert.equal(scope.valid(token), true)
  assert.equal(scope.accepts(frame({ foreground: 17, sampledAt: 1500 }), scope.token()), true)
})

test('browser decorations do not fork memory; a genuinely different title invalidates work', () => {
  assert.equal(memorySpaceFromVideoTitle(title(1)), memorySpaceFromVideoTitle(title(4)))
  assert.notEqual(memorySpaceFromVideoTitle(title(1)), memorySpaceFromVideoTitle(title(1, '另一期')))
  const scope = createCaptureProvenance()
  scope.reset('window')
  scope.update(frame())
  const token = scope.token()
  scope.update(frame({ title: title(4), sampledAt: 2000 }))
  assert.equal(scope.valid(token), true)
  scope.update(frame({ title: title(4, '另一期'), sampledAt: 3000 }))
  assert.equal(scope.valid(token), false)
})

test('a window watch without a backend label stays BitBlt, exactly as before', () => {
  const scope = createCaptureProvenance()
  scope.reset('window')
  const { state } = scope.update(frame())
  assert.equal(state.backend, 'bitblt')
  assert.equal(state.source, 'bitblt')
  assert.equal(scope.accepts(frame(), scope.token()), true)
  // An explicit BitBlt label is the same source, not a different one.
  assert.equal(scope.accepts(frame({ backend: 'bitblt' }), scope.token()), true)
})

test('a WGC watch needs WGC-labelled samples and rejects BitBlt pixels', () => {
  const scope = createCaptureProvenance()
  scope.reset('window', 'wgc')
  assert.equal(scope.snapshot().backend, 'wgc')
  const blocked = scope.update(frame()).state
  assert.equal(blocked.status, 'error')
  assert.equal(blocked.reason, 'backend_mismatch')
  assert.equal(blocked.backend, 'wgc', 'the watch stays bound to the backend it asked for')
  assert.equal(scope.accepts(frame(), scope.token()), false)

  const accepted = scope.update(frame({ backend: 'wgc', sampledAt: 2000 })).state
  assert.equal(accepted.status, 'ok')
  assert.equal(accepted.source, 'wgc')
  assert.equal(scope.accepts(frame({ backend: 'wgc', sampledAt: 2500 }), scope.token()), true)
  // A delayed BitBlt frame must not ride on a WGC token either.
  assert.equal(scope.accepts(frame({ backend: 'bitblt', sampledAt: 2600 }), scope.token()), false)
})

test('a backend flip invalidates delayed work like a target change', () => {
  const scope = createCaptureProvenance()
  scope.reset('window', 'wgc')
  scope.update(frame({ backend: 'wgc' }))
  const token = scope.token()
  // A mismatch while the same window stays put still invalidates the token:
  // work queued against the WGC surface must not consume a BitBlt frame.
  scope.update(frame({ sampledAt: 1500 }))
  assert.equal(scope.valid(token), false)
  assert.equal(scope.accepts(frame({ backend: 'wgc', sampledAt: 2000 }), scope.token()), false)
  scope.update(frame({ backend: 'wgc', sampledAt: 3000 }))
  assert.equal(scope.accepts(frame({ backend: 'wgc', sampledAt: 3000 }), scope.token()), true)
})

test('screen mode has no window backend and keeps accepting unlabelled frames', () => {
  const scope = createCaptureProvenance()
  scope.reset('screen', 'wgc')
  assert.equal(scope.snapshot().backend, 'screen')
  assert.equal(scope.update(frame({ sourceMode: 'screen', hwnd: 0, pid: 0 })).state.status, 'ok')
  assert.equal(scope.accepts(frame({ sourceMode: 'screen' }), scope.token()), true)
})

test('reset coerces an unknown or missing backend to BitBlt, never to WGC', () => {
  for (const backend of [undefined, '', 'gdi', 'wgc2']) {
    const scope = createCaptureProvenance()
    scope.reset('window', backend)
    assert.equal(scope.snapshot().backend, 'bitblt')
  }
  const upper = createCaptureProvenance()
  upper.reset('window', ' WGC ')
  assert.equal(upper.snapshot().backend, 'wgc')
})
