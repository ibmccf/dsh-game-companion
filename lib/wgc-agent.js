/**
 * Node side of the WGC capture backend.
 *
 * The capture itself runs inside a powershell.exe process (that is the only
 * host where `IGraphicsCaptureItemInterop::CreateForWindow` works) which loads
 * the .NET Framework projection DLL. This class owns that process and the
 * JSONL protocol:
 *
 *   stdin   one JSON command per line: save / status / stop
 *   stdout  ready / frame / captureStatus / status / error events, plus
 *           `{ id, ev: "ok" | "error", ... }` replies
 *
 * Transport shape and event semantics mirror `CaptureAgent`
 * (lib/agent-client.js): the watch loop calls `ensure()`, `start()`,
 * `save()`, `saveBand()`, `stop()` and the listener registrations without
 * knowing which backend is active. The differences are intentional:
 *
 *   - the constructor only holds runtime resources (`command` + base
 *     `args`, script path, DLL path); it does not know a HWND;
 *   - `ensure()` stages the DLL and checks the script but does NOT spawn;
 *   - `start({ windowTitle, processName, fps, ... })` spawns the PowerShell
 *     host, and the script performs the window match itself (same
 *     FindWindow/ValidateWindow semantics as the BitBlt agent), then reports
 *     the bound hwnd/pid/title/proc in `ready`.
 *
 * Every frame, status and save reply is labelled `backend:'wgc'` and
 * `sourceMode:'window'`; capture-provenance rejects an unlabelled window
 * sample as BitBlt, so a missing label must not be silently trusted.
 *
 * @module dsh-game-companion/wgc-agent
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { changedRatio } from './capture.js'
import { rowCountsFromCells } from './change-classify.js'
import { prepareWgcRuntime, wgcDllPath, wgcScriptPath } from './wgc-capture.js'

/** Reasons that mean "this sampling session is over", not "this frame is bad". */
const TERMINAL_STATUS = new Set(['stopped', 'closed', 'cancelled'])

/** Grid the PowerShell host uses for the coarse colour probe. */
const DEFAULT_GRID = [24, 14]

/** One `rrggbb` cell, the same encoding the BitBlt agent emits. */
const HEX_CELL = /^[0-9a-fA-F]{6}$/u

function isHexGrid(value) {
  return Array.isArray(value) && value.length > 0 && value.every((cell) => typeof cell === 'string' && HEX_CELL.test(cell))
}

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

/**
 * A WGC capture agent: one PowerShell host process, one window.
 *
 * @param {{
 *   command?: string,
 *   args?: string[],
 *   scriptPath?: string,
 *   dllPath?: string,
 *   runtimeDir?: string,
 *   spawnImpl?: typeof spawn,
 *   existsImpl?: (path: string) => boolean,
 *   prepareRuntime?: () => Promise<object>,
 *   platform?: string,
 *   startupTimeoutMs?: number,
 *   statusWaitMs?: number,
 *   commandTimeoutMs?: number,
 *   grid?: number[],
 * }} [options]
 */
export class WgcAgent {
  constructor(options = {}) {
    const command = String(options.command ?? options.powershell ?? 'powershell.exe').trim()
    if (command === '') throw new Error('WgcAgent needs a command')
    const scriptPath = String(options.scriptPath ?? '').trim()
    const args = Array.isArray(options.args)
      ? options.args.map((value) => String(value))
      : scriptPath === ''
        ? []
        : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    if (args.length === 0) {
      throw new Error('WgcAgent needs command args or a script path')
    }
    this.command = command
    this.baseArgs = args
    this.scriptPath = scriptPath
    this.dllPath = String(options.dllPath ?? '').trim()
    this.runtimeDir = String(options.runtimeDir ?? '').trim()
    this.spawnImpl = options.spawnImpl ?? spawn
    this.existsImpl = options.existsImpl ?? existsSync
    this.prepareRuntime = options.prepareRuntime
      ?? (() => prepareWgcRuntime({ dllPath: this.dllPath, ...(this.runtimeDir === '' ? {} : { runtimeDir: this.runtimeDir }) }))
    this.platform = String(options.platform ?? process.platform)
    this.startupTimeoutMs = options.startupTimeoutMs ?? 20000
    this.statusWaitMs = options.statusWaitMs ?? 2500
    this.commandTimeoutMs = options.commandTimeoutMs ?? 8000
    this.grid = Array.isArray(options.grid) && options.grid.length >= 2
      ? [Math.max(1, Math.round(Number(options.grid[0]) || DEFAULT_GRID[0])), Math.max(1, Math.round(Number(options.grid[1]) || DEFAULT_GRID[1]))]
      : DEFAULT_GRID.slice()

    this.backend = 'wgc'
    this.kind = 'wgc'
    this.child = null
    this.prepared = false
    this.preparePromise = null
    this.runtimeDll = ''
    this.readyDeferred = null
    this.readyState = null
    this.statusState = null
    this.statusWaiter = null
    this.lastFrame = null
    this.frameSize = null
    this.target = { hwnd: 0, pid: 0, title: '', proc: '' }
    this.previousMean = null
    this.previous2Mean = null
    this.nextId = 1
    this.pending = new Map()
    this.frameListeners = new Set()
    this.captureStatusListeners = new Set()
    this.statusListeners = new Set()
    this.errorListeners = new Set()
    this.stdoutBuffer = ''
    this.exited = false
    this.disposing = false
    this.wasReady = false
    this.lastError = ''
    this.gridWarning = ''
    this.generation = 0
  }

