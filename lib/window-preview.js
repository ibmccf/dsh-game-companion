import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CaptureAgent } from './agent-client.js'
import { createWgcAgent } from './wgc-agent.js'
import { resolveCaptureRect } from './capture-rect.js'
import { pngSize } from './legibility.js'

const MAX_BODY = 4096
const MAX_EDGE = 1000
const MAX_PNG = 5 * 1024 * 1024
const fail = (status, message) => Object.assign(new Error(message), { status })
const switched = () => fail(409, '盯屏已关闭或切换，请重新预览。')

function readOptions(request, signal) {
  return new Promise((resolve, reject) => {
    let bytes = 0
    const chunks = []
    const clean = () => {
      request.off('data', data).off('end', end).off('error', error).off('aborted', abort)
      signal.removeEventListener('abort', abort)
    }
    const error = (reason) => { clean(); reject(reason) }
    const abort = () => error(signal.reason || fail(400, '预览请求已中断。'))
    const data = (chunk) => {
      const buffer = Buffer.from(chunk)
      bytes += buffer.length
      if (bytes > MAX_BODY) error(fail(413, '预览请求过大。'))
      else chunks.push(buffer)
    }
    const end = () => {
      clean()
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const { windowTitle = '', processName = '', windowCaptureBackend, captureRect = '', autoVideoBox = false } = body
        if (!['bitblt', 'wgc'].includes(windowCaptureBackend) || typeof autoVideoBox !== 'boolean' ||
            ![windowTitle, processName, captureRect].every(x => typeof x === 'string' && !x.includes('\0')) ||
            !(windowTitle.trim() || processName.trim())) throw new Error()
        resolve({ windowTitle: windowTitle.trim(), processName: processName.trim(),
          backend: windowCaptureBackend, captureRect: captureRect.trim(), autoVideoBox })
      } catch { reject(fail(400, '请选择采集后端和窗口标题或进程，并检查预览参数。')) }
    }
    request.on('data', data).once('end', end).once('error', error).once('aborted', abort)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

function verifyRequest(req, admit) {
  const headers = req.headers || {}
  if (req.method !== 'POST') throw fail(405, '预览需要 POST 请求。')
  if (!['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket?.remoteAddress)) throw fail(403, '只允许本机预览。')
  const host = headers.host
  const scheme = req.socket.encrypted ? 'https' : 'http'
  const denied = () => fail(403, '请从本机 DSH 配置页打开预览。')
  if (typeof host !== 'string' || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host)) throw denied()
  const url = URL.canParse(`${scheme}://${host}`) ? new URL(`${scheme}://${host}`) : null
  if (!url || Number(url.port || (scheme === 'https' ? 443 : 80)) !== req.socket.localPort) throw denied()
  if (headers.origin !== undefined && headers.origin !== url.origin) throw denied()
  if (headers['sec-fetch-site'] !== undefined && headers['sec-fetch-site'] !== 'same-origin') throw denied()
  if (headers['x-fgc-preview'] !== '1') throw denied()
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(headers['content-type'] || '')) throw fail(415, '预览仅接受 application/json。')
  // Desktop verifies dsh-app://app and strips Origin and Sec-Fetch-Site. In both
  // transports require the actual signed cookie for the Host's browser peer.
  if (!admit(req)) throw denied()
  if (Number(headers['content-length']) > MAX_BODY) throw fail(413, '预览请求过大。')
}

function captureError(error) {
  if (error?.status) return error
  const detail = String(error?.message || error)
  if (/masked|preview mask/i.test(detail)) return fail(409, '窗口受遮罩保护，无法显示预览。')
  if (/obscured_window|foreground|occlu/i.test(detail)) return fail(409, '窗口未在前台或被遮挡，请移开遮挡窗口或选择 WGC。')
  if (/not.found|target_gone|window.closed|window.minimized|target_mismatch|target_replaced|target_offscreen|target_too_small|incomplete_window/i.test(detail)) return fail(409, '找不到完整可见的目标窗口，请确认窗口仍打开且未最小化。')
  if (/timeout|in time|did not answer/i.test(detail)) return fail(504, '读取窗口超时，请重新预览。')
  if (/invalid.title.regex|正则|regular expression|regex/i.test(detail)) return fail(400, '窗口标题的正则表达式无效。')
  if (/missing|dll|script_missing|缺少|item-create-failed|requires Windows/i.test(detail)) return fail(502, '窗口采集组件不可用，请检查所选后端。')
  if (/changed|sample_replaced/i.test(detail)) return fail(409, '目标窗口或画面已变化，请重新预览。')
  return fail(502, '所选后端无法读取窗口，请检查目标与采集组件。')
}

function checkWindow(frame, backend) {
  // The original BitBlt helper doesn't emit a backend field.
  if (!frame || frame.captureStatus !== 'ok' || frame.sourceMode !== 'window' ||
      (frame.backend ?? 'bitblt') !== backend || !(frame.hwnd > 0 && frame.pid > 0) ||
      typeof frame.title !== 'string' || typeof frame.proc !== 'string' || !frame.proc) {
    if (frame?.captureReason) throw captureError(frame.captureReason)
    throw fail(409, '无法确认所选窗口与采集后端。')
  }
}

function sameWindow(left, right) {
  return left.hwnd === right.hwnd && left.pid === right.pid && left.title === right.title && left.proc === right.proc
}

// One disposable native agent owns the bitmap and the unique temp directory.
// Nothing here has access to the watch agent, event queue or frames directory.
export async function captureWindowPreview(options, { signal, context, cropContext,
  createAgent = backend => backend === 'wgc' ? createWgcAgent() : new CaptureAgent() }) {
  signal.throwIfAborted()
  const { backend } = options
  const agent = createAgent(backend)
  let stopped, dir, offFrame
  const stop = () => { stopped ??= agent.dispose({ force: true }).catch(() => {}) }
  signal.addEventListener('abort', stop, { once: true })
  let abortFrame
  try {
    dir = await mkdtemp(join(tmpdir(), 'dsh-window-preview-'))
    signal.throwIfAborted()
    const path = join(dir, 'preview.png')
    const after = Date.now()
    // WGC ready only describes the capture item. Its first actual frame can
    // arrive in the same stdout chunk as ready; subscribe before starting.
    let firstFrame
    if (backend === 'wgc') {
      firstFrame = new Promise((resolve, reject) => {
        offFrame = agent.onFrame(resolve)
        abortFrame = () => reject(signal.reason)
        signal.addEventListener('abort', abortFrame, { once: true })
      })
      firstFrame.catch(() => {})
    }
    const started = await agent.start({ mode: 'window', title: options.windowTitle, proc: options.processName,
      once: true, preview: true, lock: true, fps: 8, mask: context.mask, ...context.bound })
    signal.throwIfAborted()
    checkWindow(started, backend)
    const frame = firstFrame ? await firstFrame : started
    signal.throwIfAborted()
    checkWindow(frame, backend)
    const id = frame.sampleId ?? frame.seq
    const width = frame.w, height = frame.h
    if (!sameWindow(started, frame) || (context.bound &&
        (context.bound.hwnd !== frame.hwnd || context.bound.pid !== frame.pid)) ||
        ![width, height, id].every(n => Number.isSafeInteger(n) && n > 0) ||
        !(frame.sampledAt >= after && frame.sampledAt <= Date.now())) throw fail(409, '窗口或画面已变化，请重新预览。')
    const maxWidth = Math.max(1, Math.floor(width * Math.min(1, MAX_EDGE / Math.max(width, height))))
    const saved = await agent.save(path, maxWidth, false, { sampleId: id })
    signal.throwIfAborted()
    checkWindow(saved, backend)
    if (!saved.ok || !sameWindow(frame, saved) || saved.sampledAt !== frame.sampledAt || saved.sampleId !== id) {
      throw fail(409, '保存预览时窗口或画面已变化。')
    }
    if ((await stat(path)).size > MAX_PNG) throw fail(502, '预览图片过大。')
    const png = await readFile(path)
    signal.throwIfAborted()
    const thumbnail = pngSize(png)
    if (!thumbnail || thumbnail.width !== saved.w || thumbnail.height !== saved.h || thumbnail.width !== maxWidth ||
        Math.abs(thumbnail.height - height * maxWidth / width) > 1 || png.length > MAX_PNG) throw fail(502, '预览图片尺寸无效。')
    const { autoRect, anchor } = cropContext(options, frame)
    const manual = resolveCaptureRect({ rectString: options.captureRect, size: { width, height }, anchor })
    const crop = autoRect || manual.rect
    return { image: 'data:image/png;base64,' + png.toString('base64'), width, height, title: frame.title,
      processName: frame.proc, backend, sampledAt: frame.sampledAt, crop,
      ...(crop ? { cropSource: autoRect ? 'auto' : 'manual' } : {}) }
  } finally {
    signal.removeEventListener('abort', stop)
    if (abortFrame) signal.removeEventListener('abort', abortFrame)
    offFrame?.()
    stop()
    await stopped
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 })
  }
}

