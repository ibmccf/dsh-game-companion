import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_WINDOW_CAPTURE_BACKEND,
  WINDOW_CAPTURE_BACKENDS,
  WGC_MIN_WINDOWS_BUILD,
  available,
  isWindowCaptureBackend,
  normalizeWindowCaptureBackend,
  prepareWgcRuntime,
  probeWgcCapability,
  wgcDllCandidates,
  wgcDllPath,
  wgcPreparedDllPath,
  wgcRuntimeDir,
  wgcScriptCandidates,
  wgcScriptPath,
  windowsBuildFromRelease,
} from '../lib/wgc-capture.js'

const fakePaths = {
  scriptPath: 'C:\\plugin\\lib\\wgc-capture.ps1',
  dllPath: 'C:\\plugin\\lib\\WgcInterop.dll',
  runtimeDir: 'C:\\Users\\test\\AppData\\Local\\dsh-game-companion\\wgc',
}

test('a missing script is script_missing, not a generic helper error', () => {
  const probe = probeWgcCapability({
    platform: 'win32', release: '10.0.22631.4169', ...fakePaths,
    scriptExists: false, dllExists: true, preparedExists: false,
  })
  assert.equal(probe.backend, 'wgc')
  assert.equal(probe.available, false)
  assert.equal(probe.code, 'script_missing')
  assert.match(probe.reason, /缺少窗口采集脚本/u)
  assert.equal(probe.scriptPresent, false)
  assert.equal(probe.helperPresent, false, 'compat helperPresent means components ready')
  assert.equal(available({ platform: 'win32', ...fakePaths, scriptExists: false, dllExists: true }), false)
})

test('a missing projection DLL is dll_missing even when the script is there', () => {
  const probe = probeWgcCapability({
    platform: 'win32', release: '10.0.22631.4169', ...fakePaths,
    scriptExists: true, dllExists: false, preparedExists: false,
  })
  assert.equal(probe.available, false)
  assert.equal(probe.code, 'dll_missing')
  assert.match(probe.reason, /缺少窗口采集组件（WgcInterop\.dll）/u)
  assert.equal(probe.dllPresent, false)
  assert.equal(probe.preparedPresent, false)
  assert.equal(probe.helperPresent, false)
})

test('script plus either the source DLL or a staged copy satisfies the probe', () => {
  const fromSource = probeWgcCapability({
    platform: 'win32', release: '10.0.22631.4169', ...fakePaths,
    scriptExists: true, dllExists: true, preparedExists: false,
  })
  assert.equal(fromSource.available, true)
  assert.equal(fromSource.code, 'available')
  assert.equal(fromSource.reason, '')
  assert.equal(fromSource.dllPresent, true)
  assert.equal(fromSource.helperPresent, true)

  const fromPrepared = probeWgcCapability({
    platform: 'win32', release: '10.0.22631.4169', ...fakePaths,
    scriptExists: true, dllExists: false, preparedExists: true,
  })
  assert.equal(fromPrepared.available, true)
  assert.equal(fromPrepared.code, 'available')
  assert.equal(fromPrepared.dllPresent, false)
  assert.equal(fromPrepared.preparedPresent, true)
  assert.equal(fromPrepared.helperPresent, true)
})

test('an old Windows build is os_too_old once the components exist', () => {
  const options = {
    platform: 'win32', ...fakePaths,
    scriptExists: true, dllExists: true, preparedExists: false,
  }
  const old = probeWgcCapability({ ...options, release: '10.0.17134.1' })
  assert.equal(old.available, false)
  assert.equal(old.code, 'os_too_old')
  assert.match(old.reason, /Windows 10 1903/u)
  assert.match(old.reason, new RegExp(String(WGC_MIN_WINDOWS_BUILD), 'u'))
  const boundary = probeWgcCapability({ ...options, release: '10.0.' + WGC_MIN_WINDOWS_BUILD + '.1' })
  assert.equal(boundary.available, true)
  const newer = probeWgcCapability({ ...options, release: '10.0.22631.4169' })
  assert.equal(newer.available, true)
})

test('the backend stays Windows-only even when the components are staged', () => {
  const probe = probeWgcCapability({
    platform: 'darwin', release: '23.0.0', ...fakePaths,
    scriptExists: true, dllExists: true, preparedExists: false,
  })
  assert.equal(probe.available, false)
  assert.equal(probe.code, 'unsupported_platform')
  assert.match(probe.reason, /只支持 Windows/u)
  assert.equal(probe.helperPresent, true, 'component presence is reported independently of the platform')
})

test('release parsing tolerates junk without inventing a build', () => {
  assert.equal(windowsBuildFromRelease('10.0.19045.5737'), 19045)
  assert.equal(windowsBuildFromRelease(' 10.0.19045 '), 19045)
  assert.equal(windowsBuildFromRelease('Windows 10 Pro'), 0)
  assert.equal(windowsBuildFromRelease(undefined), 0)
})