  /**
   * Prepare the runtime: check the script and stage the projection DLL where the
   * CLR can load it. Never spawns the sampling process.
   * @returns {Promise<this>}
   */
  async ensure() {
    if (this.disposing) throw new Error('WGC agent has been disposed')
    if (this.prepared) return this
    if (this.preparePromise !== null) return this.preparePromise
    this.preparePromise = (async () => {
      if (this.platform !== 'win32') throw new Error('WGC capture requires Windows')
      if (this.scriptPath !== '') {
        let present = false
        try {
          present = this.existsImpl(this.scriptPath) === true
        } catch {
          present = false
        }
        if (!present) {
          throw Object.assign(new Error('缺少窗口采集脚本：' + this.scriptPath), { code: 'script_missing' })
        }
      }
      const runtime = await this.prepareRuntime()
      if (!runtime || runtime.ok !== true) {
        throw Object.assign(new Error(runtime?.reason || '窗口采集组件不可用'), { code: runtime?.code || 'runtime_unavailable' })
      }
      this.runtimeDll = String(runtime.path || '')
      if (this.runtimeDll === '') throw new Error('窗口采集组件路径为空')
      this.prepared = true
      return this
    })()
    try {
      return await this.preparePromise
    } finally {
      this.preparePromise = null
    }
  }

