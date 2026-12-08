/**
 * Runtime locations, capability probe and DLL staging for the WGC backend.
 *
 * Architecture (verified on this machine, 2026-12-07): a host process that is
 * not `powershell.exe` gets `0x80070005` from
 * `IGraphicsCaptureItemInterop::CreateForWindow`; only a powershell.exe process
 * can create the item. The backend is therefore
 *
 *   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass
 *     -File lib/native/wgc/wgc-capture.ps1 -Hwnd <n> | -Title <t> -Proc <p>
 *     -Fps <n> -Dll <staged WgcPs.dll>
 *
 * and NOT an independent executable. Loading the .NET Framework projection DLL
 * straight from the workspace fails with `0x80131515` (sandboxed assembly), so
 * it is staged into `%LOCALAPPDATA%\dsh-game-companion\wgc\` first; that
 * directory (and %TEMP%) is loadable.
 *
 * This module owns paths, the probe and the copy. `lib/wgc-agent.js` owns the
 * process and the JSONL protocol; `createWgcAgent()` there is the agent factory.
 */
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { release as osRelease, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The two window backends. `captureMode` stays screen|window; this is only its window sub-choice. */
export const WINDOW_CAPTURE_BACKENDS = ['bitblt', 'wgc']

/** Absent config keeps today's GDI BitBlt path. */
export const DEFAULT_WINDOW_CAPTURE_BACKEND = 'bitblt'

/** The value that means "Windows Graphics Capture". */
export const WGC_BACKEND = 'wgc'

/** Absolute path override for the PowerShell host script. */
export const WGC_SCRIPT_ENV = 'DSH_GAME_COMPANION_WGC_SCRIPT'

/** Absolute path override for the managed projection DLL. */
export const WGC_DLL_ENV = 'DSH_GAME_COMPANION_WGC_DLL'

/** Directory override for the staged DLL (tests / portable installs). */
export const WGC_RUNTIME_DIR_ENV = 'DSH_GAME_COMPANION_WGC_RUNTIME_DIR'

/** The delivered host script ships beside its projection DLL. */
export const WGC_SCRIPT_CANDIDATES = [
  'lib/native/wgc/wgc-capture.ps1',
  'lib/wgc-capture.ps1',
  'wgc-capture.ps1',
]

/**
 * The delivered projection DLL (WgcPs.dll). The lookup keeps older one-off
 * locations so a development build does not have to match the packaging; the
 * env override always wins.
 */
export const WGC_DLL_CANDIDATES = [
  'lib/native/wgc/WgcPs.dll',
  'lib/WgcPs.dll',
  'bin/WgcPs.dll',
  'WgcPs.dll',
]

/** Name the runtime is staged under and reported in messages. */
export const WGC_DLL_NAME = 'WgcPs.dll'

/**
 * Oldest Windows build accepted for the backend. `IGraphicsCaptureItemInterop
 * .CreateForWindow` is documented from Windows 10 1903 (build 18362); older
 * builds only have the UWP picker path, which cannot target a HWND. The script
 * also checks `GraphicsCaptureSession.IsSupported()` at runtime, because a
 * build number alone does not prove a working D3D/compositor combination.
 */
export const WGC_MIN_WINDOWS_BUILD = 18362

/**
 * Coerce a stored or reported backend to a real window backend. Anything that
 * is not `wgc` is BitBlt: that is the behavior every existing profile already
 * has, so a legacy config (no field at all) keeps working unchanged.
 * @param {unknown} value
 * @returns {'bitblt'|'wgc'}
 */
export function normalizeWindowCaptureBackend(value) {
  return String(value ?? '').trim().toLowerCase() === WGC_BACKEND
    ? WGC_BACKEND
    : DEFAULT_WINDOW_CAPTURE_BACKEND
}

/**
 * Strict validation for config writes: unlike the normalizer, a typo is not
 * silently downgraded to BitBlt, it is rejected with a readable message.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isWindowCaptureBackend(value) {
  return WINDOW_CAPTURE_BACKENDS.includes(String(value ?? '').trim().toLowerCase())
}

/**
 * Build number from a Windows kernel release string ("10.0.22631.4169").
 * @param {unknown} release
 * @returns {number} 0 when the string does not carry a build number
 */
export function windowsBuildFromRelease(release) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(String(release ?? '').trim())
  return match === null ? 0 : Number(match[3])
}

