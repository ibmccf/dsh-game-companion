/**
 * Node side of the persistent capture agent.
 *
 * The agent (`capture-agent.ps1`) is a long-lived PowerShell process that does
 * GDI BitBlt in-process, so a frame costs milliseconds instead of the 0.6-1.5 s
 * a fresh `powershell.exe` costs. Commands travel through a small JSON file
 * because a blocking stdin read would stall sampling; frames, results and
 * errors come back as JSON lines on stdout.
 *
 * Transient capture blocks are ordinary replies/status transitions; they must
 * not be confused with transport/native errors or retried against the desktop.
 *
 * @module dsh-game-companion/agent-client
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const AGENT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'capture-agent.ps1')

/** A capture agent that answers commands and streams frame statistics. */
export class CaptureAgent {
  constructor(options = {}) {
    this.startupTimeoutMs = options.startupTimeoutMs ?? 20000
    this.commandTimeoutMs = options.commandTimeoutMs ?? 12000
    this.child = null
    this.stateFile = null
    this.ready = null
    this.nextId = 1
    this.pending = new Map()
    this.frameListeners = new Set()
    /** Low-resolution frames for the action branch; separate so a broken branch cannot stop sampling. */
    this.rawFrameListeners = new Set()
    this.captureStatusListeners = new Set()
    this.errorListeners = new Set()
    this.commandTail = Promise.resolve()
    this.stdoutBuffer = ''
    this.exited = false
    this.lastError = ''
  }

