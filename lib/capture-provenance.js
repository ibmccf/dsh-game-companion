import { normalizeVideoTitle } from './memory-space.js'
import { normalizeWindowCaptureBackend } from './wgc-capture.js'

/**
 * Scope async work to a verified capture source. There is no paused state: a
 * watch is on or off.
 *
 * A window watch is also bound to one backend: BitBlt frames and WGC frames are
 * the same rectangle but not the same source of truth (one copies screen
 * pixels, the other asks the compositor), so a delayed OCR/notice job is only
 * accepted when the sample names the backend the watch was started with. A
 * sample with no backend label is BitBlt: that is what the existing native agent
 * emits, and it must keep working unchanged. Screen mode is backend-free and
 * unaffected.
 */
export function createCaptureProvenance() {
  let revision = 0
  let mode = ''
  /** '' while idle/screen; 'bitblt' | 'wgc' while in window mode. */
  let windowBackend = ''
  let targetKey = ''
  let activeSince = 0
  let state = { status: 'idle', reason: '', mode: '', backend: '', title: '' }
  /** The backend this watch is bound to, in the vocabulary the status reports. */
  function boundBackend() {
    if (mode === 'screen') return 'screen'
    if (mode === 'window') return windowBackend
    return ''
  }
  function reset(nextMode = '', nextBackend = '') {
    revision += 1
    mode = nextMode === 'screen' || nextMode === 'window' ? nextMode : ''
    windowBackend = mode === 'window' ? normalizeWindowCaptureBackend(nextBackend) : ''
    targetKey = ''
    activeSince = 0
    state = { status: mode ? 'pending' : 'idle', reason: '', mode, backend: boundBackend(), title: '' }
  }
  function update(raw = {}, now = Date.now()) {
    const sourceMode = String(raw.sourceMode ?? mode)
    const title = String(raw.title || '')
    const hwnd = Number(raw.hwnd) || 0
    const pid = Number(raw.pid) || 0
    const foreground = Number(raw.foreground) || 0
    const explicitlyScreen = mode === 'screen' && sourceMode === 'screen'
    // A window sample must name the backend that produced it. BitBlt is the
    // default for an unlabelled sample (the existing agent emits none); a WGC
    // frame that forgets the label is read as BitBlt and rejected on a WGC
    // watch instead of being trusted as the wrong source.
    const sampleBackend = mode === 'window' ? normalizeWindowCaptureBackend(raw.backend) : ''
    const backendMatches = mode !== 'window' || sampleBackend === windowBackend
    // The player owns this watch: a covered/background window is still the chosen
    // target, so foreground equality is not part of acceptance. We bind hwnd/pid/
    // title/backend instead; pixels may include whatever covers the window.
    const verifiedWindow = mode === 'window' && sourceMode === 'window' && hwnd > 0 && pid > 0 && backendMatches
    const ok = raw.captureStatus === 'ok' && (verifiedWindow || explicitlyScreen)
    const reason = ok ? '' : String(raw.captureReason || (backendMatches ? 'unverified_source' : 'backend_mismatch'))
    // Only ok/error exist. A failed or unverifiable source is not a pause the
    // player can resume; it is simply a frame this watch cannot use right now.
    const status = ok ? 'ok' : 'error'
    const key = !ok ? '' : verifiedWindow ? [windowBackend, hwnd, pid, normalizeVideoTitle(title).toLowerCase()].join(':') : 'screen'
    const previousKey = targetKey
    const changed = key !== targetKey || state.status !== status || state.reason !== reason
    if (changed) {
      revision += 1
      const sampledAt = Number(raw.sampledAt)
      activeSince = ok && Number.isFinite(sampledAt) && sampledAt > 0 ? sampledAt : now
    }
    targetKey = key
    state = { status, reason, mode, sourceMode, backend: boundBackend(), source: verifiedWindow ? sampleBackend : explicitlyScreen ? 'screen' : '', hwnd, pid, foreground, title,
      proc: String(raw.proc || ''), w: Number(raw.w) || 0, h: Number(raw.h) || 0 }
    return { changed, targetChanged: key !== previousKey, state: snapshot() }
  }
  function invalidate(now = Date.now()) {
    revision += 1
    if (state.status === 'ok') activeSince = now
  }
  function valid(token = revision) { return token === revision && state.status === 'ok' }
  function accepts(raw, token) {
    if (!valid(token) || raw?.captureStatus !== 'ok' || raw.sourceMode !== mode) return false
    if (Number(raw.sampledAt) < activeSince || !(Number(raw.sampledAt) > 0)) return false
    if (mode === 'screen') return true
    if (mode !== 'window') return false
    // The frame must come from the backend this watch asked for: BitBlt pixels
    // while the player chose WGC (or the reverse) are a different source.
    if (normalizeWindowCaptureBackend(raw.backend) !== windowBackend) return false
    return Number(raw.hwnd) === state.hwnd && Number(raw.pid) === state.pid
      && normalizeVideoTitle(raw.title).toLowerCase() === normalizeVideoTitle(state.title).toLowerCase()
  }
  function snapshot() { return { ...state, revision, activeSince } }
  return { reset, update, invalidate, valid, accepts, snapshot, token: () => revision }
}