/** Plugin root, used to resolve the bundled script/DLL candidates. */
function pluginRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), '..')
}

/** Resolve a candidate: absolute stays as given, relative is rooted at the plugin. */
function rooted(candidate) {
  return /^[a-zA-Z]:[\\/]/u.test(candidate) || candidate.startsWith('\\')
    ? candidate
    : join(pluginRoot(), candidate)
}

/**
 * Absolute script paths to probe, in lookup order. An explicit path or the env
 * override always wins.
 * @param {{ scriptPath?: string }} [options]
 * @returns {string[]}
 */
export function wgcScriptCandidates(options = {}) {
  const explicit = options.scriptPath ?? process.env[WGC_SCRIPT_ENV]
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    return [rooted(explicit.trim())]
  }
  return WGC_SCRIPT_CANDIDATES.map(rooted)
}

/**
 * Absolute DLL paths to probe, in lookup order. An explicit path or the env
 * override always wins.
 * @param {{ dllPath?: string }} [options]
 * @returns {string[]}
 */
export function wgcDllCandidates(options = {}) {
  const explicit = options.dllPath ?? process.env[WGC_DLL_ENV]
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    return [rooted(explicit.trim())]
  }
  return WGC_DLL_CANDIDATES.map(rooted)
}

/**
 * The script path the probe settled on: the first present candidate, otherwise
 * the first expected location (so the reason names a real path).
 * @param {Parameters<typeof wgcScriptCandidates>[0]} [options]
 * @returns {string}
 */
export function wgcScriptPath(options = {}) {
  const candidates = wgcScriptCandidates(options)
  const exists = typeof options.exists === 'function' ? options.exists : existsSync
  for (const candidate of candidates) {
    try {
      if (exists(candidate) === true) return candidate
    } catch {
      /* an unreadable path is simply not present */
    }
  }
  return candidates[0] ?? ''
}

/**
 * The source DLL path the probe settled on.
 * @param {Parameters<typeof wgcDllCandidates>[0]} [options]
 * @returns {string}
 */
export function wgcDllPath(options = {}) {
  const candidates = wgcDllCandidates(options)
  const exists = typeof options.exists === 'function' ? options.exists : existsSync
  for (const candidate of candidates) {
    try {
      if (exists(candidate) === true) return candidate
    } catch {
      /* an unreadable path is simply not present */
    }
  }
  return candidates[0] ?? ''
}

/**
 * Directory the projection DLL is staged in before PowerShell loads it. The
 * workspace path itself cannot be loaded (0x80131515); %LOCALAPPDATA% can.
 * @param {{ runtimeDir?: string, localAppData?: string }} [options]
 * @returns {string}
 */
export function wgcRuntimeDir(options = {}) {
  const explicit = options.runtimeDir ?? process.env[WGC_RUNTIME_DIR_ENV]
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit.trim()
  const appData = options.localAppData ?? process.env.LOCALAPPDATA
  if (typeof appData === 'string' && appData.trim() !== '') {
    return join(appData.trim(), 'dsh-game-companion', 'wgc')
  }
  // %TEMP% is the other directory the CLR will load from; better than the
  // workspace, which is guaranteed to fail.
  return join(tmpdir(), 'dsh-game-companion', 'wgc')
}

/**
 * Where the staged copy of a DLL lives.
 * @param {{ dllPath?: string, runtimeDir?: string, localAppData?: string }} [options]
 * @returns {string}
 */
