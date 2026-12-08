import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  SALIENT_DEFAULTS,
  createSalientGate,
  decodeCells,
  destructionVerdict,
  goreSignature,
  salientPrompt,
} from '../lib/gore-watch.js'

/** Build a uniform grid: every cell the same colour. */
function grid(gw, gh, [r, g, b], cells = null) {
  const out = cells || new Uint8Array(gw * gh * 3)
  for (let i = 0; i < gw * gh; i += 1) {
    out[i * 3] = r
    out[i * 3 + 1] = g
    out[i * 3 + 2] = b
  }
  return out
}

/** Paint one block (3x2 by default) a different colour. */
function paintBlock(gridCells, gw, c, r, [red, green, blue], blockCols = 3, blockRows = 2) {
  for (let y = r * blockRows; y < r * blockRows + blockRows; y += 1) {
    for (let x = c * blockCols; x < c * blockCols + blockCols; x += 1) {
      const index = (y * gw + x) * 3
      gridCells[index] = red
      gridCells[index + 1] = green
      gridCells[index + 2] = blue
    }
  }
  return gridCells
}

test('decodeCells rejects sizes that do not match the grid', () => {
  const gw = 4
  const gh = 2
  const bytes = Buffer.from(new Uint8Array(gw * gh * 3).fill(9))
  assert.equal(decodeCells(bytes.toString('base64'), gw, gh).length, gw * gh * 3)
  assert.equal(decodeCells(bytes.toString('base64'), gw, gh + 1), null)
  assert.equal(decodeCells('', gw, gh), null)
  assert.equal(decodeCells(null, gw, gh), null)
})

test('a quiet screen has no signature', () => {
  const gw = 12
  const gh = 8
  const before = grid(gw, gh, [20, 20, 24])
  const after = grid(gw, gh, [20, 20, 24])
  assert.equal(goreSignature(before, after, gw, gh).kind, '')
})

test('one block turning dark red is a gore signature even though it is tiny', () => {
  const gw = 12
  const gh = 8
  const before = grid(gw, gh, [30, 30, 30])
  const after = paintBlock(grid(gw, gh, [30, 30, 30]), gw, 2, 3, [190, 20, 24])
  const found = goreSignature(before, after, gw, gh)
  assert.equal(found.kind, 'gore')
  assert.deepEqual(found.block, { c: 2, r: 3 })
  assert.ok(found.share >= 0.5)
})

test('an orange lantern glow is neither gore nor a flash', () => {
  const gw = 12
  const gh = 8
  const before = grid(gw, gh, [40, 40, 40])
  const after = paintBlock(grid(gw, gh, [40, 40, 40]), gw, 2, 3, [230, 190, 120])
  assert.equal(goreSignature(before, after, gw, gh).kind, '')
})

test('a white flash is reported as flash, not as gore', () => {
  const gw = 12
  const gh = 8
  const before = grid(gw, gh, [12, 12, 16])
  const after = paintBlock(grid(gw, gh, [12, 12, 16]), gw, 2, 3, [250, 250, 250])
  assert.equal(goreSignature(before, after, gw, gh).kind, 'flash')
})

test('goreSignature survives junk input instead of throwing', () => {
  assert.equal(goreSignature(null, null, 12, 8).kind, '')
  assert.equal(goreSignature(new Uint8Array(3), new Uint8Array(9), 12, 8).kind, '')
})

test('JSON verdict wins over keywords', () => {
  const verdict = destructionVerdict('{"destroyed": true, "kind": "gore", "what": "少女的头飞了出去"}')
  assert.equal(verdict.destroyed, true)
  assert.equal(verdict.kind, 'gore')
  assert.equal(verdict.strong, true)
  assert.equal(verdict.parsed, true)
})

test('JSON saying false stays false even with scary words in the description', () => {
  const verdict = destructionVerdict('{"destroyed": false, "kind": "normal", "what": "断头台道具摆在墙角"}')
  assert.equal(verdict.destroyed, false)
})

