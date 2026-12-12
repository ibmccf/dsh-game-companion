/**
 * Shadow action branch: a bounded frame pipeline in front of a local action
 * worker, plus the "would have decided" arbitration.
 *
 * Nothing here talks to the player. The branch only turns raw low-resolution
 * frame lines (from capture-agent.ps1, contract §3.1) into worker requests, and
 * worker candidates into a decision proposal that the host logs. The host keeps
 * ownership of waking, quota, clues and the original capture/OCR path; the
 * branch never blocks it: a slow or dead worker loses frames instead.
 *
 * Backpressure rule: at most `maxQueueBlocks` frames may be handed to the worker
 * without an answer. When that window is full the OLDEST outstanding frame is
 * disowned (its eventual result is ignored) and the missing span is accumulated
 * as droppedGapMs. Frames that arrive before the worker answers `init` wait in
 * the same bounded queue, so a broken worker can never grow memory.
 *
 * State isolation follows the contract's epoch rules: a new watch session, a
 * different source (streamId) or a different crop (cropRev) increments epoch,
 * clears the pipeline and voids late worker results.
 *
 * The process spawner is injected so this module can be tested without Python:
 *   spawnWorker({ model, fps, windowMs, strideMs }) -> child
 * The child needs stdin.write, stdout.on('data'), on('exit') and kill(); the
 * branch writes init/frame/reset/quit JSON lines itself.
 *
 * @module dsh-game-companion/action-branch
 */

const DEFAULT_SETTINGS = {
  actionMode: 'off',
  actionModel: 'baseline',
  actionFps: 5,
  actionWindowMs: 3000,
  actionStrideMs: 1000,
  maxQueueBlocks: 2,
  maxGapMs: 6000,
  initTimeoutMs: 90000,
}

const MODES = new Set(['off', 'shadow', 'assist'])
const MODELS = new Set(['baseline', 'movinet_a0', 'movinet_a2'])
const MAX_PENDING_CANDIDATES = 32

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

function normalizeSettings(input = {}) {
  const mode = MODES.has(input.actionMode) ? input.actionMode : 'off'
  return {
    actionMode: mode,
    actionModel: MODELS.has(input.actionModel) ? input.actionModel : 'baseline',
    actionFps: clampInt(input.actionFps, DEFAULT_SETTINGS.actionFps, 1, 10),
    actionWindowMs: clampInt(input.actionWindowMs, DEFAULT_SETTINGS.actionWindowMs, 2000, 6000),
    actionStrideMs: clampInt(input.actionStrideMs, DEFAULT_SETTINGS.actionStrideMs, 500, 2000),
    maxQueueBlocks: clampInt(input.maxQueueBlocks, DEFAULT_SETTINGS.maxQueueBlocks, 1, 8),
    maxGapMs: clampInt(input.maxGapMs, DEFAULT_SETTINGS.maxGapMs, 500, 60000),
    initTimeoutMs: clampInt(input.initTimeoutMs, DEFAULT_SETTINGS.initTimeoutMs, 1000, 180000),
  }
}

function workerKey(config) {
  return [config.actionModel, config.actionFps, config.actionWindowMs, config.actionStrideMs].join('|')
}

function numberOf(value) {
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}

/**
 * @param {object} options
 * @param {(request: {model:string,fps:number,windowMs:number,strideMs:number}) => any} options.spawnWorker
 * @param {(record: object) => void} [options.log] decision log sink (kind 'action-shadow')
 * @param {object} [options.settings] initial plugin settings
 * @param {() => number} [options.now] injectable clock (ms)
 */
