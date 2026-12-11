/**
 * 音乐支路的 Host 侧状态机（契约 2.3）。
 *
 * 为什么要有这一层：侧车只回答「这一窗听起来像不像有配乐」，它不知道盯屏会话、
 * 不知道唤醒配额，也不该知道。所有和玩家有关的东西——epoch 隔离、队列上限、
 * 丢弃原因、是否值得叫醒——都在这里，而且都是纯状态，能被单测钉死。
 *
 * 三条结构性的保证（不是靠调用方自觉）：
 *   1. 这个模块没有 pet、没有 DOM、没有 torch。影子模式天然对玩家零输出：
 *      它根本没有可以输出给玩家的入口。
 *   2. off 不 spawn：ensureStarted 直接返回，spawnSidecar 一次都不会被调用。
 *   3. 停止/换源 = noteStop()：清队列、epoch+1，之后迟到的侧车事件只计数，
 *      不进候选、不写玩家事件。
 *
 * @module dsh-game-companion/lib/music-branch
 */

/** 与契约 4 节一致的默认值：默认关。 */
export const MUSIC_DEFAULTS = Object.freeze({
  musicMode: 'off',
  musicModel: 'mert_v1_95m',
  musicWindowMs: 5000,
  musicStrideMs: 2500,
})

/** 侧车默认端口；audio/service.py 用 8766，这里是独立的另一个进程。 */
export const MUSIC_SIDECAR_PORT = 8771

/** Host 侧待处理队列上限：满了丢最旧，并累计时间缺口。 */
export const MUSIC_QUEUE_LIMIT = 8

const MODES = new Set(['off', 'shadow', 'assist'])

function clampInt(value, low, high, fallback) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return fallback
  return Math.min(high, Math.max(low, number))
}

function normalizeMode(value) {
  return MODES.has(value) ? value : 'off'
}

/**
 * 把 Host 的配置对象读成这一层要用的设置；越界值按契约 4 节的范围夹住。
 *
 * @param {object} [settings]
 * @returns {{mode: string, model: string, windowMs: number, strideMs: number, labels: string[],
 *   helper: string, dotnet: string, port: number, sidecarUrl: string, presentThreshold: number,
 *   minGapMs: number, quota: number}}
 */
export function normalizeMusicSettings(settings = {}) {
  const raw = settings.musicLabels
  // Host 的配置字段可能是字符串（默认空串）或数组：逗号串也接受，空串归一成 []，
  // 否则侧车会把 '' 当成一个空标签。
  const labels = Array.isArray(raw)
    ? raw.map((label) => String(label).trim()).filter(Boolean)
    : (typeof raw === 'string' ? raw.split(',').map((label) => label.trim()).filter(Boolean) : [])
  const threshold = Number(settings.musicPresentThreshold)
  return {
    mode: normalizeMode(settings.musicMode !== undefined ? settings.musicMode : settings.mode),
    model: String(settings.musicModel !== undefined ? settings.musicModel : MUSIC_DEFAULTS.musicModel),
    windowMs: clampInt(settings.musicWindowMs, 3000, 8000, MUSIC_DEFAULTS.musicWindowMs),
    strideMs: clampInt(settings.musicStrideMs, 1000, 5000, MUSIC_DEFAULTS.musicStrideMs),
    labels,
    helper: String(settings.musicHelper !== undefined ? settings.musicHelper : ''),
    dotnet: String(settings.musicDotnet !== undefined ? settings.musicDotnet : 'dotnet'),
    port: clampInt(settings.musicPort, 1, 65535, MUSIC_SIDECAR_PORT),
    sidecarUrl: String(settings.musicSidecarUrl !== undefined ? settings.musicSidecarUrl : '').replace(/\/+$/, ''),
    presentThreshold: Number.isFinite(threshold) ? threshold : 0.35,
    minGapMs: clampInt(settings.musicMinGapMs, 0, 600000, 60000),
    quota: clampInt(settings.musicQuota, 0, 1000, 3),
  }
}