export function wgcPreparedDllPath(options = {}) {
  const source = wgcDllPath(options)
  return join(wgcRuntimeDir(options), basename(source || WGC_DLL_NAME))
}

/**
 * Capability probe. Pure with respect to the machine when `platform`,
 * `release` and the existence booleans/functions are injected, which is how
 * the tests stay hermetic and why this never throws into a settings route.
 *
 * `helperPresent` is kept for compatibility with the earlier exe scaffold, but
 * its meaning is now "the runtime components are in place"
 * (`scriptPresent && (dllPresent || preparedPresent)`).
 *
 * @param {{
 *   platform?: string,
 *   release?: string,
 *   scriptPath?: string,
 *   dllPath?: string,
 *   runtimeDir?: string,
 *   localAppData?: string,
 *   exists?: (path: string) => boolean,
 *   scriptExists?: boolean,
 *   dllExists?: boolean,
 *   preparedExists?: boolean,
 * }} [options]
 * @returns {{
 *   backend: 'wgc',
 *   available: boolean,
 *   code: 'available'|'script_missing'|'dll_missing'|'os_too_old'|'unsupported_platform',
 *   reason: string,
 *   platform: string,
 *   osBuild: number,
 *   script: string,
 *   scriptPresent: boolean,
 *   dll: string,
 *   dllPresent: boolean,
 *   preparedDll: string,
 *   preparedPresent: boolean,
 *   helper: string,
 *   helperPresent: boolean,
 * }}
 */
export function probeWgcCapability(options = {}) {
  const platform = String(options.platform ?? process.platform)
  const osBuild = windowsBuildFromRelease(options.release ?? osRelease())
  const script = wgcScriptPath(options)
  const dll = wgcDllPath(options)
  const preparedDll = wgcPreparedDllPath({ ...options, dllPath: dll })
  const exists = typeof options.exists === 'function' ? options.exists : existsSync
  const present = (override, path) => {
    if (typeof override === 'boolean') return override
    if (path === '') return false
    try {
      return exists(path) === true
    } catch {
      return false
    }
  }
  const scriptPresent = present(options.scriptExists, script)
  const dllPresent = present(options.dllExists, dll)
  const preparedPresent = present(options.preparedExists, preparedDll)
  const dllReady = dllPresent || preparedPresent
  const capability = {
    backend: WGC_BACKEND,
    available: false,
    code: 'unsupported_platform',
    reason: '',
    platform,
    osBuild,
    script,
    scriptPresent,
    dll,
    dllPresent,
    preparedDll,
    preparedPresent,
    helper: script,
    helperPresent: scriptPresent && dllReady,
  }
  if (platform !== 'win32') {
    capability.reason = '指定窗口（WGC）只支持 Windows（当前系统：' + platform + '）'
    return capability
  }
  if (!scriptPresent) {
    capability.code = 'script_missing'
    capability.reason = '缺少窗口采集脚本（' + basename(script || 'wgc-capture.ps1') + '）'
    return capability
  }
  if (!dllReady) {
    capability.code = 'dll_missing'
    capability.reason = '缺少窗口采集组件（' + WGC_DLL_NAME + '）'
    return capability
  }
  // A build number of 0 means it could not be parsed; the script still runs
  // IsSupported() itself, so only a positively old build blocks the probe.
  if (osBuild > 0 && osBuild < WGC_MIN_WINDOWS_BUILD) {
    capability.code = 'os_too_old'
    capability.reason = '系统版本过低：指定窗口（WGC）需要 Windows 10 1903（build ' + WGC_MIN_WINDOWS_BUILD + '）及以上'
    return capability
  }
  capability.available = true
  capability.code = 'available'
  return capability
}

/**
 * Shorthand for callers that only need the boolean.
 * @param {Parameters<typeof probeWgcCapability>[0]} [options]
 * @returns {boolean}
 */
export function available(options = {}) {
  return probeWgcCapability(options).available === true
}