export function createActionBranch({
  spawnWorker = null,
  log = () => {},
  settings = {},
  now = () => Date.now(),
} = {}) {
  let config = normalizeSettings(settings)
  let state = 'off'
  let child = null
  let childKey = ''
  let spawnedAt = 0
  let initState = 'idle'
  let epoch = 0
  let streamId = null
  let cropRev = null
  let queue = []
  let inflight = []
  let voidSeqs = new Set()
  let pendingCandidates = []
  let lastFrameMs = null
  let stdoutBuffer = ''
  let received = 0
  let sent = 0
  let droppedFrames = 0
  let droppedGapMs = 0
  let agentGapMs = 0
  let errorLines = 0
  let staleFrames = 0
  let droppedCandidates = 0
  let lastError = ''
  let degraded = false
  let modelInUse = null
  let modelHash = null
  let labelMapRev = null
  let lastDecisionAt = null
  let recentFrames = []
  const areasBySeq = new Map()
  const pendingStrip = new Map()
  let stripSeq = 0
  /** True while we are deliberately tearing the worker down. */
  let stopping = false

  function settleStrips(error) {
    for (const pending of pendingStrip.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error })
    }
    pendingStrip.clear()
  }

  function clearSourceState() {
    queue = []
    inflight = []
    voidSeqs = new Set()
    pendingCandidates = []
    recentFrames = []
    areasBySeq.clear()
    lastFrameMs = null
    streamId = null
    cropRev = null
  }

  function noteError(error) {
    const text = String(error ?? 'unknown action worker error').slice(0, 500)
    lastError = text
    try { log({ kind: 'action-error', at: now(), epoch, error: text }) } catch { /* log must not break the branch */ }
  }

  function writeWorker(message) {
    if (!child || !child.stdin || typeof child.stdin.write !== 'function') return false
    try {
      child.stdin.write(JSON.stringify(message) + '\n')
      return true
    } catch (error) {
      noteError(error)
      return false
    }
  }

  function killChild() {
    settleStrips('action worker stopped')
    const current = child
    child = null
    childKey = ''
    initState = 'idle'
    inflight = []
    queue = []
    if (!current) return
    try { current.kill() } catch { /* already gone */ }
  }

  /** Hand one frame to the worker, disowning the oldest outstanding frame if the window is full. */
  function sendFrame(entry) {
    if (state !== 'running' || !child) {
      queue.push(entry)
      return
    }
    if (inflight.length >= config.maxQueueBlocks) {
      const oldest = inflight.shift()
      if (oldest) {
        droppedFrames += 1
        droppedGapMs += Math.max(0, entry.ms - oldest.ms)
        // Its answer may still arrive; it describes a span we no longer track.
        voidSeqs.add(oldest.seq)
      }
    }
    if (!writeWorker({
      cmd: 'frame',
      seq: entry.seq,
      ms: entry.ms,
      path: entry.path,
      cropRev: entry.cropRev,
      epoch: entry.epoch,
    })) {
      droppedFrames += 1
      droppedGapMs += Math.max(0, entry.ms - (lastFrameMs ?? entry.ms))
      return
    }
    inflight.push(entry)
    sent += 1
  }

  function flushQueue() {
    while (queue.length > 0) {
      const entry = queue.shift()
      if (entry.epoch !== epoch) continue
      sendFrame(entry)
    }
  }

  function acceptInit(message) {
    if (message.ok === false) {
      initState = 'failed'
      noteError(message.error ?? 'action worker init failed')
      const wanted = config.actionModel
      killChild()
      if (wanted !== 'baseline') {
        // Contract §3.2: Host degrades to baseline or switches the branch off.
        // Staying on movinet with no weights would silently nominate nothing.
        degraded = true
        config = { ...config, actionModel: 'baseline' }
        startWorker()
        return
      }
      state = 'failed'
      return
    }
    initState = 'ok'
    state = 'running'
    modelInUse = message.model ?? config.actionModel
    modelHash = message.modelHash ?? null
    labelMapRev = message.labelMapRev ?? null
    if (modelInUse !== config.actionModel) degraded = true
    flushQueue()
  }

  function takeInflight(message) {
    const seq = numberOf(message.seq)
    if (seq !== null) {
      const index = inflight.findIndex((entry) => entry.seq === seq)
      // No match means this answer belongs to a frame we already disowned for
      // backpressure; it must not borrow the slot of a newer frame.
      return index >= 0 ? inflight.splice(index, 1)[0] : null
    }
    return inflight.shift() ?? null
  }

  function stampedFrames(startMs, endMs) {
    const inWindow = recentFrames.filter((f) => f.epoch === epoch && f.ms >= startMs && f.ms <= endMs)
    const picked = inWindow.length > 0 ? inWindow : recentFrames.filter((f) => f.epoch === epoch).slice(-8)
    return picked.map((f) => ({
      seq: f.seq, ms: f.ms, path: f.path,
      ...(areasBySeq.has(f.seq) ? { area: areasBySeq.get(f.seq) } : {}),
    }))
  }

  function acceptFrameResult(message) {
    const entry = takeInflight(message)
    // A result that belongs to an older epoch is late: it may not become a
    // candidate for the current source.
    if (message.epoch !== undefined && numberOf(message.epoch) !== epoch) {
      flushQueue()
      return
    }
    const voided = entry ? voidSeqs.delete(entry.seq) : numberOf(message.seq) !== null
    if (voided) {
      // This frame was dropped for backpressure; its window is not evidence.
      flushQueue()
      return
    }
    if (Array.isArray(message.areas)) {
      for (const item of message.areas) {
        const seq = numberOf(item?.seq)
        const area = numberOf(item?.area)
        if (seq !== null && area !== null) areasBySeq.set(seq, area)
      }
      while (areasBySeq.size > 200) areasBySeq.delete(areasBySeq.keys().next().value)
    }
    const candidates = Array.isArray(message.candidates) ? message.candidates : []
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue
      const stamped = {
        candidateId: String(candidate.candidateId ?? 'a-' + (pendingCandidates.length + 1)),
        startMs: numberOf(candidate.startMs) ?? 0,
        endMs: numberOf(candidate.endMs) ?? 0,
        topK: Array.isArray(candidate.topK) ? candidate.topK.slice(0, 8) : [],
        validFrameCount: numberOf(candidate.validFrameCount) ?? 0,
        latencyMs: numberOf(candidate.latencyMs) ?? 0,
        model: candidate.model ?? modelInUse ?? config.actionModel,
        epoch,
        frames: stampedFrames(numberOf(candidate.startMs) ?? 0, numberOf(candidate.endMs) ?? 0),
      }
      if (pendingCandidates.length >= MAX_PENDING_CANDIDATES) {
        pendingCandidates.shift()
        droppedCandidates += 1
      }
      pendingCandidates.push(stamped)
    }
    flushQueue()
  }

  function handleWorkerMessage(message) {
    if (!message || typeof message !== 'object') return
    if (typeof message.reqId === 'string' && pendingStrip.has(message.reqId)) {
      const pending = pendingStrip.get(message.reqId)
      pendingStrip.delete(message.reqId)
      clearTimeout(pending.timer)
      pending.resolve(message)
      return
    }
    // Only the init answer can arrive while init is pending; a failure there is
    // still an init answer and carries no model fields.
    if (initState === 'pending' && 'ok' in message) {
      acceptInit(message)
      return
    }
    if (Array.isArray(message.candidates)) {
      acceptFrameResult(message)
      return
    }
    if (message.reset === true) return
    if (message.ok === false) noteError(message.error ?? 'action worker frame failed')
  }

  function handleWorkerData(chunk) {
    stdoutBuffer += String(chunk)
    let index = stdoutBuffer.indexOf('\n')
    while (index !== -1) {
      const line = stdoutBuffer.slice(0, index).trim()
      stdoutBuffer = stdoutBuffer.slice(index + 1)
      if (line.length > 0) {
        try { handleWorkerMessage(JSON.parse(line)) } catch { /* one bad line must not stop the branch */ }
      }
      index = stdoutBuffer.indexOf('\n')
    }
  }

  function startWorker() {
    if (typeof spawnWorker !== 'function') {
      state = 'failed'
      noteError('no action worker spawner is configured')
      return
    }
    stopping = false
    state = 'starting'
    initState = 'pending'
    spawnedAt = now()
    modelInUse = config.actionModel
    childKey = workerKey(config)
    let spawned
    try {
      spawned = spawnWorker({
        model: config.actionModel,
        fps: config.actionFps,
        windowMs: config.actionWindowMs,
        strideMs: config.actionStrideMs,
      })
    } catch (error) {
      state = 'failed'
      noteError(error)
      return
    }
    if (!spawned || !spawned.stdout || typeof spawned.stdout.on !== 'function') {
      state = 'failed'
      noteError('action worker process is not usable')
      try { spawned?.kill?.() } catch { /* already gone */ }
      return
    }
    child = spawned
    try { child.stdout.setEncoding?.('utf8') } catch { /* optional */ }
    child.stdout.on('data', handleWorkerData)
    try {
      child.stderr?.on?.('data', (chunk) => {
        const text = String(chunk).trim()
        if (text.length > 0) lastError = text.slice(-500)
      })
    } catch { /* stderr is optional */ }
    try {
      child.on?.('exit', (code) => {
        if (child !== spawned) return
        child = null
        childKey = ''
        state = 'failed'
        initState = 'idle'
        inflight = []
        queue = []
        // A worker we killed ourselves is not a fault; logging it as one would
        // put a fake error in every session's log.
        if (stopping) return
        noteError('action worker exited with code ' + String(code))
      })
    } catch { /* optional */ }
    writeWorker({
      cmd: 'init',
      model: config.actionModel,
      windowMs: config.actionWindowMs,
      strideMs: config.actionStrideMs,
      fps: config.actionFps,
    })
  }

  function resetState(reason) {
    epoch += 1
    clearSourceState()
    if (child && state !== 'off') writeWorker({ cmd: 'reset', reason })
    return { epoch, reason }
  }

  function shutdown(reason) {
    stopping = true
    if (child) writeWorker({ cmd: 'quit', reason })
    killChild()
    state = 'off'
    clearSourceState()
    epoch += 1
  }

  return {
    /** Apply plugin settings. 'off' never spawns; a changed model restarts the worker once. */
    applyConfig(next = {}) {
      config = normalizeSettings({ ...config, ...next })
      if (config.actionMode === 'off') {
        if (state !== 'off') shutdown('config-off')
        return { state, epoch, model: null }
      }
      if (child && childKey === workerKey(config) && state !== 'failed') {
        return { state, epoch, model: modelInUse }
      }
      if (child) shutdown('config-changed')
      else { state = 'off'; epoch += 1 }
      clearSourceState()
      startWorker()
      return { state, epoch, model: config.actionModel }
    },

    /** Offer one rawframe line; returns whether it entered the bounded pipeline. */
    onRawFrame(line) {
      const frame = typeof line === 'string' ? safeParse(line) : line
      if (!frame || typeof frame !== 'object') {
        return { accepted: false, reason: 'unparsable', epoch, queueDepth: queue.length, droppedFrames }
      }
      if (frame.ev === 'rawframe-error' || frame.type === 'rawframe-error') {
        errorLines += 1
        noteError(frame.error ?? 'rawframe-error')
        return { accepted: false, reason: 'rawframe-error', epoch, queueDepth: queue.length, droppedFrames }
      }
      if ((frame.ev && frame.ev !== 'rawframe') || (frame.type && frame.type !== 'rawframe')) {
        return { accepted: false, reason: 'not-rawframe', epoch, queueDepth: queue.length, droppedFrames }
      }
      if (state !== 'running' && state !== 'starting') {
        return { accepted: false, reason: 'off', epoch, queueDepth: queue.length, droppedFrames }
      }
      if (state === 'starting' && now() - spawnedAt > config.initTimeoutMs) {
        state = 'failed'
        noteError('action worker did not answer init in ' + config.initTimeoutMs + ' ms')
        killChild()
        return { accepted: false, reason: 'worker-timeout', epoch, queueDepth: queue.length, droppedFrames }
      }
      const ms = numberOf(frame.ms)
      if (ms === null) {
        return { accepted: false, reason: 'no-clock', epoch, queueDepth: queue.length, droppedFrames }
      }
      const nextStream = typeof frame.streamId === 'string' && frame.streamId.length > 0 ? frame.streamId : null
      const nextCrop = numberOf(frame.cropRev)
      if ((nextStream && streamId && nextStream !== streamId)
        || (nextCrop !== null && cropRev !== null && nextCrop !== cropRev)) {
        resetState(nextStream && streamId && nextStream !== streamId ? 'stream-changed' : 'crop-changed')
      }
      if (nextStream) streamId = nextStream
      if (nextCrop !== null) cropRev = nextCrop
      if (lastFrameMs !== null && ms <= lastFrameMs) {
        staleFrames += 1
        return { accepted: false, reason: 'stale-clock', epoch, queueDepth: queue.length, droppedFrames }
      }
      if (Number.isFinite(Number(frame.gapMs)) && Number(frame.gapMs) > 0) {
        agentGapMs += Number(frame.gapMs)
        if (agentGapMs > config.maxGapMs) {
          // A long hole means the stream state no longer describes the picture.
          resetState('gap')
        }
      }
      lastFrameMs = ms
      received += 1
      const entry = {
        seq: numberOf(frame.seq) ?? received,
        ms,
        path: String(frame.path ?? ''),
        cropRev: cropRev ?? 0,
        epoch,
      }
      recentFrames.push(entry)
      while (recentFrames.length > 120 || (recentFrames.length > 0 && ms - recentFrames[0].ms > 30000)) {
        recentFrames.shift()
      }
      sendFrame(entry)
      return { accepted: true, epoch, queueDepth: queue.length, inflight: inflight.length, droppedFrames, droppedGapMs }
    },

    /** New watch session / source / crop: epoch+1, worker state cleared, late results void. */
    onReset(reason = 'reset') {
      return resetState(reason)
    },

    /** Drain candidates produced since the last poll (late epochs already dropped). */
    pollCandidates() {
      const output = pendingCandidates
      pendingCandidates = []
      return output
    },

    /**
     * Propose, never deliver: what the original arbitration would have done.
     * @param {object} candidate
     * @param {{baselineMatched?:boolean, quota?:number|{remaining:number}, minGapMs?:number}} context
     */
    decide(candidate = {}, context = {}) {
      const at = now()
      const minGapMs = numberOf(context.minGapMs) ?? 0
      const quota = context.quota && typeof context.quota === 'object'
        ? numberOf(context.quota.remaining)
        : numberOf(context.quota)
      let decision = 'would-wake'
      let reason = ''
      if (context.baselineMatched === true) {
        decision = 'would-merge'
        reason = 'baseline-already-delivered'
      } else if (quota !== null && quota <= 0) {
        decision = 'would-suppress'
        reason = 'quota'
      } else if (lastDecisionAt !== null && at - lastDecisionAt < minGapMs) {
        decision = 'would-suppress'
        reason = 'min-gap'
      } else {
        lastDecisionAt = at
      }
      const logDecision = reason ? decision + ':' + reason : decision
      try {
        log({
          kind: 'action-shadow',
          at,
          epoch,
          streamId,
          cropRev,
          candidateId: candidate.candidateId ?? null,
          model: candidate.model ?? modelInUse ?? config.actionModel,
          modelHash,
          labelMapRev,
          startMs: candidate.startMs ?? null,
          endMs: candidate.endMs ?? null,
          topK: candidate.topK ?? [],
          validFrameCount: candidate.validFrameCount ?? null,
          latencyMs: candidate.latencyMs ?? null,
          wouldDecide: logDecision,
          captionStatus: candidate.caption?.status ?? candidate.captionStatus ?? null,
          captionLen: typeof candidate.caption?.text === 'string' ? candidate.caption.text.length : (numberOf(candidate.captionLen) ?? 0),
          captionLatencyMs: numberOf(candidate.caption?.latencyMs) ?? numberOf(candidate.captionLatencyMs),
        })
      } catch { /* logging must never change the decision */ }
      return { decision, reason, logDecision, candidateId: candidate.candidateId ?? null }
    },

    /** Ask the running worker to compose a strip; correlated by reqId on the same pipe. Resolves ok:false instead of rejecting. */
    requestStrip(payload = {}, options = {}) {
      if (!child || state !== 'running') return Promise.resolve({ ok: false, error: 'action worker not running' })
      stripSeq += 1
      const reqId = 'strip-' + stripSeq
      const timeoutMs = Math.max(1000, Math.round(numberOf(options.timeoutMs) ?? 15000))
      return new Promise((resolve) => {
        const timer = setTimeout(() => { if (pendingStrip.delete(reqId)) resolve({ ok: false, error: 'strip timed out' }) }, timeoutMs)
        pendingStrip.set(reqId, { resolve, timer })
        const sentOk = writeWorker({
          cmd: 'strip', reqId,
          candidateId: payload.candidateId ?? null,
          out: payload.out ?? '',
          frames: Array.isArray(payload.frames) ? payload.frames : [],
          cols: payload.cols ?? 4, tileW: payload.tileW ?? 320,
          burnTime: payload.burnTime !== false,
          targetCells: payload.targetCells ?? payload.frames?.length ?? 8,
        })
        if (!sentOk) { pendingStrip.delete(reqId); clearTimeout(timer); resolve({ ok: false, error: 'strip write failed' }) }
      })
    },

    /** Diagnostics for the host (no picture, no title, no player text). */
    snapshot() {
      return {
        state,
        mode: config.actionMode,
        model: config.actionModel,
        modelInUse,
        modelHash,
        labelMapRev,
        epoch,
        streamId,
        cropRev,
        queueDepth: queue.length,
        inflight: inflight.length,
        received,
        sent,
        droppedFrames,
        droppedGapMs,
        agentGapMs,
        errorLines,
        staleFrames,
        droppedCandidates,
        candidates: pendingCandidates.length,
        recentFrames: recentFrames.length,
        stripPending: pendingStrip.size,
        degraded,
        lastError,
        initState,
        settings: { ...config },
      }
    },

    /** Explicit stop: release the worker and void everything in flight. */
    stop() {
      shutdown('stop')
      return { state, epoch }
    },
  }
}