test('script and DLL lookup are env/path overridable and rooted at the plugin', () => {
  assert.deepEqual(wgcScriptCandidates({ scriptPath: 'C:\\tools\\wgc-capture.ps1' }), ['C:\\tools\\wgc-capture.ps1'])
  assert.deepEqual(wgcDllCandidates({ dllPath: 'C:\\tools\\WgcInterop.dll' }), ['C:\\tools\\WgcInterop.dll'])
  const scripts = wgcScriptCandidates()
  assert.ok(scripts.length >= 1 && scripts[0].toLowerCase().endsWith('lib\\wgc-capture.ps1'), scripts[0])
  const dlls = wgcDllCandidates()
  assert.ok(dlls.length >= 1 && /WgcInterop\.dll$/i.test(dlls[0]), dlls[0])
  assert.equal(wgcScriptPath({ scriptPath: 'C:\\a.ps1', scriptExists: true }), 'C:\\a.ps1')
  assert.equal(wgcDllPath({ dllPath: 'C:\\a.dll', dllExists: true }), 'C:\\a.dll')
  assert.equal(wgcRuntimeDir({ runtimeDir: 'C:\\stage' }), 'C:\\stage')
  assert.equal(
    wgcPreparedDllPath({ dllPath: 'C:\\plugin\\WgcInterop.dll', runtimeDir: 'C:\\stage' }),
    join('C:\\stage', 'WgcInterop.dll'),
  )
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

test('prepareWgcRuntime stages the DLL atomically and is idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wgc-runtime-test-'))
  const source = join(root, 'WgcInterop.dll')
  const runtimeDir = join(root, 'stage', 'wgc')
  try {
    await writeFile(source, Buffer.from('managed-projection-dll-v1'))
    const first = await prepareWgcRuntime({ dllPath: source, runtimeDir })
    assert.equal(first.ok, true, first.reason)
    assert.equal(first.code, 'ready')
    assert.equal(first.copied, true)
    assert.equal(first.bytes, 25)
    assert.equal(first.path, join(runtimeDir, 'WgcInterop.dll'))
    assert.equal(await readFile(first.path, 'utf8'), 'managed-projection-dll-v1')
    assert.equal(existsSync(first.path + '.tmp-' + process.pid + '-' + 0), false)

    const second = await prepareWgcRuntime({ dllPath: source, runtimeDir })
    assert.equal(second.ok, true)
    assert.equal(second.copied, false, 'same-size copy must not be rewritten')
    assert.equal(second.bytes, 25)

    await writeFile(source, Buffer.from('managed-projection-dll-v2!'))
    const third = await prepareWgcRuntime({ dllPath: source, runtimeDir })
    assert.equal(third.ok, true)
    assert.equal(third.copied, true)
    assert.equal(await readFile(third.path, 'utf8'), 'managed-projection-dll-v2!')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prepareWgcRuntime reports a missing source DLL without touching the target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wgc-runtime-missing-'))
  try {
    const result = await prepareWgcRuntime({ dllPath: join(root, 'absent.dll'), runtimeDir: join(root, 'stage') })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'dll_missing')
    assert.match(result.reason, /缺少窗口采集组件/u)
    assert.equal(existsSync(join(root, 'stage')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('prepareWgcRuntime turns a copy failure into a readable reason', async () => {
  const source = 'C:\\plugin\\WgcInterop.dll'
  const runtimeDir = 'C:\\stage\\wgc'
  const fsImpl = {
    stat: async (path) => {
      if (path === source) return { size: 100, isFile: () => true }
      throw new Error('absent')
    },
    mkdir: async () => {},
    copyFile: async () => { throw Object.assign(new Error('EACCES: access denied'), { code: 'EACCES' }) },
    rename: async () => {},
    rm: async () => {},
  }
  const result = await prepareWgcRuntime({ dllPath: source, runtimeDir, fs: fsImpl })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'copy_failed')
  assert.match(result.reason, /复制窗口采集组件失败/u)
  assert.match(result.reason, /EACCES/u)
})

test('prepareWgcRuntime refuses a truncated copy instead of staging it', async () => {
  const source = 'C:\\plugin\\WgcInterop.dll'
  const runtimeDir = 'C:\\stage\\wgc'
  const fsImpl = {
    stat: async (path) => {
      if (path === source) return { size: 100, isFile: () => true }
      if (path.includes('.tmp-')) return { size: 40, isFile: () => true }
      throw new Error('absent')
    },
    mkdir: async () => {},
    copyFile: async () => {},
    rename: async () => { throw new Error('rename must not run with a corrupt copy') },
    rm: async () => {},
  }
  const result = await prepareWgcRuntime({ dllPath: source, runtimeDir, fs: fsImpl })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'copy_corrupt')
  assert.match(result.reason, /不完整（40 \/ 100 字节）/u)
})
