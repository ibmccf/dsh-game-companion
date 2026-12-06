/**
 * Node side of the persistent Windows Graphics Capture helper.
 *
 * The helper is a native process that holds one GraphicsCaptureItem for a HWND
 * and streams frame statistics. It is deliberately separate from
 * `CaptureAgent` (lib/agent-client.js): that one drives PowerShell and GDI
 * BitBlt, this one speaks a small JSONL protocol to a native executable. Both
 * expose the same shape so the watch loop does not branch on the backend.
 *
 * Transport: JSON lines on stdout for events and replies, JSON lines on stdin
 * for commands. stdin is read on a background thread inside the helper, so a
 * command never stalls sampling; a file mailbox (what the PowerShell agent
 * needs) is unnecessary here.
 *
 * Every frame and status must carry `sourceMode:'window'` and
 * `backend:'wgc'`; without the label `capture-provenance` treats a window
 * sample as BitBlt, which is exactly the wrong-source bug this backend must
 * never introduce.
 *
 * @module dsh-game-companion/wgc-agent
 */
import { spawn } from 'node:child_process'

/** Reasons that mean "this frame is not usable", not "the helper is broken". */
const TERMINAL_STATUS = new Set(['stopped', 'closed', 'cancelled'])

/** A capture helper that answers commands and streams frame statistics. */
export class WgcAgent {
  /**
   * @param {{
   *   helperPath: string,
   *   hwnd: number,
   *   fps?: number,
   *   startupTimeoutMs?: number,
   *   commandTimeoutMs?: number,
   *   spawnImpl?: typeof spawn,
   * }} options
   */
  constructor(options = {}) {
    if (typeof options.helperPath !== 'string' || options.helperPath === '') {
      throw new Error('WgcAgent needs a helper path')
    }
    this.helperPath = options.helperPath
    this.hwnd = Number(options.hwnd) || 0
    this.fps = Number(options.fps) || 5
    this.startupTimeoutMs = options.startupTimeoutMs ?? 15000
    this.commandTimeoutMs = options.commandTimeoutMs ?? 8000
    this.spawnImpl = options.spawnImpl ?? spawn
    this.child = null
    this.ready = null
    this.readyState = null
    this.nextId = 1
    this.pending = new Map()
    this.frameListeners = new Set()
    this.statusListeners = new Set()
    this.errorListeners = new Set()
    this.stdoutBuffer = ''
    this.exited = false
    this.disposing = false
    this.wasReady = false
    this.lastError = ''
  }