test('prose answer falls back to keywords', () => {
  assert.equal(destructionVerdict('画面里一个少女的头部被砍下，血喷出来。').destroyed, true)
  assert.equal(destructionVerdict('房间里是红色灯光，地板上有一点血迹。').destroyed, false)
  assert.equal(destructionVerdict('一个女孩站在走廊上。').destroyed, false)
  assert.equal(destructionVerdict('').destroyed, false)
})

test('gate: budget is shared across analyses and refuses at the cap', () => {
  const gate = createSalientGate()
  const now = 1_000_000
  for (let index = 0; index < 3; index += 1) {
    assert.equal(gate.analysisAllowed({ now, maxPer10Min: 3 }).allowed, true)
    gate.noteAnalysis(now)
  }
  assert.deepEqual(gate.analysisAllowed({ now, maxPer10Min: 3 }).reason, undefined)
  assert.equal(gate.analysisAllowed({ now, maxPer10Min: 3 }).allowed, false)
  // Ten minutes later the window has moved on.
  assert.equal(gate.analysisAllowed({ now: now + 600001, maxPer10Min: 3 }).allowed, true)
})

test('gate: a single uncorroborated verdict only takes one vote', () => {
  const gate = createSalientGate()
  const first = gate.verdict({ now: 1000, destroyed: true, corroboration: false, strong: false })
  assert.equal(first.wake, false)
  assert.equal(first.reason, 'one-vote')
  const second = gate.verdict({ now: 4000, destroyed: true, corroboration: false, strong: false })
  assert.equal(second.wake, true)
  assert.equal(second.reason, 'two-vote')
})

test('gate: a second vote outside the window is still only one vote', () => {
  const gate = createSalientGate()
  gate.verdict({ now: 1000, destroyed: true, voteWindowMs: 5000 })
  const late = gate.verdict({ now: 20000, destroyed: true, voteWindowMs: 5000 })
  assert.equal(late.wake, false)
})

test('gate: visual corroboration is enough on the first vote', () => {
  const gate = createSalientGate()
  const decision = gate.verdict({ now: 1000, destroyed: true, corroboration: true })
  assert.equal(decision.wake, true)
  assert.equal(decision.reason, 'corroborated')
})

test('gate: minimum gap blocks a second wake, and the hold window opens after one', () => {
  const gate = createSalientGate()
  assert.equal(gate.verdict({ now: 1000, destroyed: true, corroboration: true, gapMs: 8000 }).wake, true)
  gate.noteWake(1000, 6000)
  assert.equal(gate.holdActive(3000), true)
  assert.equal(gate.holdActive(8000), false)
  const tooSoon = gate.verdict({ now: 3000, destroyed: true, corroboration: true, gapMs: 8000 })
  assert.equal(tooSoon.wake, false)
  assert.equal(tooSoon.reason, 'gap')
})

test('gate: destroyed=false clears the pending vote', () => {
  const gate = createSalientGate()
  gate.verdict({ now: 1000, destroyed: true })
  gate.verdict({ now: 2000, destroyed: false })
  const after = gate.verdict({ now: 3000, destroyed: true })
  assert.equal(after.wake, false)
})

test('gate: snapshot reports budget use and suppressions', () => {
  const gate = createSalientGate()
  gate.noteAnalysis(1000)
  gate.noteSuppressed()
  const snapshot = gate.snapshot(1500)
  assert.equal(snapshot.used, 1)
  assert.equal(snapshot.suppressed, 1)
  assert.equal(snapshot.holdActive, false)
})

test('salient prompt asks for JSON and forbids guessing', () => {
  const prompt = salientPrompt()
  assert.match(prompt, /destroyed/)
  assert.match(prompt, /JSON/)
  assert.equal(SALIENT_DEFAULTS.maxPer10Min, 12)
  assert.equal(SALIENT_DEFAULTS.holdMs, 6000)
})
