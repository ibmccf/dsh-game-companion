/**
 * Fake WGC PowerShell host for tests. Speaks the JSONL protocol on stdio and
 * never captures anything: it lets the Node side be tested without Windows
 * Graphics Capture, a projection DLL or a real PowerShell host.
 *
 * Flags mirror the production command line so tests can assert them:
 *   -Hwnd <n> -Title <t> -Proc <p> -Fps <n> -Dll <path>
 *
 * Extra test commands (stdin): {cmd:'frame'} emits one frame and replies,
 * {cmd:'fail'} replies with an error, {cmd:'status'} replies with state.
 */
import { createInterface } from 'node:readline'

function parseArgs(argv) {
  const flags = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (typeof token !== 'string' || !token.startsWith('-') || token.length < 2) continue
    const name = token.slice(1).toLowerCase()
    const next = argv[index + 1]
    if (next === undefined || (typeof next === 'string' && next.startsWith('-'))) {
      flags[name] = ''
      continue
    }
    flags[name] = next
    index += 1
  }
  return flags
}

const flags = parseArgs(process.argv.slice(2))
const hwnd = Number(flags.hwnd) || 4242
const title = flags.title || 'Fake Game'
const proc = flags.proc || 'fake.exe'
const pid = process.pid
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n')

/** The delivered protocol's mean is one whole-frame colour triplet. */
function meanTriplet(seed) {
  return [
    (seed * 37) % 255,
    (seed * 91) % 255,
    (seed * 53) % 255,
  ].map((value) => Number(value.toFixed(2)))
}

/** The delivered protocol also ships the real 24x14 grid. */
function defaultGrid() {
  const cells = []
  for (let index = 0; index < 24 * 14; index += 1) cells.push([10, 20, 30])
  return cells
}

let seq = 0
let lastStatus = 'ok'

emit({
  ev: 'ready',
  protocol: 'wgc-jsonl/1',
  backend: 'wgc',
  hwnd,
  pid,
  thread: 0,
  title,
  proc,
  w: 320,
  h: 180,
  fakeArgs: {
    hwnd: Number(flags.hwnd) || 0,
    title: flags.title || '',
    proc: flags.proc || '',
    fps: Number(flags.fps) || 0,
    dll: flags.dll || '',
  },
})
emit({
  ev: 'captureStatus',
  captureStatus: lastStatus,
  captureReason: '',
  backend: 'wgc',
  sourceMode: 'window',
  hwnd,
  pid,
  title,
  proc,
  sampledAt: Date.now(),
})

const reader = createInterface({ input: process.stdin })
reader.on('line', (line) => {
  let command
  try {
    command = JSON.parse(line)
  } catch {
    return
  }
  if (command === null || typeof command !== 'object') return
  const { id } = command
  switch (command.cmd) {
    case 'stop':
      emit({ id, ev: 'ok', ok: true, stopped: true })
      setTimeout(() => process.exit(0), 5)
      return
    case 'status':
      emit({
        id, ev: 'ok', ok: true, running: true, captureStatus: lastStatus,
        backend: 'wgc', sourceMode: 'window', hwnd, pid, title, proc, sampledAt: Date.now(),
      })
      return
    case 'save':
      emit({ id, ev: 'ok', ok: true, bytes: 1234, w: 320, h: 180, sampleId: command.sampleId ?? 0, path: command.path })
      return
    case 'frame': {
      seq += 1
      const mean = Array.isArray(command.mean) && command.mean.length === 3
        ? command.mean.map(Number)
        : meanTriplet(seq)
      const hash = typeof command.hash === 'string' ? command.hash : 'h' + seq
      const grid = Array.isArray(command.grid) ? command.grid : defaultGrid()
      emit({
        ev: 'frame', seq, t: Date.now(), w: 320, h: 180, mean, hash, grid,
        backend: 'wgc', sourceMode: 'window', hwnd, pid, title, proc, sampledAt: Date.now(),
      })
      emit({ id, ev: 'ok', ok: true, seq })
      return
    }
    case 'fail':
      emit({ id, ev: 'error', msg: 'fake failure', code: 'fake_code' })
      return
    default:
      emit({ id, ev: 'error', msg: 'unknown command: ' + String(command.cmd), code: 'unknown_command' })
  }
})
