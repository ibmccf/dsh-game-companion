/**
 * The third capture backend: Windows Graphics Capture (WGC) on one window handle.
 *
 * The native helper is being designed in parallel, so this module deliberately
 * contains no IPC, no frame decoding and no capture. It only answers two
 * questions the settings page and the config tool must not guess:
 *
 *   1. can this machine run the WGC backend at all (Windows + helper + build)?
 *   2. what is the contract the Host will call once the helper exists?
 *
 * Every session method reports `unsupported` and never writes a file. A fake
 * frame would poison the provenance gate and the model's view of the screen, so
 * absence of the helper is a supported answer, not an error to paper over.
 *
 * Host-facing contract for the native helper (to confirm before wiring it in):
 *   start({ hwnd, pid, title, proc, fps, lock, grid, tolerance })
 *     -> { ok:true, backend:'wgc', sourceMode:'window', w, h, hwnd, pid, title,
 *          proc, sampleId, sampledAt }
 *   save(path, { maxWidth, crop, rect, sampleId })
 *     -> { ok:true, backend:'wgc', bytes, w, h, sampleId }
 *   stop() -> { ok:true }
 * Status/frame/save messages must carry `sourceMode:'window'` and
 * `backend:'wgc'`; lib/capture-provenance.js rejects an unlabelled window
 * sample as BitBlt, so a WGC frame without the label is never accepted.
 */
import { existsSync } from 'node:fs'
import { release as osRelease } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The two window backends. `captureMode` stays screen|window; this is only its window sub-choice. */
export const WINDOW_CAPTURE_BACKENDS = ['bitblt', 'wgc']

/** Absent config keeps today's GDI BitBlt path. */
export const DEFAULT_WINDOW_CAPTURE_BACKEND = 'bitblt'

/** The value that means "Windows Graphics Capture". */
export const WGC_BACKEND = 'wgc'

/** Absolute path override for the helper (portable installs and tests). */
export const WGC_HELPER_ENV = 'DSH_GAME_COMPANION_WGC_HELPER'

/**
 * Where the helper is expected, in lookup order. The packaging decision belongs
 * to the native side; the env override always wins, so a developer build does
 * not have to match any of these.
 */
export const WGC_HELPER_CANDIDATES = [
  'bin/wgc-capture-helper.exe',
  'native/wgc-capture-helper.exe',
  'wgc-capture-helper.exe',
]

/**
 * Oldest Windows build accepted for the backend. `IGraphicsCaptureItemInterop
 * .CreateForWindow` is documented from Windows 10 1903 (build 18362); older
 * builds only have the UWP picker path, which cannot target a HWND. The helper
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

/**
 * Absolute helper paths to probe, first match wins.
 * @param {{ helperPath?: string }} [options]
 * @returns {string[]}
 */
export function wgcHelperCandidates(options = {}) {
  const explicit = options.helperPath ?? process.env[WGC_HELPER_ENV]
  if (typeof explicit === 'string' && explicit.trim() !== '') return [explicit.trim()]
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  return WGC_HELPER_CANDIDATES.map((candidate) => join(root, candidate))
}

/**
 * Capability probe. Pure with respect to the machine when `platform`,
 * `release` and `helperExists` are injected, which is how the tests stay
 * hermetic and why this never throws into a settings route.
 *
 * @param {{
 *   platform?: string,
 *   release?: string,
 *   helperPath?: string,
 *   helperExists?: boolean | ((path: string) => boolean),
 * }} [options]
 * @returns {{
 *   backend: 'wgc',
 *   available: boolean,
 *   code: 'available'|'helper_missing'|'os_too_old'|'unsupported_platform',
 *   reason: string,
 *   platform: string,
 *   osBuild: number,
 *   helper: string,
 *   helperPresent: boolean,
 * }}
 */
export function probeWgcCapability(options = {}) {
  const platform = String(options.platform ?? process.platform)
  const osBuild = windowsBuildFromRelease(options.release ?? osRelease())
  const candidates = wgcHelperCandidates(options)
  const exists = typeof options.helperExists === 'function'
    ? options.helperExists
    : typeof options.helperExists === 'boolean'
      ? () => options.helperExists
      : (path) => {
        try {
          return existsSync(path)
        } catch {
          return false
        }
      }
  let helper = ''
  for (const candidate of candidates) {
    let present = false
    try {
      present = exists(candidate) === true
    } catch {
      present = false
    }
    if (present) {
      helper = candidate
      break
    }
  }
  const helperPresent = helper !== ''
  if (!helperPresent) helper = candidates[0] ?? ''
  const capability = {
    backend: WGC_BACKEND,
    available: false,
    code: 'unsupported_platform',
    reason: '',
    platform,
    osBuild,
    helper,
    helperPresent,
  }
  if (platform !== 'win32') {
    capability.reason = '指定窗口（WGC）只支持 Windows（当前系统：' + platform + '）'
    return capability
  }
  if (!helperPresent) {
    capability.code = 'helper_missing'
    capability.reason = '未安装窗口采集组件'
    return capability
  }
  if (osBuild > 0 && osBuild < WGC_MIN_WINDOWS_BUILD) {
    capability.code = 'os_too_old'
    capability.reason = '系统版本过低：指定窗口（WGC）需要 Windows 10 1809（build ' + WGC_MIN_WINDOWS_BUILD + '）及以上'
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
 * The WGC capture interface the Host will call once the helper lands.
 *
 * Until then every operation resolves to a plain `unsupported` result with the
 * probe's reason. Nothing here writes a frame, spawns a process or invents IPC:
 * `save()` must not create the destination file, because a path that exists but
 * has no pixels is indistinguishable from a real frame downstream.
 *
 * @param {Parameters<typeof probeWgcCapability>[0]} [options]
 */
export function createWgcCapture(options = {}) {
  const capability = probeWgcCapability(options)
  const unsupported = (operation) => Promise.resolve({
    ok: false,
    supported: false,
    code: 'unsupported',
    operation,
    backend: WGC_BACKEND,
    reason: capability.reason || '窗口采集组件不可用',
  })
  return {
    backend: WGC_BACKEND,
    capability,
    /** @returns {boolean} */
    available: () => capability.available,
    /** @returns {Promise<{ok:false, supported:false, code:'unsupported', operation:'start', backend:'wgc', reason:string}>} */
    start: () => unsupported('start'),
    /** @returns {Promise<{ok:false, supported:false, code:'unsupported', operation:'stop', backend:'wgc', reason:string}>} */
    stop: () => unsupported('stop'),
    /** @returns {Promise<{ok:false, supported:false, code:'unsupported', operation:'save', backend:'wgc', reason:string}>} */
    save: () => unsupported('save'),
  }
}
