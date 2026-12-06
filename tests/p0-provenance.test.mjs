import assert from 'node:assert/strict'
import test from 'node:test'
import { createCaptureProvenance } from '../lib/capture-provenance.js'
import { memorySpaceFromVideoTitle } from '../lib/memory-space.js'

const title = (pages, name = '游戏实况') => `${name} - 哔哩哔哩 和另外 ${pages} 个页面 - 个人 - Microsoft\u200b Edge`
const frame = (overrides = {}) => ({ sourceMode: 'window', captureStatus: 'ok', hwnd: 12, foreground: 12, pid: 4,
  title: title(1), w: 1280, h: 720, sampledAt: 1000, ...overrides })

test('a covered window is still the chosen source; screen mode and blocked frames are rejected', () => {
  const scope = createCaptureProvenance()
  scope.reset('window')
  assert.equal(scope.update(frame({ foreground: 17 })).state.status, 'ok')
  assert.equal(scope.accepts(frame({ foreground: 17 }), scope.token()), true)
  assert.equal(scope.update(frame({ sourceMode: 'screen' })).state.status, 'blocked')
  assert.equal(scope.update(frame({ captureStatus: 'blocked', captureReason: 'occluded' })).state.reason, 'occluded')
  assert.equal(scope.update(frame()).state.status, 'ok')
  assert.equal(scope.accepts(frame(), scope.token()), true)
})

test('target changes and a pause of the same target invalidate delayed OCR/notification work', () => {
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