/** 一窗事件里最高分的标签；probe 模式没有标签，返回空串。 */
function topLabel(event) {
  const scores = event && event.scores
  if (!scores || typeof scores !== 'object') return { label: '', score: null }
  const entries = Object.entries(scores).filter((entry) => Number.isFinite(Number(entry[1])))
  if (entries.length === 0) return { label: '', score: null }
  entries.sort((a, b) => Number(b[1]) - Number(a[1]))
  return { label: String(entries[0][0]), score: Number(entries[0][1]) }
}

/**
 * 把侧车事件压成契约 2.3 的候选行。
 * @param {object} event
 * @returns {{eventId: number, label: string, score: number|null, windowMs: number,
 *   latencyMs: number, decided: string, musicPresent: number, at: number, mode: string}}
 */
export function toCandidate(event) {
  const top = topLabel(event)
  return {
    eventId: Number(event && event.id !== undefined ? event.id : 0),
    label: top.label,
    score: top.score,
    windowMs: Number(event && event.windowMs !== undefined ? event.windowMs : 0),
    latencyMs: Number(event && event.latencyMs !== undefined ? event.latencyMs : 0),
    decided: String(event && event.decided !== undefined ? event.decided : 'none'),
    musicPresent: Number(event && event.musicPresent !== undefined ? event.musicPresent : 0),
    at: Number(event && event.at !== undefined ? event.at : 0),
    mode: String(event && event.mode !== undefined ? event.mode : 'probe'),
  }
}

/**
 * 一句可附加给既有交付的描述。probe 模式只说「有没有配乐」，不编曲风；
 * 校准头模式才允许拼标签。
 *
 * @param {object} event
 * @returns {string} 空串表示没有值得说的话
 */
export function describeMusic(event) {
  const present = Number(event && event.musicPresent !== undefined ? event.musicPresent : 0)
  if (!Number.isFinite(present) || present <= 0) return ''
  const score = present.toFixed(2)
  const label = String(event && event.label !== undefined ? event.label : '').trim()
  if (event && event.mode === 'head' && label) return '音乐：' + label + '（' + score + '）'
  if (!event || event.decided === 'none') return ''
  return '音乐：有可辨配乐（探测分 ' + score + '）'
}

/**
 * 创建音乐支路。
 *
 * @param {object} options
 * @param {(request: {port: number, args: string[]}) => (Promise<{baseUrl: string, close?: Function}>|{baseUrl: string, close?: Function})} [options.spawnSidecar]
 *   由 Host 提供：按参数起 audio/music_service.py，返回它的 baseUrl 与关闭函数。
 *   设置 musicSidecarUrl 时不会调用它。
 * @param {(row: object) => void} [options.log] 决策日志写手（logs/decisions-<date>.jsonl）。
 * @param {object} [options.settings] 见 normalizeMusicSettings。
 * @param {() => number} [options.now] 注入时钟（毫秒）。
 * @param {Function} [options.fetch] 注入 fetch（测试用）。
 * @returns {object} 契约 2.3 的方法集合。
 */