/**
 * Copy the projection DLL out of the plugin directory into the loadable
 * runtime directory. Idempotent: an existing copy with the same byte size is
 * kept. The upload is atomic (copy to a temp file, verify the size, rename), so
 * a failed copy can never leave a half-written assembly for PowerShell to load.
 *
 * @param {{
 *   dllPath?: string,
 *   runtimeDir?: string,
 *   localAppData?: string,
 *   fs?: Partial<{
 *     stat: (path: string) => Promise<{ size: number, isFile?: () => boolean }>,
 *     mkdir: (path: string, options: object) => Promise<unknown>,
 *     copyFile: (from: string, to: string) => Promise<unknown>,
 *     rename: (from: string, to: string) => Promise<unknown>,
 *     rm: (path: string, options: object) => Promise<unknown>,
 *   }>,
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   code: 'ready'|'dll_missing'|'copy_failed'|'copy_corrupt',
 *   reason: string,
 *   source: string,
 *   path: string,
 *   runtimeDir: string,
 *   bytes: number,
 *   copied: boolean,
 * }>}
 */
export async function prepareWgcRuntime(options = {}) {
  const fsImpl = {
    stat,
    mkdir,
    copyFile,
    rename,
    rm,
    ...(options.fs ?? {}),
  }
  const runtimeDir = wgcRuntimeDir(options)
  const candidates = wgcDllCandidates(options)
  let source = ''
  for (const candidate of candidates) {
    try {
      const info = await fsImpl.stat(candidate)
      if (typeof info.isFile === 'function' ? info.isFile() : true) {
        source = candidate
        break
      }
    } catch {
      /* try the next candidate */
    }
  }
  if (source === '') {
    return {
      ok: false,
      code: 'dll_missing',
      reason: '缺少窗口采集组件（' + WGC_DLL_NAME + '）',
      source: '',
      path: '',
      runtimeDir,
      bytes: 0,
      copied: false,
    }
  }
  const path = join(runtimeDir, basename(source))
  const failed = (code, reason) => ({
    ok: false,
    code,
    reason,
    source,
    path,
    runtimeDir,
    bytes: 0,
    copied: false,
  })
  try {
    await fsImpl.mkdir(runtimeDir, { recursive: true })
    let sourceBytes = 0
    try {
      sourceBytes = Number((await fsImpl.stat(source)).size) || 0
    } catch (error) {
      return failed('dll_missing', '缺少窗口采集组件（' + WGC_DLL_NAME + '）：' + error.message)
    }
    if (sourceBytes <= 0) return failed('dll_missing', '窗口采集组件为空：' + source)

    let existingBytes = -1
    try {
      existingBytes = Number((await fsImpl.stat(path)).size) || -1
    } catch {
      existingBytes = -1
    }
    if (existingBytes === sourceBytes) {
      return { ok: true, code: 'ready', reason: '', source, path, runtimeDir, bytes: existingBytes, copied: false }
    }

    const temp = path + '.tmp-' + randomUUID()
    try {
      await fsImpl.copyFile(source, temp)
      const copiedBytes = Number((await fsImpl.stat(temp)).size) || 0
      if (copiedBytes !== sourceBytes || copiedBytes <= 0) {
        return failed('copy_corrupt', '复制窗口采集组件不完整（' + copiedBytes + ' / ' + sourceBytes + ' 字节）')
      }
      await fsImpl.rename(temp, path)
      return { ok: true, code: 'ready', reason: '', source, path, runtimeDir, bytes: copiedBytes, copied: true }
    } catch (error) {
      return failed('copy_failed', '复制窗口采集组件失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      try {
        await fsImpl.rm(temp, { force: true })
      } catch {
        /* the temp file may already be gone */
      }
    }
  } catch (error) {
    return failed('copy_failed', '准备窗口采集组件失败：' + (error instanceof Error ? error.message : String(error)))
  }
}
