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
    // 动作描述支路（2026-12-11 计划）：默认关；captureMode/hasCaptureRect 只喂云端门禁。
    actionCaption: raw.actionCaption === 'shadow' || raw.actionCaption === 'on' ? raw.actionCaption : 'off',
    actionCaptionModel: typeof raw.actionCaptionModel === 'string' && raw.actionCaptionModel.trim() !== '' ? raw.actionCaptionModel.trim() : 'qwen3-vl:2b-instruct',
    actionCaptionMaxPer10Min: clamp(raw.actionCaptionMaxPer10Min, 0, 60, 6),
    actionCaptionTimeoutMs: clamp(raw.actionCaptionTimeoutMs, 1000, 60000, 12000),
    actionCaptionStripFrames: clamp(raw.actionCaptionStripFrames, 4, 8, 8),
    actionCaptionBackend: raw.actionCaptionBackend === 'cloud' ? 'cloud' : 'local',
    actionCaptionCloudUrl: typeof raw.actionCaptionCloudUrl === 'string' ? raw.actionCaptionCloudUrl : '',
    actionCaptionCloudModel: typeof raw.actionCaptionCloudModel === 'string' ? raw.actionCaptionCloudModel : '',
    actionCaptionCloudKeyEnv: typeof raw.actionCaptionCloudKeyEnv === 'string' ? raw.actionCaptionCloudKeyEnv : '',
    actionCaptionCloudTimeoutMs: clamp(raw.actionCaptionCloudTimeoutMs, 1000, 60000, 15000),
    actionCaptionCloudMaxPer10Min: clamp(raw.actionCaptionCloudMaxPer10Min, 0, 60, 6),
    actionCaptionCloudConsent: raw.actionCaptionCloudConsent === true,
    actionCaptionCloudAllowUncropped: raw.actionCaptionCloudAllowUncropped === true,
    // 描述文本写进日志（默认关；开了才在 action-shadow 日志里带 captionText）。
    actionCaptionLogText: raw.actionCaptionLogText === true,
    captureMode: raw.captureMode === 'window' ? 'window' : 'screen',
    hasCaptureRect: raw.hasCaptureRect === true,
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
  const importCaption = options.importCaption ?? (() => import('./action-caption.js'))
  const onActionCaption = typeof options.onActionCaption === 'function' ? options.onActionCaption : null
  const captionDir = String(options.captionDir ?? join(root, 'out', 'action-caption'))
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
  let caption = null
  let recentCaptions = []
  let drainingAction = false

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
      // Caption-only use (actionMode off, actionCaption on/shadow) still needs
      // nominations, so the branch itself runs shadow internally; decide()
      // stays proposal-only and nothing is delivered from that alone.
      const branchRunSettings = { ...settings, actionMode: effectiveActionMode() }
      action = module.createActionBranch({
        spawnWorker: spawnActionWorker,
        log: (payload) => log('action-shadow', { epoch, streamId, ...payload }),
        settings: branchRunSettings,
        now: () => Date.now(),
      })
      action.applyConfig(branchRunSettings)
      if (settings.actionCaption !== 'off') {
        try {
          const captionModule = await importCaption()
          caption = captionModule.createActionCaption({
            settings,
            strip: (req) => action.requestStrip(req),
            logger: (record) => { void log('action-caption', { epoch, streamId, ...record }) },
            captionDir,
          })
          caption.setEpoch(epoch)
        } catch (error) {
          caption = null
          lastError = 'action caption: ' + (error?.message ?? String(error))
          await log('branch-state', { epoch, branch: 'action-caption', state: 'failed', error: lastError })
        }
      }
      timers.push(setInterval(() => { void drainAction() }, POLL_ACTION_MS))
      await log('branch-state', { epoch, streamId, branch: 'action', state: 'starting', model: settings.actionModel })
    } catch (error) {
      action = null
      caption = null
      lastError = 'action branch: ' + (error?.message ?? String(error))
      await log('branch-state', { epoch, branch: 'action', state: 'failed', error: lastError })
    }
  }

  /** Branch mode that actually nominates candidates (caption-only implies shadow nomination). */
  function effectiveActionMode() {
    if (settings.actionMode !== 'off') return settings.actionMode
    return settings.actionCaption !== 'off' ? 'shadow' : 'off'
  }
  function captionWanted() { return settings.actionCaption !== 'off' }

  async function start(rawConfig = {}, capture = null) {
    await stop('restart')
    rawCount = 0
    lastRawSeq = firstRawMs = lastRawMs = lastRawWall = null
    actionPending = false
    settings = branchSettings(rawConfig)
    captureKey = captureKeyOf(capture)
    recentCaptions = []
    caption = null
    if (settings.actionMode === 'off' && settings.musicMode === 'off' && !captionWanted()) return snapshot()
    epoch += 1
    running = true
    const streamId = streamIdOf(capture)
    if (effectiveActionMode() !== 'off') {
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
    caption = null
    recentCaptions = []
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
    if (action === null || drainingAction) return
    drainingAction = true
    try {
    let candidates = []
    try { candidates = action.pollCandidates() ?? [] } catch (error) {
      lastError = 'action poll: ' + (error?.message ?? String(error))
      return
    }
    for (const candidate of candidates) {
      // Caption first (when enabled) so decide()'s log line carries the status;
      // the caption text itself never enters any decision payload below.
      if (caption !== null) {
        try {
          candidate.caption = await caption.submit(candidate, {
            frames: candidate.frames ?? [],
            // Epoch namespaces differ: candidate.epoch is the action branch's
            // internal counter (bumps on every gap/crop reset, reaches the
            // hundreds), while caption.setEpoch tracks THIS runtime epoch
            // (bumps only on capture/window change). Passing candidate.epoch
            // made every caption stale after the first internal reset, so
            // descriptions never ran. The runtime epoch is the shared one:
            // handleCaptureChange bumps it and calls caption.setEpoch.
            epoch,
            capture: { captureMode: settings.captureMode, hasCaptureRect: settings.hasCaptureRect === true },
          })
        } catch (error) {
          lastError = 'action caption: ' + (error?.message ?? String(error))
          candidate.caption = { status: 'skipped:parse' }
        }
        if (candidate.caption?.status === 'ok') {
          const entry = {
            candidateId: candidate.candidateId, startMs: candidate.caption.startMs ?? candidate.startMs,
            endMs: candidate.caption.endMs ?? candidate.endMs, text: candidate.caption.text,
            fields: candidate.caption.fields, confidence: candidate.caption.confidence,
            frameRefs: candidate.caption.frameRefs, epoch: candidate.caption.epoch, status: 'ok',
          }
          recentCaptions.push(entry)
          while (recentCaptions.length > 8) recentCaptions.shift()
          if (onActionCaption !== null) {
            try { await onActionCaption(entry) } catch { /* event table hook must not break the drain */ }
          }
        }
      }
      // Never assume the ordinary channel already spoke: ask the host when its
      // last wake was and only merge when that wake is near this candidate.
      const at = candidateWallClock(candidate)
      const baseline = baselineWakeAt === null ? 0 : Number(baselineWakeAt()) || 0
      const matched = at !== null && baseline > 0 && Math.abs(at - baseline) <= BASELINE_PROXIMITY_MS
      const decision = action.decide(candidate, { baselineMatched: matched, quota: 'shadow', minGapMs: 0 })
      const { frames: _frames, caption: capResult, ...logCandidate } = candidate
      await log('action-shadow', { ...logCandidate, ...decision, baselineMatched: matched,
        baselineWakeAt: baseline > 0 ? baseline : null, candidateWallAt: at,
        captionStatus: capResult?.status ?? null,
        ...(capResult?.status === 'ok' ? { captionTextLen: capResult.text?.length ?? 0 } : {}),
        ...(settings.actionCaptionLogText === true && capResult?.status === 'ok' ? { captionText: capResult.text } : {}) })
      if (settings.actionMode === 'assist' && decision?.decision === 'would-wake' && onAssist !== null) {
        // assist 的记录载荷同样脱敏：不带描述文本、不带帧路径。
        await onAssist('action', {
          candidateId: candidate.candidateId, startMs: candidate.startMs, endMs: candidate.endMs,
          topK: candidate.topK, model: candidate.model,
          captionStatus: capResult?.status ?? null, captionLen: capResult?.text?.length ?? 0,
        })
      }
    }
    } finally { drainingAction = false }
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
    caption?.setEpoch(epoch)
    recentCaptions = []
    action?.onReset?.('capture-changed')
    music?.noteStop?.('capture-changed')
    await log('branch-reset', { epoch, reason: 'capture-changed', capture: key })
    // A branch that waited for a verified window starts as soon as one exists;
    // a window that goes away releases its worker instead of idling.
    if (key === '' && action !== null) {
      try { action.stop?.() } catch { /* a dead worker must not leave state behind */ }
      action = null
      caption = null
      actionPending = effectiveActionMode() !== 'off'
    } else if (key !== '' && actionPending && action === null && effectiveActionMode() !== 'off') {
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
        actionCaption: settings.actionCaption, actionCaptionBackend: settings.actionCaptionBackend,
        musicMode: settings.musicMode, musicModel: settings.musicModel },
      action: action?.snapshot?.() ?? { state: 'off' },
      caption: caption?.snapshot?.() ?? { mode: settings.actionCaption },
      music: music?.snapshot?.() ?? { state: 'off' },
      worker: worker !== null,
      sidecar: sidecar !== null,
    }
  }

  return {
    start, stop, onRawFrame, handleCaptureChange, drainAction, drainMusic, snapshot, settings: () => settings,
    /** Latest ok captions, only when actionCaption=on (shadow keeps them out of wakes). */
    recentActionCaptions: () => (settings.actionCaption === 'on' ? [...recentCaptions] : []),
  }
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
