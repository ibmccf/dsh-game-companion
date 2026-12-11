/**
 * Host-side glue for the two shadow branches (2026-12-11 plans).
 *
 * Why a separate module: index.js is the only place that knows when 盯屏 actually
 * starts, stops or switches window, but it must not grow a second copy of each
 * branch's lifecycle. This module owns exactly three things — when a branch
 * exists, how its results are logged, and the guarantee that `off` starts
 * nothing and `shadow` never speaks.
 *
 * The branch modules are imported lazily: a broken or missing branch file must
 * degrade to "off with a logged reason" instead of breaking the plugin, and the
 * default configuration (both modes off) must not pay for an import at all.
 *
 * @module dsh-game-companion/lib/branch-runtime
 */
import { spawn as spawnProcess } from 'node:child_process'
import { join } from 'node:path'

const POLL_ACTION_MS = 500
const POLL_MUSIC_MS = 2000
/** Blocks a branch may hold before this module stops forwarding frames. */
const DEFAULT_MAX_QUEUE = 2

/**
 * Map the profile's flat settings onto the shape each branch documents.
 * Pure: no clock, no I/O, so the mapping is testable without spawning anything.
 */
export function branchSettings(raw = {}) {
  const mode = (value, fallback = 'off') => (value === 'shadow' || value === 'assist' ? value : fallback)
  return {
    actionMode: mode(raw.actionMode),
    actionModel: raw.actionModel === 'movinet_a0' || raw.actionModel === 'movinet_a2' ? raw.actionModel : 'baseline',
    actionFps: clamp(raw.actionFps, 1, 10, 5),
    actionWindowMs: clamp(raw.actionWindowMs, 2000, 6000, 3000),
    actionStrideMs: clamp(raw.actionStrideMs, 500, 2000, 1000),
    maxQueueBlocks: clamp(raw.actionQueueBlocks, 1, 6, DEFAULT_MAX_QUEUE),
    actionRetainDebugFrames: raw.actionRetainDebugFrames === true,
    actionWorkerTimeoutMs: clamp(raw.actionWorkerTimeoutMs, 1000, 30000, 5000),
    maxGapMs: 6000,
    musicMode: mode(raw.musicMode),
    musicModel: raw.musicModel === 'baseline_mfcc' ? 'baseline_mfcc' : 'mert_v1_95m',
    musicWindowMs: clamp(raw.musicWindowMs, 3000, 8000, 5000),
    musicStrideMs: clamp(raw.musicStrideMs, 1000, 5000, 2500),
    musicServicePort: clamp(raw.musicServicePort, 1024, 65535, 8770),
    musicMinScore: clampNumber(raw.musicMinScore, 0, 1, 0.55),
    musicLabels: typeof raw.musicLabels === 'string' ? raw.musicLabels : '',
  }
}

