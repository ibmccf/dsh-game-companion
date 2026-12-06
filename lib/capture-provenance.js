import { normalizeVideoTitle } from './memory-space.js'

/** Scope async work to a verified capture source. There is no paused state: a watch is on or off. */
export function createCaptureProvenance() {
  let revision = 0
  let mode = ''
  let targetKey = ''
  let activeSince = 0
  let state = { status: 'idle', reason: '', mode: '', title: '' }
  function reset(nextMode = '') {
    revision += 1
    mode = nextMode
    targetKey = ''
    activeSince = 0
    state = { status: mode ? 'pending' : 'idle', reason: '', mode, title: '' }
  }
  function update(raw = {}, now = Date.now()) {
    const sourceMode = String(raw.sourceMode ?? mode)
    const title = String(raw.title || '')
    const hwnd = Number(raw.hwnd) || 0
    const pid = Number(raw.pid) || 0
    const foreground = Number(raw.foreground) || 0
    const explicitlyScreen = mode === 'screen' && sourceMode === 'screen'
    // The player owns this watch: a covered/background window is still the chosen
    // target, so foreground equality is not part of acceptance. We bind hwnd/pid/
    // title instead; pixels may include whatever covers the window.
    const verifiedWindow = mode === 'window' && sourceMode === 'window' && hwnd > 0 && pid > 0
    const ok = raw.captureStatus === 'ok' && (verifiedWindow || explicitlyScreen)
    const reason = ok ? '' : String(raw.captureReason || 'unverified_source')
    // Only ok/error exist. A failed or unverifiable source is not a pause the
    // player can resume; it is simply a frame this watch cannot use right now.
    const status = ok ? 'ok' : 'error'
    const key = !ok ? '' : verifiedWindow ? [hwnd, pid, normalizeVideoTitle(title).toLowerCase()].join(':') : 'screen'
    const previousKey = targetKey
    const changed = key !== targetKey || state.status !== status || state.reason !== reason
    if (changed) {
      revision += 1
      const sampledAt = Number(raw.sampledAt)
      activeSince = ok && Number.isFinite(sampledAt) && sampledAt > 0 ? sampledAt : now
    }
    targetKey = key
    state = { status, reason, mode, sourceMode, source: verifiedWindow ? 'bitblt' : explicitlyScreen ? 'screen' : '', hwnd, pid, foreground, title,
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
    return Number(raw.hwnd) === state.hwnd && Number(raw.pid) === state.pid
      && normalizeVideoTitle(raw.title).toLowerCase() === normalizeVideoTitle(state.title).toLowerCase()
  }
  function snapshot() { return { ...state, revision, activeSince } }
  return { reset, update, invalidate, valid, accepts, snapshot, token: () => revision }
}