export function createMusicBranch({ spawnSidecar, log, settings, now, fetch: fetchImpl } = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now()
  const request = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
  const writeLog = typeof log === 'function' ? log : () => {}

  let config = normalizeMusicSettings(settings)
  let mode = config.mode
  let state = mode === 'off' ? 'off' : 'idle'
  let epoch = 0
  let streamId = ''
  let sidecarEpoch = 0
  let baseUrl = config.sidecarUrl
  let sidecarHandle = null
  let sidecarSpawned = false
  let lastError = ''
  let modelHash = ''
  let labelMapRev = 1
  let labelsCalibrated = false
  let modelReady = false
  let lastEventId = 0
  let queue = []
  let gapMs = 0
  let drops = 0
  let lateDrops = 0
  let eventsSeen = 0
  let inFlight = 0
  let lastDecisionAt = 0
  let lastDecision = null
  const stats = {
    spawns: 0, starts: 0, stops: 0, polls: 0, attaches: 0, decisions: 0,
    wouldWake: 0, wouldMerge: 0, wouldSuppress: 0, errors: 0,
  }

  function noteError(error) {
    lastError = String(error && error.message !== undefined ? error.message : error)
    stats.errors += 1
  }

  function snapshot() {
    return {
      mode,
      state,
      epoch,
      sidecarEpoch,
      streamId,
      model: config.model,
      windowMs: config.windowMs,
      strideMs: config.strideMs,
      sidecar: { url: baseUrl, spawned: sidecarSpawned, handle: Boolean(sidecarHandle) },
      queueDepth: queue.length,
      drops,
      gapMs,
      lateDrops,
      eventsSeen,
      lastEventId,
      inFlight,
      modelHash: modelHash || null,
      labelMapRev,
      labelsCalibrated,
      modelReady,
      presentThreshold: config.presentThreshold,
      lastError,
      lastDecision,
      stats: Object.assign({}, stats),
    }
  }

  async function requestJson(url, options) {
    const settingsForRequest = options || {}
    const method = settingsForRequest.method || 'GET'
    const body = settingsForRequest.body
    const timeoutMs = settingsForRequest.timeoutMs || 2500
    if (typeof request !== 'function') throw new Error('music branch has no fetch')
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
    try {
      const response = await request(url, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      })
      if (!response || typeof response.json !== 'function') throw new Error('music sidecar returned no JSON')
      return await response.json()
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function ensureSidecar() {
    if (baseUrl) return baseUrl
    if (typeof spawnSidecar !== 'function') throw new Error('music branch needs spawnSidecar or musicSidecarUrl')
    const args = [
      '--port', String(config.port), '--host', '127.0.0.1',
      '--model', config.model, '--window-ms', String(config.windowMs), '--stride-ms', String(config.strideMs),
    ]
    if (config.helper) args.push('--helper', config.helper)
    if (config.dotnet) args.push('--dotnet', config.dotnet)
    const handle = await spawnSidecar({ port: config.port, args })
    if (!handle || typeof handle.baseUrl !== 'string' || handle.baseUrl === '') {
      throw new Error('spawnSidecar must resolve { baseUrl }')
    }
    sidecarHandle = handle
    sidecarSpawned = true
    baseUrl = String(handle.baseUrl).replace(/\/+$/, '')
    stats.spawns += 1
    return baseUrl
  }

  /**
   * 按当前盯屏窗口启动（或复用）音乐侧车。off 时不 spawn、不发请求。
   *
   * @param {{hwnd?: string, pid?: number, streamId?: string}} target
   * @returns {Promise<{state: 'off'|'starting'|'running'|'failed'|'idle', epoch: number}>}
   */
  async function ensureStarted(target) {
    const wanted = target || {}
    if (mode === 'off') {
      state = 'off'
      return { state: 'off', epoch }
    }
    const wantedStream = String(wanted.streamId !== undefined ? wanted.streamId : '')
    if (state === 'running' && wantedStream === streamId) return { state: 'running', epoch }
    epoch += 1
    const startingEpoch = epoch
    streamId = wantedStream
    state = 'starting'
    try {
      const url = await ensureSidecar()
      const started = await requestJson(url + '/start', {
        method: 'POST',
        body: {
          source: 'window',
          helper: config.helper,
          dotnet: config.dotnet,
          hwnd: wanted.hwnd,
          pid: wanted.pid,
          model: config.model,
          windowMs: config.windowMs,
          strideMs: config.strideMs,
          labels: config.labels,
        },
        timeoutMs: 20000,
      })
      if (!started || started.ok !== true) throw new Error(started && started.error ? started.error : 'music sidecar refused /start')
      if (startingEpoch !== epoch) {
        // 启动期间被 noteStop：这次结果作废，但侧车要停掉，别留下孤儿进程。
        void requestJson(url + '/stop', { method: 'POST' }).catch(noteError)
        state = 'idle'
        return { state: 'idle', epoch }
      }
      sidecarEpoch = Number(started.epoch !== undefined ? started.epoch : 0)
      modelHash = String(started.modelHash !== undefined ? started.modelHash : '')
      labelMapRev = Number(started.labelMapRev !== undefined ? started.labelMapRev : 1)
      labelsCalibrated = Boolean(started.labelsCalibrated)
      modelReady = Boolean(started.modelReady)
      lastEventId = 0
      queue = []
      state = 'running'
      stats.starts += 1
      writeLog({
        kind: 'music-shadow', at: clock(), epoch, streamId, event: 'start',
        model: config.model, modelHash: modelHash, labelMapRev, windowMs: config.windowMs,
        decided: 'started', queueDepth: 0,
      })
      return { state: 'running', epoch }
    } catch (error) {
      noteError(error)
      state = 'failed'
      return { state: 'failed', epoch }
    }
  }

  /**
   * 停采/换源/停止：清队列、取消在途、epoch+1。
   * 同步部分立刻生效（不 await 也能保证状态已清），HTTP 停止请求在后台发。
   *
   * @param {string} [reason]
   * @returns {Promise<{epoch: number}>}
   */
  async function noteStop(reason) {
    const why = reason || 'stopped'
    epoch += 1
    queue = []
    inFlight = 0
    lastEventId = 0
    lastDecisionAt = 0
    state = mode === 'off' ? 'off' : 'idle'
    const url = baseUrl
    writeLog({
      kind: 'music-shadow', at: clock(), epoch, streamId, event: 'stop',
      model: config.model, modelHash: modelHash || null, labelMapRev,
      decided: 'stopped:' + why, queueDepth: 0,
    })
    if (url) {
      stats.stops += 1
      try {
        await requestJson(url + '/stop', { method: 'POST', body: {} })
      } catch (error) {
        noteError(error)
      }
    }
    return { epoch }
  }

  /**
   * 从侧车拉事件并交还本次可处理的候选（每条只交一次）。
   * 队列满时丢最旧并累计 gapMs；epoch 过期的事件只计数，不进候选。
   *
   * @returns {Promise<Array<{eventId: number, label: string, score: number|null,
   *   windowMs: number, latencyMs: number, decided: string, musicPresent: number}>>}
   */
  async function poll() {
    if (mode === 'off' || state !== 'running' || !baseUrl) return []
    stats.polls += 1
    inFlight += 1
    const startedEpoch = epoch
    try {
      const url = baseUrl + '/events?since=' + lastEventId
      const payload = await requestJson(url, { timeoutMs: 2500 })
      const events = payload && Array.isArray(payload.events) ? payload.events : []
      const reportedEpoch = Number(payload && payload.epoch !== undefined ? payload.epoch : sidecarEpoch)
      lastEventId = Number(payload && payload.nextId !== undefined ? payload.nextId : lastEventId)
      if (startedEpoch !== epoch) {
        lateDrops += events.length
        return []
      }
      if (reportedEpoch !== sidecarEpoch) {
        // 侧车已经被重启过：这批事件属于旧代际。
        lateDrops += events.length
        return []
      }
      eventsSeen += events.length
      for (const event of events) {
        queue.push(toCandidate(event))
        if (queue.length > MUSIC_QUEUE_LIMIT) {
          queue.shift()
          drops += 1
          gapMs += Number(event && event.windowMs !== undefined ? event.windowMs : config.windowMs)
        }
      }
      const ready = queue
      queue = []
      return ready
    } catch (error) {
      noteError(error)
      return []
    } finally {
      inFlight = Math.max(0, inFlight - 1)
    }
  }

  /**
   * 影子/辅助模式下的「本来会怎么决定」。纯函数式：不改配额、不写玩家事件，
   * 只返回结论与原因，并写一条决策日志。
   *
   * @param {object} event 来自 poll() 的候选
   * @param {{baselineWake?: boolean, minGapMs?: number, quota?: number}} [context]
   * @returns {{decision: 'would-wake'|'would-merge'|'would-suppress', reason: string}}
   */
  function decide(event, context) {
    const extra = context || {}
    stats.decisions += 1
    let decision = 'would-suppress'
    let reason = 'no-music'
    const present = Number(event && event.musicPresent !== undefined ? event.musicPresent : 0)
    const quota = Number.isFinite(Number(extra.quota)) ? Number(extra.quota) : config.quota
    const minGapMs = Number.isFinite(Number(extra.minGapMs)) ? Number(extra.minGapMs) : config.minGapMs
    const at = clock()
    if (mode === 'off') {
      reason = 'off'
    } else if (!(present >= config.presentThreshold)) {
      reason = 'music-present-below:' + present.toFixed(2)
    } else if (quota <= 0) {
      reason = 'quota'
    } else if (extra.baselineWake === true) {
      decision = 'would-merge'
      reason = 'merge-with-baseline'
    } else if (lastDecisionAt && at - lastDecisionAt < minGapMs) {
      reason = 'min-gap'
    } else {
      decision = 'would-wake'
      reason = 'music-present'
      lastDecisionAt = at
    }
    lastDecision = { decision, reason, at, eventId: Number(event && event.eventId !== undefined ? event.eventId : 0) }
    if (decision === 'would-wake') stats.wouldWake += 1
    else if (decision === 'would-merge') stats.wouldMerge += 1
    else stats.wouldSuppress += 1
    const scores = {}
    if (event && event.label) scores[event.label] = event.score
    writeLog({
      kind: 'music-shadow', at, epoch, streamId,
      model: config.model, modelHash: modelHash || null, labelMapRev,
      windowMs: Number(event && event.windowMs !== undefined ? event.windowMs : config.windowMs),
      scores,
      musicPresent: present,
      decided: String(event && event.decided !== undefined ? event.decided : 'none'),
      wouldDecide: decision, reason,
      latencyMs: Number(event && event.latencyMs !== undefined ? event.latencyMs : 0),
      queueDepth: queue.length,
    })
    return { decision, reason }
  }

  /**
   * assist：把一句描述附加给**已经存在**的交付，不改变原仲裁结果。
   * 没有既有交付时只记日志，绝不自己开口。
   *
   * @param {object} event 来自 poll() 的候选
   * @param {object|null} delivery 既有交付（本模块只写它的 musicNote 字段）
   * @returns {{attached: boolean, text: string, reason: string}}
   */
  function attachToExistingDelivery(event, delivery) {
    if (mode !== 'assist') {
      writeLog({
        kind: 'music-shadow', at: clock(), epoch, streamId, event: 'attach-skipped',
        model: config.model, modelHash: modelHash || null, labelMapRev,
        decided: 'attach-skipped:mode-' + mode,
      })
      return { attached: false, text: '', reason: 'mode-' + mode }
    }
    if (!delivery || typeof delivery !== 'object') {
      writeLog({
        kind: 'music-shadow', at: clock(), epoch, streamId, event: 'attach-skipped',
        model: config.model, modelHash: modelHash || null, labelMapRev,
        decided: 'attach-skipped:no-delivery',
      })
      return { attached: false, text: '', reason: 'no-delivery' }
    }
    const text = describeMusic(event)
    if (!text) {
      writeLog({
        kind: 'music-shadow', at: clock(), epoch, streamId, event: 'attach-skipped',
        model: config.model, modelHash: modelHash || null, labelMapRev,
        decided: 'attach-skipped:no-music',
      })
      return { attached: false, text: '', reason: 'no-music' }
    }
    delivery.musicNote = text
    stats.attaches += 1
    return { attached: true, text, reason: 'attached' }
  }

  /** 配置变化：关掉时立刻 noteStop，不留下运行中的侧车。 */
  async function applyConfig(next) {
    const incoming = next || {}
    const previous = mode
    const merged = Object.assign({}, config, incoming)
    merged.musicMode = incoming.musicMode !== undefined ? incoming.musicMode
      : (incoming.mode !== undefined ? incoming.mode : config.mode)
    config = normalizeMusicSettings(merged)
    mode = config.mode
    if (mode === 'off' && previous !== 'off') await noteStop('mode-off')
    if (mode === 'off') state = 'off'
    return snapshot()
  }

  /** 关进程：先停采集，再释放侧车句柄（Host 退出时调用）。 */
  async function close() {
    try {
      await noteStop('close')
    } finally {
      if (sidecarHandle && typeof sidecarHandle.close === 'function') {
        try {
          await sidecarHandle.close()
        } catch (error) {
          noteError(error)
        }
      }
      sidecarHandle = null
      baseUrl = config.sidecarUrl
      sidecarSpawned = false
      if (mode === 'off') state = 'off'
    }
    return snapshot()
  }

  return {
    ensureStarted,
    noteStop,
    poll,
    decide,
    attachToExistingDelivery,
    applyConfig,
    close,
    snapshot,
    normalize: () => config,
  }
}
