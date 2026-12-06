import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { CaptureAgent } from '../lib/agent-client.js'
import { oneShotCaptureScript } from '../lib/capture.js'

test('one-shot incorporates the real native validator and brackets screen copy', async () => {
  const native = await readFile(new URL('../lib/capture-agent.ps1', import.meta.url), 'utf8')
  const block = native.match(/# BEGIN SHARED CAPTURE NATIVE\r?\n([\s\S]*?)\r?\n# END SHARED CAPTURE NATIVE/)[1]
  assert.ok(oneShotCaptureScript.includes(block))
  for (const script of [native, oneShotCaptureScript]) {
    assert.doesNotMatch(script, /(?:SetForegroundWindow|PrintWindow|ShowWindow)\s*\(/)
  }
  const validates = [...oneShotCaptureScript.matchAll(/\[Grabber\]::ValidateWindow\(/g)].map((match) => match.index)
  const copy = oneShotCaptureScript.indexOf('.CopyFromScreen(')
  assert.ok(validates.length >= 3, 'start lookup, start validation and post-copy validation')
  assert.ok(oneShotCaptureScript.indexOf('[Grabber]::FindWindow(') < validates[0])
  assert.ok(validates[0] < copy)
  assert.ok(validates[validates.length - 1] > copy)
  assert.ok(validates[validates.length - 1] < oneShotCaptureScript.indexOf('$final.Save('))
})

test('blocked capture transitions are not frames or fatal errors', () => {
  const agent = new CaptureAgent()
  const frames = [], states = [], errors = []
  agent.onFrame((value) => frames.push(value))
  const off = agent.onCaptureStatus((value) => states.push(value))
  agent.onError((value) => errors.push(value))
  const blocked = { ev: 'captureStatus', captureStatus: 'blocked', captureReason: 'target_covered', hwnd: 11 }
  const recovered = { ev: 'captureStatus', captureStatus: 'ok', hwnd: 11, sampleId: 2 }
  const frame = { ...recovered, ev: 'frame' }
  agent.handleStdout([blocked, recovered, frame].map(JSON.stringify).join('\n') + '\n')
  off()
  agent.handleMessage(JSON.stringify(blocked))
  assert.deepEqual(states, [blocked, recovered])
  assert.deepEqual(frames, [frame])
  assert.deepEqual(errors, [])
})

test('mailbox serializes commands and all sample-consuming commands accept an exact ID', async () => {
  const agent = new CaptureAgent()
  const commands = [], finish = []
  agent.sendOne = (command) => new Promise((resolve) => {
    commands.push(command)
    finish.push(resolve)
  })
  const saved = agent.save('frame.png', 640, false, { sampleId: 12 })
  const band = agent.saveBand('band.png', { sampleId: 12 })
  const ocr = agent.ocr({ sampleId: 12 })
  await Promise.resolve()
  assert.deepEqual(commands.map(({ cmd, sampleId }) => [cmd, sampleId]), [['save', 12]])
  finish[0]({ ev: 'blocked', ok: false })
  assert.equal((await saved).ok, false)
  await setImmediate()
  assert.equal(commands.length, 2)
  finish[1]({ ev: 'saveband', ok: true })
  await band
  await setImmediate()
  assert.equal(commands.length, 3)
  finish[2]({ ev: 'ocr', ok: true })
  await ocr
  assert.deepEqual(commands.map(({ cmd, sampleId }) => [cmd, sampleId]), [['save', 12], ['saveband', 12], ['ocr', 12]])
})