  /** Spawn the agent and resolve once it announces readiness. */
  async ensure() {
    if (this.terminated) throw new Error('capture agent has been disposed')
    if (this.ready) return this.ready
    if (process.platform !== 'win32') throw new Error('the capture agent requires Windows')
    this.ready = new Promise((resolve, reject) => {
      const stateFile = join(tmpdir(), `dsh-game-companion-agent-${process.pid}-${randomUUID()}.cmd.json`)
      this.stateFile = stateFile
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', AGENT_SCRIPT, '-StateFile', stateFile],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      this.child = child
      const timer = setTimeout(() => {
        this.lastError = 'capture agent did not become ready in time'
        fail(new Error(this.lastError))
      }, this.startupTimeoutMs)
      const fail = (error) => {
        clearTimeout(timer)
        this.exited = true
        try { child.kill() } catch { /* already gone */ }
        reject(error)
      }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk) => this.handleStdout(chunk))
      child.stderr.on('data', (chunk) => {
        this.emitError(String(chunk).trim().slice(-500))
      })
      child.on('error', (error) => {
        this.lastError = error.message
        fail(error)
      })
      child.on('close', (code) => {
        this.exited = true
        const reason = `capture agent exited with code ${code}${this.lastError ? ': ' + this.lastError : ''}`
        clearTimeout(timer)
        for (const [, waiter] of this.pending) waiter.reject(new Error(reason))
        this.pending.clear()
        if (!this.disposing && this.wasReady) this.emitError(reason)
        reject(new Error(reason))
      })
      this.onceReady = () => {
        this.wasReady = true
        clearTimeout(timer)
        resolve(this)
      }
    })
    return this.ready
  }

  /** Parse one JSON line from the agent. */
  handleStdout(chunk) {
    this.stdoutBuffer += chunk
    let index = this.stdoutBuffer.indexOf('\n')
    while (index !== -1) {
      const line = this.stdoutBuffer.slice(0, index).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1)
      if (line.length > 0) this.handleMessage(line)
      index = this.stdoutBuffer.indexOf('\n')
    }
  }

  /** Dispatch one decoded message. */
  handleMessage(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.ev === 'ready') {
      if (typeof this.onceReady === 'function') this.onceReady()
      return
    }
    if (message.ev === 'captureStatus') {
      for (const listener of this.captureStatusListeners) {
        try { listener(message) } catch { /* a listener must not stop sampling */ }
      }
      return
    }
    if (message.ev === 'frame') {
      for (const listener of this.frameListeners) {
        try { listener(message) } catch { /* a listener must not stop sampling */ }
      }
      return
    }
    // Low-resolution frames requested only when the action branch is on. They are
    // metadata only (seq/ms/path): the model worker opens the files itself, so a
    // slow or mid-way branch never blocks this parser.
    if (message.ev === 'rawframe' || message.ev === 'rawframe-error') {
      for (const listener of this.rawFrameListeners) {
        try { listener(message) } catch { /* a listener must not stop sampling */ }
      }
      return
    }
    if (message.ev === 'error' && (message.id === undefined || message.id === 0)) {
      this.emitError(message.msg ?? 'capture agent error')
      return
    }
    const waiter = this.pending.get(message.id)
    if (waiter === undefined) return
    this.pending.delete(message.id)
    if (message.ev === 'error') {
      waiter.reject(Object.assign(new Error(message.msg ?? 'capture agent error'), {
        captureStatus: 'error',
        captureReason: message.captureReason,
        capture: message,
      }))
    } else waiter.resolve(message)
  }

  /** Send one command and wait for the matching response. */
  send(command, timeoutMs = this.commandTimeoutMs) {
    // The single command file is a mailbox, not a queue. Without serialization
    // status, saveBand and stop can overwrite one another before native claims it.
    const result = this.commandTail.then(() => this.sendOne(command, timeoutMs))
    this.commandTail = result.catch(() => {})
    return result
  }

  async sendOne(command, timeoutMs) {
    await this.ensure()
    if (this.exited) throw new Error(this.lastError || 'capture agent is not running')
    const id = this.nextId++
    const payload = JSON.stringify({ ...command, id })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.lastError = `capture agent did not answer "${command.cmd}" in ${timeoutMs} ms`
        // A timeout leaves the mailbox state unknown. Kill rather than letting a
        // later command replace or run after an unacknowledged capture command.
        this.exited = true
        try { this.child.kill() } catch { /* already gone */ }
        reject(new Error(this.lastError))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      // Atomic claim: write a temp file, then rename over the command path, so the
      // agent never reads a half-written command.
      const tempPath = `${this.stateFile}.tmp`
      try {
        writeFileSync(tempPath, payload, 'utf8')
        renameSync(tempPath, this.stateFile)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  /**
   * Start sampling.
   *
   * `lock` keeps the first verified foreground HWND/PID/thread until restart.
   * `once` retains the initial sample without starting the sampling loop.
   * `mask` paints black only in explicit screen/region mode; window overlays block.
   * @param {{mode?:'window'|'screen'|'region', once?:boolean, title?:string, proc?:string, region?:number[], fps?:number, grid?:number[], tolerance?:number, lock?:boolean, mask?:Array<{title?:string, proc?:string}>}} options
   */
  start(options) {
    return this.send({ cmd: 'start', ...options })
  }

  /** Stop sampling. */
  stop() {
    return this.send({ cmd: 'stop' })
  }

  /** Ask the agent for its current state. */
  status() {
    return this.send({ cmd: 'status' }, 4000)
  }

  /**
   * Save the newest frame as a PNG.
   *
   * Without `options.rect` this saves the whole captured region (optionally
   * trimming letterbox bars). With a 4-element `rect` (`[x, y, w, h]`, pixels
   * relative to the captured region) it saves just that rectangle — the host
   * uses the same rectangle for the picture and the OCR band, so both agree.
   * @param {string} path destination path
   * @param {number} maxWidth longest edge
   * @param {boolean} [crop] trim near-black letterbox bars before scaling (ignored with `rect`)
   * @param {{rect?:number[], sampleId?:number}} [options]
   */
  save(path, maxWidth, crop = false, options = {}) {
    const payload = { cmd: 'save', path, maxWidth, crop, sampleId: options.sampleId }
    if (Array.isArray(options.rect) && options.rect.length === 4) {
      payload.rect = options.rect.map(Number)
    }
    return this.send(payload, this.commandTimeoutMs)
  }

  /**
   * Save one slice of the newest frame as a PNG.
   *
   * Either a pixel `rect` (`[x, y, w, h]`, relative to the captured region) or
   * the legacy height fractions (`top`, `bottom`) select the slice. The rect
   * form is what lets the host read only the game's dialogue box instead of the
   * whole lower half of the browser window.
   * @param {string} path destination path
   * @param {{top?:number, bottom?:number, maxWidth?:number, rect?:number[], sampleId?:number}} [options]
   */
  saveBand(path, options = {}) {
    const payload = {
      cmd: 'saveband',
      path,
      top: options.top ?? 0.55,
      bottom: options.bottom ?? 1,
      maxWidth: options.maxWidth ?? 0,
      sampleId: options.sampleId,
    }
    if (Array.isArray(options.rect) && options.rect.length === 4) {
      payload.rect = options.rect.map(Number)
    }
    return this.send(payload, this.commandTimeoutMs)
  }

  /** Run Windows OCR on the newest still-valid sampled frame. */
  ocr(options = {}) {
    return this.send({ cmd: 'ocr', sampleId: options.sampleId })
  }

  /** Observe transient blockers and recoveries separately from frame/error events. */
  onCaptureStatus(listener) {
    this.captureStatusListeners.add(listener)
    return () => this.captureStatusListeners.delete(listener)
  }

  /** Register a raw low-resolution frame listener; returns the disposer. */
  onRawFrame(listener) {
    this.rawFrameListeners.add(listener)
    return () => this.rawFrameListeners.delete(listener)
  }

  /** Register a per-frame listener; returns the disposer. */
  onFrame(listener) {
    this.frameListeners.add(listener)
    return () => this.frameListeners.delete(listener)
  }

  emitError(message) {
    if (!message) return
    this.lastError = message
    for (const listener of this.errorListeners) {
      try { listener(message) } catch { /* a listener must not stop sampling */ }
    }
  }

  /** Register an error listener; returns the disposer. */
  onError(listener) {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  /** Stop the process and remove the command file. */
  async dispose({ force = false } = {}) {
    this.disposing = true
    try {
      if (force) {
        this.terminated = true
        this.exited = true
      }
      if (this.child && !this.exited) {
        await this.send({ cmd: 'exit' }, 2000).catch(() => {})
      }
    } finally {
      this.terminated = true
      try { if (this.child) this.child.kill() } catch { /* already gone */ }
      if (this.stateFile) await rm(this.stateFile, { force: true }).catch(() => {})
    }
  }
}

/** Read the agent script for diagnostics and tests. */
export function agentScriptPath() {
  return AGENT_SCRIPT
}