export function createWindowPreviewRoute({ generation, admit, capture, timeoutMs = 15000 }) {
  let active = null
  const cancel = () => active?.abort(switched())
  async function handler(req, res) {
    function send(status, value) {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', ...(status === 405 ? { allow: 'POST' } : {}),
        ...(status >= 400 && !req.readableEnded ? { connection: 'close' } : {}) })
      res.end(JSON.stringify(value))
    }
    let timer, controller, disconnect, capturing, onAbort
    try {
      verifyRequest(req, admit)
      const token = generation()
      if (token === null) throw switched()
      if (active) throw fail(429, '正在读取预览，请稍后重试。')
      active = controller = new AbortController()
      const signal = controller.signal
      timer = setTimeout(() => controller.abort(fail(504, '窗口预览超时。')), timeoutMs)
      disconnect = () => { if (!res.writableEnded) controller.abort(fail(400, '预览请求已中断。')) }
      res.once('close', disconnect)
      const options = await readOptions(req, signal)
      if (generation() !== token) throw switched()
      signal.throwIfAborted()
      const aborted = new Promise((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      capturing = capture(options, signal)
      const payload = await Promise.race([capturing, aborted])
      signal.throwIfAborted()
      if (generation() !== token) throw switched()
      send(200, payload)
    } catch (error) {
      const reason = captureError(controller?.signal.reason || error)
      send(reason.status, { error: reason.message })
    } finally {
      clearTimeout(timer)
      if (disconnect) res.off('close', disconnect)
      if (onAbort) controller.signal.removeEventListener('abort', onAbort)
      // Send timeout/disconnect immediately, but keep the slot until native
      // teardown and temp cleanup finish. Slow cleanup cannot fan out helpers.
      if (capturing) await capturing.catch(() => {})
      if (active === controller) active = null
    }
  }
  return { handler, cancel }
}