  /** Spawn the helper and resolve once it announces readiness. */
  async ensure() {
    if (this.ready) return this.ready
    if (this.disposing) throw new Error('WGC helper is not running')
    if (process.platform !== 'win32') throw new Error('the WGC helper requires Windows')
    if (this.hwnd <= 0) throw new Error('WgcAgent needs a window handle')
    this.ready = new Promise((resolve, reject) => {
      const args = ['--capture', '--hwnd', String(this.hwnd), '--fps', String(this.fps)]
      const child = this.spawnImpl(this.helperPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      this.child = child
      const timer = setTimeout(() => {
        this.lastError = 'WGC helper did not become ready in time'
        fail(new Error(this.lastError))
      }, this.startupTimeoutMs)
      const fail = (error) => {
        clearTimeout(timer)
        this.exited = true
        try { child.kill() } catch { /* already gone */ }
        reject(error)
      }
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk) => this.handleStdout(chunk))
      child.stderr?.on('data', (chunk) => {
        const text = String(chunk).trim()
        if (text !== '') this.emitError(text.slice(-500))
      })
      child.on('error', (error) => {
        this.lastError = error.message
        fail(error)
      })
      child.on('close', (code) => {
        this.exited = true
        const reason = 'WGC helper exited with code ' + code + (this.lastError ? ': ' + this.lastError : '')
        clearTimeout(timer)
        for (const [, waiter] of this.pending) waiter.reject(new Error(reason))
        this.pending.clear()
        if (!this.disposing && this.wasReady) this.emitError(reason)
        reject(new Error(reason))
      })
      this.onceReady = (state) => {
        this.wasReady = true
        this.readyState = state
        clearTimeout(timer)
        resolve(this)
      }
    })
    return this.ready
  }

  /** Parse and dispatch JSON lines from the helper. */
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

  /** Dispatch one decoded message: a reply when it carries an id, else an event. */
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
        waiter.reject(Object.assign(new Error(message.msg ?? 'WGC helper error'), {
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
        if (typeof this.onceReady === 'function') this.onceReady(message)
        return
      case 'frame':
        for (const listener of this.frameListeners) {
          try { listener(message) } catch { /* a listener must not stop sampling */ }
        }
        return
      case 'status':
        for (const listener of this.statusListeners) {
          try { listener(message) } catch { /* a listener must not stop sampling */ }
        }
        if (TERMINAL_STATUS.has(String(message.status ?? ''))) this.exited = true
        return
      case 'error':
        this.emitError(message.msg ?? 'WGC helper error')
        return
      default:
        return
    }
  }

  emitError(message) {
    this.lastError = String(message)
    for (const listener of this.errorListeners) {
      try { listener(this.lastError) } catch { /* a listener must not stop sampling */ }
    }
  }

  /** Send one command and wait for its reply. */
  async send(command, timeoutMs = this.commandTimeoutMs) {
    if (this.disposing) throw new Error('WGC helper is not running')
    await this.ensure()
    if (this.exited) throw new Error(this.lastError || 'WGC helper is not running')
    const id = this.nextId++
    const payload = JSON.stringify({ ...command, id }) + '\n'
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.lastError = 'WGC helper did not answer "' + command.cmd + '" in ' + timeoutMs + ' ms'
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

  /** Start sampling (the spawn already does this; kept for symmetry with CaptureAgent). */
  async start(options = {}) {
    await this.ensure()
    return { ok: true, backend: 'wgc', sourceMode: 'window', hwnd: this.hwnd, ...(this.readyState ?? {}), ...options }
  }

  /** Stop sampling and wait for the helper to confirm. */
  async stop() {
    if (!this.child || this.exited) return { ok: true, stopped: true }
    try {
      return await this.send({ cmd: 'stop' }, 4000)
    } catch {
      return { ok: false, stopped: false }
    }
  }

  /** Ask the helper for its current state. */
  async status() {
    return this.send({ cmd: 'status' }, 4000)
  }

  /**
   * Save the newest frame as a PNG.
   * @param {string} path
   * @param {{ maxWidth?: number, crop?: boolean, rect?: number[], sampleId?: number }} [options]
   */
  async save(path, options = {}) {
    const reply = await this.send({
      cmd: 'save',
      path,
      maxWidth: options.maxWidth,
      crop: options.crop === true,
      rect: Array.isArray(options.rect) ? options.rect : undefined,
      sampleId: options.sampleId,
    })
    return { ...reply, backend: 'wgc', sourceMode: 'window' }
  }

  /** Save one OCR band (the helper crops it; the Host never re-derives coordinates). */
  async saveBand(path, options = {}) {
    return this.save(path, options)
  }

  onFrame(listener) { this.frameListeners.add(listener); return () => this.frameListeners.delete(listener) }
  onStatus(listener) { this.statusListeners.add(listener); return () => this.statusListeners.delete(listener) }
  onError(listener) { this.errorListeners.add(listener); return () => this.errorListeners.delete(listener) }

  /** Stop the helper and release every waiter. */
  async dispose() {
    this.disposing = true
    try { await this.stop() } catch { /* stopping a dead helper is not an error */ }
    if (this.child && !this.exited) {
      try { this.child.stdin.end() } catch { /* already closed */ }
      try { this.child.kill() } catch { /* already gone */ }
    }
    this.child = null
    this.ready = null
    this.exited = true
    for (const [, waiter] of this.pending) waiter.reject(new Error('WGC helper disposed'))
    this.pending.clear()
  }
}