  /**
   * Spawn the PowerShell host for one watch session. The script resolves the
   * target window itself; `ready` reports what it actually bound.
   *
   * @param {{
   *   mode?: string,
   *   windowTitle?: string,
   *   processName?: string,
   *   title?: string,
   *   proc?: string,
   *   hwnd?: number,
   *   fps?: number,
   *   grid?: number[],
   * }} [options]
   * @returns {Promise<object>} start reply merged with the first capture status
   */
  async start(options = {}) {
    await this.ensure()
    if (this.disposing) throw new Error('WGC agent has been disposed')
    if (this.child !== null && !this.exited) throw new Error('WGC capture is already running')
    const mode = String(options.mode ?? 'window')
    if (mode !== 'window') throw new Error('WGC capture only supports the window range')
    const target = {
      hwnd: Math.max(0, Math.round(Number(options.hwnd) || 0)),
      title: String(options.windowTitle ?? options.title ?? ''),
      proc: String(options.processName ?? options.proc ?? ''),
      fps: clampNumber(options.fps, 1, 20, 5),
    }
    if (target.hwnd <= 0 && target.title.trim() === '' && target.proc.trim() === '') {
      throw new Error('WGC capture needs a window handle, title or process name')
    }
    if (Array.isArray(options.grid) && options.grid.length >= 2) {
      this.grid = [
        Math.max(1, Math.round(Number(options.grid[0]) || DEFAULT_GRID[0])),
        Math.max(1, Math.round(Number(options.grid[1]) || DEFAULT_GRID[1])),
      ]
    }
    const args = [
      ...this.baseArgs,
      '-Hwnd', String(target.hwnd),
      '-Title', target.title,
      '-Proc', target.proc,
      '-Fps', String(target.fps),
      '-Dll', this.runtimeDll,
    ]
    this.resetForStart()
    if (this.child !== null) this.terminate()
    this.target = { hwnd: target.hwnd, pid: 0, title: target.title, proc: target.proc }
    let child
    try {
      child = this.spawnImpl(this.command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      this.exited = true
      throw error instanceof Error ? error : new Error(String(error))
    }
    if (!child || typeof child.on !== 'function') {
      this.exited = true
      throw new Error('WGC host process could not be spawned')
    }
    this.child = child
    this.exited = false
    this.attachChild(child)
    const ready = await this.waitForReady()
    const status = await this.waitForCaptureStatus(this.statusWaitMs)
    this.frameSize = {
      w: Number(ready.w) || this.frameSize?.w || 0,
      h: Number(ready.h) || this.frameSize?.h || 0,
    }
    this.applyIdentity(ready)
    return {
      ok: true,
      backend: 'wgc',
      sourceMode: 'window',
      ...ready,
      ...(status === null
        ? { captureStatus: 'error', captureReason: 'status_timeout' }
        : { captureStatus: status.captureStatus, captureReason: status.captureReason ?? '' }),
    }
  }

  /** Wire one spawned child into the protocol parser. */
  attachChild(child) {
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk) => this.handleStdout(chunk))
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk).trim()
      if (text !== '') this.emitError(text.slice(-500))
    })
    child.on('error', (error) => {
      // A child from an already-terminated session must not fail the next one.
      if (this.child !== child) return
      this.lastError = error instanceof Error ? error.message : String(error)
      this.exited = true
      this.failReady(new Error(this.lastError))
      this.failStatus(new Error(this.lastError))
      this.emitError(this.lastError)
    })
    child.on('close', (code) => {
      if (this.child !== child) return
      this.exited = true
      const reason = 'WGC helper exited with code ' + code + (this.lastError ? ': ' + this.lastError : '')
      this.failReady(new Error(reason))
      this.failStatus(new Error(reason))
      for (const [, waiter] of this.pending) waiter.reject(new Error(reason))
      this.pending.clear()
      if (!this.disposing && this.wasReady) this.emitError(reason)
      this.child = null
    })
  }

  /** Reset per-session state before a new spawn. */
  resetForStart() {
    this.stdoutBuffer = ''
    this.readyState = null
    this.readyDeferred = null
    this.statusState = null
    if (this.statusWaiter !== null) {
      this.statusWaiter.resolve(null)
      this.statusWaiter = null
    }
    this.lastFrame = null
    this.frameSize = null
    this.previousMean = null
    this.previous2Mean = null
    this.target = { hwnd: 0, pid: 0, title: '', proc: '' }
    this.wasReady = false
    this.exited = false
    this.lastError = ''
    this.generation += 1
  }

  /** Wait for the script's ready event; a timeout kills the host. */
  waitForReady() {
    if (this.readyState !== null) return Promise.resolve(this.readyState)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.lastError = 'WGC helper did not become ready in time'
        this.readyDeferred = null
        const error = new Error(this.lastError)
        this.terminate()
        reject(error)
      }, this.startupTimeoutMs)
      this.readyDeferred = {
        resolve: (state) => {
          clearTimeout(timer)
          this.readyDeferred = null
          resolve(state)
        },
        reject: (error) => {
          clearTimeout(timer)
          this.readyDeferred = null
          reject(error)
        },
      }
    })
  }

  /** Wait for one captureStatus event; null means the script never reported one. */
  waitForCaptureStatus(timeoutMs) {
    if (this.statusState !== null) return Promise.resolve(this.statusState)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.statusWaiter = null
        resolve(null)
      }, timeoutMs)
      this.statusWaiter = {
        resolve: (state) => {
          clearTimeout(timer)
          this.statusWaiter = null
          resolve(state)
        },
        reject: (error) => {
          clearTimeout(timer)
          this.statusWaiter = null
          reject(error)
        },
      }
    })
  }

  failReady(error) {
    if (this.readyDeferred !== null) this.readyDeferred.reject(error)
  }

  failStatus(error) {
    if (this.statusWaiter !== null) this.statusWaiter.reject(error)
  }

  /** Parse and dispatch JSON lines from the host. */
  handleStdout(chunk) {
    this.stdoutBuffer += chunk
    let index = this.stdoutBuffer.indexOf('\n')
    while (index !== -1) {
      const line = this.stdoutBuffer.slice(0, index).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1)
      if (line !== '') this.handleMessage(line)
      index = this.stdoutBuffer.indexOf('\n')
    }
  }

  /** Dispatch one decoded message: a reply when it carries a pending id, else an event. */
  handleMessage(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message === null || typeof message !== 'object') return
    if (message.id !== undefined && this.pending.has(message.id)) {
      const waiter = this.pending.get(message.id)
      this.pending.delete(message.id)
      if (message.ev === 'error') {
        waiter.reject(Object.assign(new Error(message.msg ?? message.message ?? 'WGC helper error'), {
          captureStatus: 'error',
          captureReason: message.code ?? message.captureReason ?? 'helper_error',
          capture: message,
        }))
      } else {
        waiter.resolve(message)
      }
      return
    }
    switch (message.ev) {
      case 'ready':
        this.readyState = message
        this.wasReady = true
        if (this.readyDeferred !== null) this.readyDeferred.resolve(message)
        return
      case 'captureStatus': {
        const state = { ...message }
        this.statusState = state
        this.applyIdentity(state)
        for (const listener of this.captureStatusListeners) {
          try { listener(state) } catch { /* a listener must not stop sampling */ }
        }
        if (this.statusWaiter !== null) this.statusWaiter.resolve(state)
        return
      }
      case 'frame':
        this.emitFrame(message)
        return
      case 'status':
        for (const listener of this.statusListeners) {
          try { listener(message) } catch { /* a listener must not stop sampling */ }
        }
        if (TERMINAL_STATUS.has(String(message.status ?? ''))) {
          this.exited = true
          this.failStatus(new Error('WGC helper reported status ' + String(message.status)))
        }
        return
      case 'error':
        this.emitError(message.msg ?? message.message ?? 'WGC helper error')
        return
      default:
        return
    }
  }

  /** Track the target identity the host reports, so replies can be annotated. */
  applyIdentity(message) {
    if (!message || typeof message !== 'object') return
    if (Number(message.hwnd) > 0) this.target.hwnd = Number(message.hwnd)
    if (Number(message.pid) > 0) this.target.pid = Number(message.pid)
    if (typeof message.title === 'string' && message.title !== '') this.target.title = message.title
    if (typeof message.proc === 'string' && message.proc !== '') this.target.proc = message.proc
  }

  /**
   * Normalize one frame into the shape onAgentFrame() expects. The native
   * protocol promises seq/t/mean/hash; the watch loop compares `diff`,
   * `rows` and `back`, which the BitBlt agent computes natively. Here they are
   * derived from the same `mean` grid with the same helpers, and the current
   * captureStatus is attached so provenance can verify the frame.
   */
  emitFrame(message) {
    const frame = { ...message }
    if (frame.backend === undefined) frame.backend = 'wgc'
    if (frame.sourceMode === undefined) frame.sourceMode = 'window'
    const grid = this.grid
    const mean = Array.isArray(frame.mean) ? frame.mean : null
    const usableMean = mean !== null && isHexGrid(mean) ? mean : null
    if (frame.i === undefined) frame.i = Number(frame.seq) || 0
    frame.i = Number(frame.i) || 0
    if (frame.sampledAt === undefined || !(Number(frame.sampledAt) > 0)) {
      frame.sampledAt = Number(frame.t) || Date.now()
    } else {
      frame.sampledAt = Number(frame.sampledAt)
    }
    if (!(Number(frame.w) > 0) && this.frameSize) frame.w = this.frameSize.w
    if (!(Number(frame.h) > 0) && this.frameSize) frame.h = this.frameSize.h
    if (usableMean !== null) {
      if (typeof frame.diff !== 'number') {
        frame.diff = this.previousMean === null ? 0 : changedRatio(this.previousMean, usableMean)
      }
      if (!Array.isArray(frame.rows) && this.previousMean !== null) {
        const rows = rowCountsFromCells(this.previousMean, usableMean, grid[0], grid[1])
        if (rows !== null) {
          frame.rows = rows
          frame.cols = grid[0]
        }
      }
      if (frame.back === undefined) {
        frame.back = this.previous2Mean === null ? null : changedRatio(this.previous2Mean, usableMean)
      }
      this.previous2Mean = this.previousMean
      this.previousMean = usableMean
    } else if (mean !== null && this.previousMean !== null && typeof frame.diff !== 'number') {
      // A grid in an unexpected encoding (numbers, triplets, …) leaves the
      // change ratio unknowable. Report it once instead of inventing a value
      // or saving every frame as if the scene had moved.
      frame.diff = 0
      if (this.gridWarning === '') {
        this.gridWarning = 'WGC frame mean grid is not rrggbb; change detection is paused'
        this.emitError(this.gridWarning)
      }
    }
    if (typeof frame.diff !== 'number') frame.diff = 0
    if (frame.back === undefined) frame.back = null
    if (frame.captureStatus === undefined && this.statusState !== null) {
      frame.captureStatus = this.statusState.captureStatus
      if (frame.captureReason === undefined && this.statusState.captureReason !== undefined) {
        frame.captureReason = this.statusState.captureReason
      }
    }
    for (const key of ['hwnd', 'pid', 'title', 'proc']) {
      if ((frame[key] === undefined || frame[key] === 0 || frame[key] === '') && this.target[key] !== undefined) {
        frame[key] = this.target[key]
      }
    }
    this.applyIdentity(frame)
    this.lastFrame = frame
    if (Number(frame.w) > 0 && Number(frame.h) > 0) this.frameSize = { w: Number(frame.w), h: Number(frame.h) }
    for (const listener of this.frameListeners) {
      try { listener(frame) } catch { /* a listener must not stop sampling */ }
    }
  }

  /** Attach the current provenance state to a save reply. */
  annotateReply(reply) {
    const out = reply !== null && typeof reply === 'object' ? { ...reply } : {}
    if (out.ok === undefined && out.ev === 'ok') out.ok = true
    if (out.backend === undefined) out.backend = 'wgc'
    if (out.sourceMode === undefined) out.sourceMode = 'window'
    const status = this.statusState
    if (out.captureStatus === undefined && status !== null) {
      out.captureStatus = status.captureStatus
      if (out.captureReason === undefined && status.captureReason !== undefined) out.captureReason = status.captureReason
    }
    if (!(Number(out.sampledAt) > 0)) {
      out.sampledAt = Number(this.lastFrame?.sampledAt) || Number(status?.sampledAt) || 0
    }
    for (const key of ['hwnd', 'pid', 'title', 'proc']) {
      if (out[key] === undefined) {
        const value = this.lastFrame?.[key] ?? status?.[key] ?? this.target[key]
        if (value !== undefined) out[key] = value
      }
    }
    return out
  }

  emitError(message) {
    this.lastError = String(message)
    for (const listener of this.errorListeners) {
      try { listener(this.lastError) } catch { /* a listener must not stop sampling */ }
    }
  }

  /** Send one command and wait for its id-tagged reply. */
  async send(command, timeoutMs = this.commandTimeoutMs) {
    if (this.disposing) throw new Error('WGC agent has been disposed')
    await this.ensure()
    if (this.exited || this.child === null) throw new Error(this.lastError || 'WGC helper is not running')
    const id = this.nextId++
    const payload = JSON.stringify({ ...command, id }) + '\n'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.lastError = 'WGC helper did not answer "' + command.cmd + '" in ' + timeoutMs + ' ms'
        // A timed-out stdin command leaves the host state unknown; kill it so a
        // later command cannot run against a half-consumed protocol.
        this.terminate()
        reject(new Error(this.lastError))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      try {
        this.child.stdin.write(payload, 'utf8')
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /** Ask the host for its current state. */
  async status() {
    const reply = await this.send({ cmd: 'status' }, 4000)
    return this.annotateReply(reply)
  }

  /**
   * Save the newest frame as a PNG. Signature matches CaptureAgent.save:
   * `save(path, maxWidth, crop, { rect, sampleId })`; an options-object second
   * argument is accepted too so callers that only know the WGC shape work.
   */
  async save(path, maxWidthOrOptions = 0, crop = false, options = {}) {
    const opts = maxWidthOrOptions !== null && typeof maxWidthOrOptions === 'object'
      ? { ...maxWidthOrOptions }
      : { ...options, maxWidth: maxWidthOrOptions, crop }
    const command = {
      cmd: 'save',
      path: String(path),
      maxWidth: Math.max(0, Math.round(Number(opts.maxWidth) || 0)),
      crop: opts.crop === true,
    }
    if (Array.isArray(opts.rect) && opts.rect.length === 4) command.rect = opts.rect.map(Number)
    if (Number.isFinite(Number(opts.sampleId))) command.sampleId = Number(opts.sampleId)
    const reply = await this.send(command)
    return this.annotateReply(reply)
  }

  /**
   * Save one dialogue band. CaptureAgent delegates the fractional crop to
   * PowerShell; the WGC host only accepts pixel rects, so the fractions are
   * converted here against the frame size reported by `ready`/frames.
   */
  async saveBand(path, options = {}) {
    const rect = Array.isArray(options.rect) && options.rect.length === 4
      ? options.rect.map(Number)
      : this.bandRect(options)
    if (rect === null) {
      return {
        ok: false,
        ev: 'error',
        backend: 'wgc',
        sourceMode: 'window',
        captureStatus: 'error',
        captureReason: 'band_size_unknown',
      }
    }
    return this.save(path, { maxWidth: options.maxWidth, crop: false, rect, sampleId: options.sampleId })
  }

  /** Convert `{ top, bottom }` fractions into a pixel rect, when the size is known. */
  bandRect(options = {}) {
    const size = this.frameSize || {}
    const width = Number(size.w) || 0
    const height = Number(size.h) || 0
    if (!(width > 0 && height > 0)) return null
    const top = clampNumber(options.top, 0, 1, 0.55)
    const bottom = clampNumber(options.bottom, 0, 1, 1)
    const low = Math.min(top, bottom)
    const high = Math.max(top, bottom)
    const y = Math.round(low * height)
    const h = Math.round((high - low) * height)
    if (h <= 0 || y >= height) return null
    return [0, y, width, Math.min(h, height - y)]
  }

  /** Stop sampling and release the PowerShell host. The instance can start again. */
  async stop() {
    const child = this.child
    if (child === null) return { ok: true, stopped: true }
    let reply = { ok: true, stopped: true }
    if (!this.exited) {
      try {
        const answer = await this.send({ cmd: 'stop' }, 4000)
        reply = { ok: true, stopped: true, ...answer }
        if (reply.ev === 'ok') reply.ok = true
      } catch {
        reply = { ok: false, stopped: false }
      }
    }
    this.terminate()
    return reply
  }

  /** Release the child process and per-session state without marking the agent disposed. */
  terminate() {
    const child = this.child
    this.child = null
    this.exited = true
    this.readyState = null
    this.statusState = null
    this.lastFrame = null
    this.frameSize = null
    this.previousMean = null
    this.previous2Mean = null
    this.target = { hwnd: 0, pid: 0, title: '', proc: '' }
    this.stdoutBuffer = ''
    this.failReady(new Error('WGC capture stopped'))
    if (this.statusWaiter !== null) this.statusWaiter.resolve(null)
    for (const [, waiter] of this.pending) waiter.reject(new Error('WGC helper stopped'))
    this.pending.clear()
    if (child !== null) {
      try { child.stdin.end() } catch { /* already closed */ }
      try { child.kill() } catch { /* already gone */ }
    }
  }

  /** Stop sampling and make the instance unusable (plugin unload / backend switch). */
  async dispose() {
    // Send the graceful stop before marking the agent disposed: send() refuses
    // once disposing is set. The kill in terminate() is the fallback.
    try {
      await this.stop()
    } catch {
      /* stopping a dead helper is not an error */
    }
    this.disposing = true
    this.terminate()
  }

  onFrame(listener) { this.frameListeners.add(listener); return () => this.frameListeners.delete(listener) }
  onCaptureStatus(listener) { this.captureStatusListeners.add(listener); return () => this.captureStatusListeners.delete(listener) }
  onStatus(listener) { this.statusListeners.add(listener); return () => this.statusListeners.delete(listener) }
  onError(listener) { this.errorListeners.add(listener); return () => this.errorListeners.delete(listener) }
}

/**
 * Convenience factory for the production runtime: a powershell.exe host that
 * runs the bundled script with the staged projection DLL. Explicit
 * `command`/`args` win, which is how tests substitute a fake helper.
 *
 * @param {ConstructorParameters<typeof WgcAgent>[0]} [options]
 * @returns {WgcAgent}
 */
export function createWgcAgent(options = {}) {
  const scriptPath = String(options.scriptPath ?? wgcScriptPath()).trim()
  const dllPath = String(options.dllPath ?? wgcDllPath()).trim()
  const args = Array.isArray(options.args)
    ? options.args
    : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
  return new WgcAgent({
    ...options,
    command: options.command ?? options.powershell ?? 'powershell.exe',
    args,
    scriptPath,
    dllPath,
  })
}
