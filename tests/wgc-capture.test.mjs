import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import {
  DEFAULT_WINDOW_CAPTURE_BACKEND,
  WINDOW_CAPTURE_BACKENDS,
  WGC_MIN_WINDOWS_BUILD,
  available,
  createWgcCapture,
  isWindowCaptureBackend,
  normalizeWindowCaptureBackend,
  probeWgcCapability,
  wgcHelperCandidates,
  windowsBuildFromRelease,
} from '../lib/wgc-capture.js'

test('a missing helper is an explicit unsupported reason, not an error', () => {
  const probe = probeWgcCapability({ platform: 'win32', release: '10.0.22631.4169', helperExists: false })
  assert.equal(probe.backend, 'wgc')
  assert.equal(probe.available, false)
  assert.equal(probe.code, 'helper_missing')
  assert.match(probe.reason, /未安装窗口采集组件/u)
  assert.equal(probe.osBuild, 22631)
  assert.equal(probe.helperPresent, false)
  assert.equal(available({ platform: 'win32', release: '10.0.22631.4169', helperExists: false }), false)
})

test('the backend is Windows only, even if a stray helper file exists elsewhere', () => {
  const probe = probeWgcCapability({ platform: 'darwin', release: '23.0.0', helperExists: true })
  assert.equal(probe.available, false)
  assert.equal(probe.code, 'unsupported_platform')
  assert.match(probe.reason, /只支持 Windows/u)
})

test('an old Windows build disables the backend only when a helper is present', () => {
  const old = probeWgcCapability({ platform: 'win32', release: '10.0.17134.1', helperExists: true })
  assert.equal(old.available, false)
  assert.equal(old.code, 'os_too_old')
  assert.match(old.reason, new RegExp(String(WGC_MIN_WINDOWS_BUILD), 'u'))
  const modern = probeWgcCapability({ platform: 'win32', release: '10.0.' + WGC_MIN_WINDOWS_BUILD + '.1', helperExists: true })
  assert.equal(modern.available, true)
  assert.equal(modern.code, 'available')
  assert.equal(modern.reason, '')
})

test('release parsing tolerates junk without inventing a build', () => {
  assert.equal(windowsBuildFromRelease('10.0.19045.5737'), 19045)
  assert.equal(windowsBuildFromRelease(' 10.0.19045 '), 19045)
  assert.equal(windowsBuildFromRelease('Windows 10 Pro'), 0)
  assert.equal(windowsBuildFromRelease(undefined), 0)
})

test('helper lookup is env-overridable and otherwise rooted at the plugin', () => {
  const explicit = wgcHelperCandidates({ helperPath: 'C:\\tools\\wgc.exe' })
  assert.deepEqual(explicit, ['C:\\tools\\wgc.exe'])
  const defaults = wgcHelperCandidates()
  assert.ok(defaults.length >= 1)
  for (const candidate of defaults) {
    assert.ok(candidate.toLowerCase().endsWith('.exe'), candidate)
    assert.ok(!candidate.includes('..'), candidate)
  }
  assert.match(defaults[0], /bin[\\/]wgc-capture-helper\.exe$/u)
})

test('backend values normalize to the two real choices and strict checks reject typos', () => {
  assert.deepEqual(WINDOW_CAPTURE_BACKENDS, ['bitblt', 'wgc'])
  assert.equal(DEFAULT_WINDOW_CAPTURE_BACKEND, 'bitblt')
  for (const legacy of [undefined, null, '', 'BITBLT', 'gdi', 'bitblt']) {
    assert.equal(normalizeWindowCaptureBackend(legacy), 'bitblt')
  }
  assert.equal(normalizeWindowCaptureBackend('wgc'), 'wgc')
  assert.equal(normalizeWindowCaptureBackend(' WGC '), 'wgc')
  assert.equal(isWindowCaptureBackend('bitblt'), true)
  assert.equal(isWindowCaptureBackend('wgc'), true)
  assert.equal(isWindowCaptureBackend(''), false)
  assert.equal(isWindowCaptureBackend('wgc2'), false)
})

test('the session interface refuses to fake a frame while the helper is absent', async () => {
  const session = createWgcCapture({ platform: 'win32', release: '10.0.22631.4169', helperExists: false })
  assert.equal(session.backend, 'wgc')
  assert.equal(session.available(), false)
  const target = join(tmpdir(), 'wgc-capture-should-not-exist-' + process.pid + '.png')
  try { await import('node:fs/promises').then(({ rm }) => rm(target, { force: true })) } catch { /* absent */ }
  for (const operation of ['start', 'stop', 'save']) {
    const result = operation === 'save'
      ? await session.save(target, { maxWidth: 640 })
      : await session[operation]({ hwnd: 12, pid: 34 })
    assert.equal(result.ok, false)
    assert.equal(result.supported, false)
    assert.equal(result.code, 'unsupported')
    assert.equal(result.operation, operation)
    assert.equal(result.backend, 'wgc')
    assert.match(result.reason, /未安装窗口采集组件/u)
  }
  assert.equal(existsSync(target), false, 'save() must not create an empty frame file')
})

test('a present helper and a modern build satisfy the probe, but the transport is not wired yet', async () => {
  const options = { platform: 'win32', release: '10.0.22631.4169', helperExists: true }
  const probe = probeWgcCapability(options)
  assert.equal(probe.available, true)
  assert.equal(probe.helperPresent, true)
  // The probe promises what the UI may offer. Until the native transport lands
  // in this file, the session must still say unsupported instead of guessing a
  // protocol; the availability gate is not a claim that capture works.
  const session = createWgcCapture(options)
  assert.equal(session.available(), true)
  const started = await session.start({ hwnd: 12, pid: 34 })
  assert.equal(started.ok, false)
  assert.equal(started.code, 'unsupported')
})