function clamp(value, min, max, fallback) {
  return Math.round(clampNumber(value, min, max, fallback))
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

/**
 * @param {object} options
 * @param {string} options.root plugin directory (for ml/ paths)
 * @param {string} [options.python] interpreter for the ML worker/sidecar
 * @param {Function} [options.spawnImpl] child-process spawn (injectable for tests)
 * @param {Function} [options.fetchImpl] fetch for the music sidecar
 * @param {Function} [options.log] async (kind, payload) => void, writes the decision log
 * @param {Function} [options.importAction] lazy import of ./action-branch.js
 * @param {Function} [options.importMusic] lazy import of ./music-branch.js
 * @param {Function} [options.onAssist] called with a candidate/event in assist mode
 * @param {Function} [options.baselineWakeAt] host clock (ms) of the last ordinary
 *   wake, so the shadow can say "the old channel already spoke around then"
 *   instead of assuming it always did
 */
export function createBranchRuntime(options = {}) {
  const root = String(options.root ?? '')
  const python = String(options.python ?? join(root, 'ml', 'venv', 'Scripts', 'python.exe'))
  const spawnImpl = options.spawnImpl ?? spawnProcess
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const log = options.log ?? (async () => {})
  const importAction = options.importAction ?? (() => import('./action-branch.js'))
  const importMusic = options.importMusic ?? (() => import('./music-branch.js'))
  const onAssist = typeof options.onAssist === 'function' ? options.onAssist : null
  const baselineWakeAt = typeof options.baselineWakeAt === 'function' ? options.baselineWakeAt : null
  /** How close a real wake must be to count as "the old channel covered this". */
  const BASELINE_PROXIMITY_MS = 10000

  let action = null
  let music = null
  let worker = null
  let sidecar = null
  let timers = []
  let epoch = 0
  let captureKey = ''
  let lastError = ''
  let settings = branchSettings()
  let running = false
  let rawCount = 0
  let lastRawSeq = null
  let firstRawMs = null
  let lastRawMs = null
  /** Wall clock of the newest accepted raw frame, used to date a candidate. */
  let lastRawWall = null
  let actionPending = false

  const childEnv = () => ({ ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' })

  function spawnActionWorker() {
    const script = join(root, 'ml', 'video', 'action_worker.py')
    const child = spawnImpl(python, [script], { cwd: root, env: childEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    worker = child
    child.on?.('exit', (code) => {
      if (worker === child) worker = null
      lastError = 'action worker exited with code ' + code
    })
    child.on?.('error', (error) => { lastError = 'action worker: ' + (error?.message ?? String(error)) })
    return child
  }

  /** Start the music sidecar and wait until /health answers, bounded. */
  async function spawnMusicSidecar({ port }) {
    const script = join(root, 'audio', 'music_service.py')
    const args = [script, '--port', String(port), '--host', '127.0.0.1']
    const child = spawnImpl(python, args, { cwd: root, env: childEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    sidecar = child
    child.on?.('exit', (code) => {
      if (sidecar === child) sidecar = null
      lastError = 'music sidecar exited with code ' + code
    })
    child.on?.('error', (error) => { lastError = 'music sidecar: ' + (error?.message ?? String(error)) })
    const baseUrl = 'http://127.0.0.1:' + port
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      try {
        const response = await fetchImpl(baseUrl + '/health', { signal: AbortSignal.timeout(1500) })
        if (response?.ok) return { baseUrl, close: () => { try { child.kill() } catch { /* gone */ } } }
      } catch { /* not up yet */ }
      await delay(250)
    }
    closeChild(child)
    sidecar = null
    throw new Error('music sidecar did not become ready in 15s')
  }

  /** Create the action branch and its worker. Caller guarantees a capture. */
  async function startAction(capture) {
    const streamId = streamIdOf(capture)
    try {
      const module = await importAction()
      action = module.createActionBranch({
        spawnWorker: spawnActionWorker,
        log: (payload) => log('action-shadow', { epoch, streamId, ...payload }),
        settings,
        now: () => Date.now(),
      })
      action.applyConfig(settings)
      timers.push(setInterval(() => { void drainAction() }, POLL_ACTION_MS))
      await log('branch-state', { epoch, streamId, branch: 'action', state: 'starting', model: settings.actionModel })
    } catch (error) {
      action = null
      lastError = 'action branch: ' + (error?.message ?? String(error))
      await log('branch-state', { epoch, branch: 'action', state: 'failed', error: lastError })
    }
  }

  async function start(rawConfig = {}, capture = null) {
    await stop('restart')
    rawCount = 0
    lastRawSeq = firstRawMs = lastRawMs = lastRawWall = null
    actionPending = false
    settings = branchSettings(rawConfig)
    captureKey = captureKeyOf(capture)
    if (settings.actionMode === 'off' && settings.musicMode === 'off') return snapshot()
    epoch += 1
    running = true
    const streamId = streamIdOf(capture)
    if (settings.actionMode !== 'off') {
      // Raw frames only exist once the window is verified. Starting a Python
      // worker before that produced sessions with zero frames and a stray exit.
      if (captureKey !== '') {
        await startAction(capture)
      } else {
        actionPending = true
        await log('branch-state', { epoch, branch: 'action', state: 'pending', reason: 'no verified window' })
      }
    }
    if (settings.musicMode !== 'off') {
      try {
        const module = await importMusic()
        music = module.createMusicBranch({
          spawnSidecar: spawnMusicSidecar,
          log: (payload) => log('music-shadow', { epoch, streamId, ...payload }),
          settings,
          now: () => Date.now(),
          fetch: fetchImpl,
        })
        if (capture !== null && Number.isSafeInteger(capture?.pid) && capture.pid > 0) {
          await music.ensureStarted({ hwnd: capture.hwnd, pid: capture.pid, streamId })
        } else {
          await log('branch-state', { epoch, branch: 'music', state: 'pending', reason: 'no verified window' })
        }
        timers.push(setInterval(() => { void drainMusic() }, POLL_MUSIC_MS))
      } catch (error) {
        music = null
        lastError = 'music branch: ' + (error?.message ?? String(error))
        await log('branch-state', { epoch, branch: 'music', state: 'failed', error: lastError })
      }
    }
    return snapshot()
  }

  async function stop(reason = 'stop') {
    for (const timer of timers) clearInterval(timer)
    timers = []
    const stopping = []
    if (action) {
      const stats = action.snapshot?.() ?? {}
      Promise.resolve(log('action-frame-summary', { epoch, accepted: rawCount, firstMs: firstRawMs, lastMs: lastRawMs,
        lastSeq: lastRawSeq, sent: stats.sent, dropped: stats.droppedFrames, errors: stats.errorLines, state: stats.state })).catch(() => {})
      try { action.stop?.() ?? action.onReset?.(reason) } catch { /* a reset must not block a stop */ }
      action = null
    }
    if (music) {
      try { music.noteStop?.(reason) } catch { /* same */ }
      music = null
    }
    if (sidecar) { closeChild(sidecar); sidecar = null; stopping.push('sidecar') }
    if (worker) { closeChild(worker); worker = null; stopping.push('worker') }
    await log('branch-state', { epoch, branch: 'both', state: 'stopped', reason, closed: stopping })
    running = false
    actionPending = false
    return snapshot()
  }

  /** Raw low-resolution frames from the capture agent; inert while off. */
  function onRawFrame(line) {
    if (line?.ev === 'rawframe-debug-retained') {
      Promise.resolve(log('action-debug-retained', { epoch, directory: line.dir, count: line.count,
        first: line.first, last: line.last, expiresAt: line.expiresAt })).catch(() => {})
      return { accepted: false, reason: 'debug-retained' }
    }
    if (action === null) return null
    if (line?.ev === 'rawframe-error') {
      lastError = 'raw frame: ' + (line.error ?? 'unknown')
    }
    try {
      const result = action.onRawFrame(line)
      if (result?.accepted) {
        rawCount += 1
        if (rawCount === 1) firstRawMs = line.ms
        // Sparse receipts verify capture even in a static scene with zero candidates.
        if (rawCount === 2 || rawCount % 150 === 0) {
          Promise.resolve(log('action-frame-receipt', { epoch, accepted: rawCount, previousSeq: lastRawSeq,
            seq: line.seq, previousMs: lastRawMs, ms: line.ms })).catch(() => {})
        }
        lastRawMs = line.ms
        lastRawWall = Date.now()
        lastRawSeq = line.seq
      }
      return result
    } catch (error) {
      lastError = 'raw frame: ' + (error?.message ?? String(error))
      return null
    }
  }

  /** Date a candidate window on the wall clock via the newest received frame. */
  function candidateWallClock(candidate) {
    const end = Number(candidate?.endMs)
    if (lastRawWall === null || lastRawMs === null || !Number.isFinite(end)) return null
    return lastRawWall + (end - lastRawMs)
  }

  async function drainAction() {
    if (action === null) return
    let candidates = []
    try { candidates = action.pollCandidates() ?? [] } catch (error) {
      lastError = 'action poll: ' + (error?.message ?? String(error))
      return
    }
    for (const candidate of candidates) {
      // Never assume the ordinary channel already spoke: ask the host when its
      // last wake was and only merge when that wake is near this candidate.
      const at = candidateWallClock(candidate)
      const baseline = baselineWakeAt === null ? 0 : Number(baselineWakeAt()) || 0
      const matched = at !== null && baseline > 0 && Math.abs(at - baseline) <= BASELINE_PROXIMITY_MS
      const decision = action.decide(candidate, { baselineMatched: matched, quota: 'shadow', minGapMs: 0 })
      await log('action-shadow', { ...candidate, ...decision, baselineMatched: matched,
        baselineWakeAt: baseline > 0 ? baseline : null, candidateWallAt: at })
      if (settings.actionMode === 'assist' && decision?.decision === 'would-wake' && onAssist !== null) {
        await onAssist('action', candidate)
      }
    }
  }

  async function drainMusic() {
    if (music === null) return
    let events = []
    try { events = await music.poll() ?? [] } catch (error) {
      lastError = 'music poll: ' + (error?.message ?? String(error))
      return
    }
    for (const event of events) {
      const decision = music.decide(event, { baselineWake: false, minGapMs: 0, quota: 'shadow' })
      await log('music-shadow', { ...event, ...decision })
      if (settings.musicMode === 'assist' && onAssist !== null) await onAssist('music', event)
    }
  }

  /** A window, crop or epoch change discards every pending block and candidate. */
  async function handleCaptureChange(capture) {
    const key = captureKeyOf(capture)
    if (key === captureKey) return snapshot()
    captureKey = key
    epoch += 1
    action?.onReset?.('capture-changed')
    music?.noteStop?.('capture-changed')
    await log('branch-reset', { epoch, reason: 'capture-changed', capture: key })
    // A branch that waited for a verified window starts as soon as one exists;
    // a window that goes away releases its worker instead of idling.
    if (key === '' && action !== null) {
      try { action.stop?.() } catch { /* a dead worker must not leave state behind */ }
      action = null
      actionPending = settings.actionMode !== 'off'
    } else if (key !== '' && actionPending && action === null && settings.actionMode !== 'off') {
      actionPending = false
      await startAction(capture)
    }
    return snapshot()
  }

  function snapshot() {
    return {
      running,
      epoch,
      captureKey,
      lastError,
      settings: { actionMode: settings.actionMode, actionModel: settings.actionModel,
        musicMode: settings.musicMode, musicModel: settings.musicModel },
      action: action?.snapshot?.() ?? { state: 'off' },
      music: music?.snapshot?.() ?? { state: 'off' },
      worker: worker !== null,
      sidecar: sidecar !== null,
    }
  }

  return { start, stop, onRawFrame, handleCaptureChange, drainAction, drainMusic, snapshot, settings: () => settings }
}

function closeChild(child) {
  try { child.stdin?.end?.() } catch { /* already closed */ }
  try { child.kill?.() } catch { /* already gone */ }
}

function captureKeyOf(capture) {
  if (capture === null || capture === undefined) return ''
  const hwnd = Number(capture.hwnd)
  const pid = Number(capture.pid)
  if (!Number.isSafeInteger(hwnd) || !Number.isSafeInteger(pid)) return ''
  return '0x' + hwnd.toString(16).toUpperCase() + ':' + pid
}

function streamIdOf(capture) {
  if (capture === null || capture === undefined) return ''
  const hwnd = Number(capture.hwnd)
  return Number.isSafeInteger(hwnd) && hwnd > 0 ? '0x' + hwnd.toString(16).toUpperCase() : ''
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
