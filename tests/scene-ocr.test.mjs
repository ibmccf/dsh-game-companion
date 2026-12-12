/**
 * Pure rules for frame-level OCR (ocrFrameMode full / change).
 *
 * The runtime wiring is covered by ocr-frame-wiring.test.mjs; this file pins the
 * decisions that are easy to get subtly wrong: which modes exist, when a frame
 * pass may read a browser window whole, how "text + position" de-duplication
 * treats a line that stays, moves, leaves and comes back, and when a change pass
 * must stop diffing and sweep the whole frame instead.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BUCKET_COLS,
  BUCKET_ROWS,
  DEFAULT_FRAME_SWEEP_SEC,
  MAX_FRAME_SWEEP_SEC,
  OCR_FRAME_MODES,
  OCR_FRAME_MODE_LABELS,
  createSceneDedupe,
  isBrowserProcess,
  isOcrFrameMode,
  normalizeOcrFrameMode,
  parseSceneResponse,
  planScenePass,
  positionBucket,
  sceneCropKey,
  sceneFrameGate,
  sceneFrameSummary,
  scenePassDecision,
} from '../lib/scene-ocr.js'

test('the three read ranges, and legacy rows mean the band', () => {
  assert.deepEqual(OCR_FRAME_MODES, ['band', 'full', 'change'])
  assert.deepEqual(Object.keys(OCR_FRAME_MODE_LABELS).sort(), ['band', 'change', 'full'])
  assert.equal(normalizeOcrFrameMode(undefined), 'band', 'a missing field is the old behaviour')
  assert.equal(normalizeOcrFrameMode(''), 'band')
  assert.equal(normalizeOcrFrameMode(' FULL '), 'full')
  assert.equal(normalizeOcrFrameMode('Change'), 'change')
  assert.equal(normalizeOcrFrameMode('frame'), 'band', 'a typo must not switch OCR off')
  assert.equal(normalizeOcrFrameMode(null), 'band')
  assert.equal(isOcrFrameMode('full'), true)
  assert.equal(isOcrFrameMode(' off '), false)
  assert.equal(isOcrFrameMode(3), false)
  assert.equal(DEFAULT_FRAME_SWEEP_SEC, 20)
  assert.equal(MAX_FRAME_SWEEP_SEC, 300)
})

test('browsers are recognised in both spellings; games are not', () => {
  for (const name of ['msedge', 'chrome', 'CHROME.EXE', 'firefox.exe', 'brave', 'chromium.exe', 'safari']) {
    assert.equal(isBrowserProcess(name), true, name)
  }
  for (const name of ['Game.exe', 'Rusty.exe', 'notepad', '', undefined, 'msedge-child.exe']) {
    assert.equal(isBrowserProcess(name), false, String(name))
  }
})

test('a frame pass reads a native game window whole, but waits for a crop on a browser', () => {
  // A native game window is itself the game.
  assert.deepEqual(
    sceneFrameGate({ sourceMode: 'window', processName: 'Game.exe', cropActive: false }),
    { ok: true, reason: 'game-window' },
  )
  // A browser without a verified player crop is exactly the case the band was
  // built for: full-frame OCR would read the address bar.
  assert.deepEqual(
    sceneFrameGate({ sourceMode: 'window', processName: 'msedge.exe', cropActive: false }),
    { ok: false, reason: 'browser-crop-required' },
  )
  // A window watch whose process is not known yet must not guess either way.
  assert.deepEqual(
    sceneFrameGate({ sourceMode: 'window', processName: '', cropActive: false }),
    { ok: false, reason: 'window-crop-required' },
  )
  // Screen mode is opt-in and explicitly the whole desktop: a fullscreen game
  // must not be blocked from the new modes just because no crop exists.
  assert.deepEqual(
    sceneFrameGate({ sourceMode: 'screen', processName: '', cropActive: false }),
    { ok: true, reason: 'screen' },
  )
  // The confirmed player box, or the player's own captureRect, unblocks both.
  assert.deepEqual(
    sceneFrameGate({ sourceMode: 'window', processName: 'chrome.exe', cropActive: true }),
    { ok: true, reason: 'crop' },
  )
  assert.equal(sceneFrameGate({}).ok, false)
})

test('the crop key survives a pixel offset but not a different frame', () => {
  assert.equal(sceneCropKey([0, 0, 1280, 720]), '0,0,1280,720')
  assert.equal(sceneCropKey([0.4, 0.5, 0.6, 0.5]), '0,1,1,1', 'fractions round to capture-ish pixels')
  assert.equal(sceneCropKey(null), 'full')
  assert.equal(sceneCropKey([1, 2, 3]), 'full')
  assert.equal(sceneCropKey(['a', 1, 2, 3]), 'full')
})

test('position buckets split the frame but keep a line that jitters one cell', () => {
  const cell = positionBucket([0.1, 0.1, 0.2, 0.2])
  assert.match(cell, /^\d+\.\d+$/)
  assert.equal(cell, positionBucket([0.1, 0.1, 0.2, 0.2]))
  // Same row, far apart horizontally: different cells (two identical buttons).
  assert.notEqual(positionBucket([0.05, 0.5, 0.15, 0.55]), positionBucket([0.75, 0.5, 0.85, 0.55]))
  assert.equal(positionBucket(null), '')
  assert.equal(positionBucket([0, 0, 1]), '')
  const cols = positionBucket([0.5, 0.5, 0.5, 0.5], { cols: 2, rows: 2 })
  assert.equal(cols, '1.1')
  // A box exactly on the far edge must not produce an out-of-range bucket.
  assert.equal(positionBucket([1, 1, 1, 1], { cols: BUCKET_COLS, rows: BUCKET_ROWS }), (BUCKET_COLS - 1) + '.' + (BUCKET_ROWS - 1))
})

test('presence de-duplication: report once while shown, again after it leaves', () => {
  const dedupe = createSceneDedupe()
  const objective = { text: '找到钥匙', box: [0.2, 0.1, 0.4, 0.15] }
  const subtitle = { text: '门锁上了', box: [0.3, 0.8, 0.6, 0.85] }
  assert.deepEqual(dedupe.filter([objective, subtitle], 1000).map((line) => line.text), ['找到钥匙', '门锁上了'])
  // Same lines still on screen: nothing new to report.
  assert.deepEqual(dedupe.filter([objective, subtitle], 4000), [])
  assert.deepEqual(dedupe.filter([objective, subtitle], 8000), [], 'presence, not a 4 s timer')
  // The objective is gone for one pass, then comes back: it is a new event.
  assert.deepEqual(dedupe.filter([subtitle], 10_000), [])
  assert.deepEqual(dedupe.filter([objective, subtitle], 13_000).map((line) => line.text), ['找到钥匙'])
  // Same text, other place on screen: a different line.
  const moved = { text: '找到钥匙', box: [0.8, 0.1, 0.95, 0.15] }
  assert.deepEqual(dedupe.filter([objective, moved], 16_000).map((line) => line.text), ['找到钥匙'])
})

test('presence de-duplication ignores punctuation variants and same-pass copies', () => {
  const dedupe = createSceneDedupe()
  const first = { text: '门锁上了', box: [0.3, 0.8, 0.6, 0.85] }
  assert.equal(dedupe.filter([first], 1000).length, 1)
  // The same line twice in one pass (two overlapping OCR regions) is one line.
  assert.equal(dedupe.filter([first, { text: '门锁上了！', box: first.box }], 3000).length, 0,
    'punctuation variant is the same line while it is still on screen')
  assert.equal(dedupe.filter([{ text: '门锁上了。', box: first.box }], 5000).length, 0)
  // It leaves, a near-identical reading comes back: emitted again.
  dedupe.filter([], 6000)
  assert.equal(dedupe.filter([{ text: '门锁上了。', box: first.box }], 7000).length, 1)
  assert.equal(dedupe.snapshot().pass, 5)
  dedupe.reset()
  assert.deepEqual(dedupe.snapshot(), { tracked: 0, pass: 0 })
  assert.equal(dedupe.filter([first], 8000).length, 1, 'reset forgets what is on screen')
})

test('the tracker stays bounded in a long session', () => {
  const dedupe = createSceneDedupe({ maxEntries: 4 })
  for (let index = 0; index < 20; index += 1) {
    dedupe.filter([{ text: 'line ' + index, box: [0.1, 0.1, 0.2, 0.2] }], 1000 + index * 500)
  }
  assert.ok(dedupe.snapshot().tracked <= 4, String(dedupe.snapshot().tracked))
})

test('sweep planning: full first, full after a cut or a moved crop, diff otherwise', () => {
  assert.deepEqual(planScenePass({ mode: 'full' }), { full: true, reason: 'mode-full' })
  assert.deepEqual(planScenePass({ mode: 'change', hasReference: false }), { full: true, reason: 'first' })
  assert.deepEqual(
    planScenePass({ mode: 'change', hasReference: true, cropKey: '0,0,100,100', referenceCropKey: '5,5,100,100' }),
    { full: true, reason: 'crop-change' },
  )
  assert.deepEqual(
    planScenePass({ mode: 'change', hasReference: true, cropKey: 'x', referenceCropKey: 'x', cutSinceReference: true }),
    { full: true, reason: 'cut' },
  )
  // A timer request wins over a usable diff.
  assert.deepEqual(
    planScenePass({ mode: 'change', hasReference: true, sweepDue: true }),
    { full: true, reason: 'sweep' },
  )
  // The interval is measured from the last full read, not from process start.
  const baseline = { mode: 'change', hasReference: true, cropKey: 'x', referenceCropKey: 'x', lastSweepAt: 10_000, sweepSec: 20 }
  assert.deepEqual(planScenePass({ ...baseline, now: 25_000 }), { full: false, reason: 'change' })
  assert.deepEqual(planScenePass({ ...baseline, now: 31_000 }), { full: true, reason: 'sweep' })
  // 0 disables the timed sweep: only the diff runs.
  assert.deepEqual(planScenePass({ ...baseline, sweepSec: 0, now: 999_000 }), { full: false, reason: 'change' })
  // An unknown mode never becomes a change pass.
  assert.equal(planScenePass({ mode: 'band' }).full, true, 'band is not a frame plan; treat it as a first full pass')
})

test('/ocr-scene answers are validated, not trusted', () => {
  const parsed = parseSceneResponse({
    lines: [
      { text: '  找到钥匙 ', score: 0.93, box: [0.2, 0.1, 0.4, 0.15], y: 0.12 },
      { text: '低分噪声', score: 0.2, box: [0, 0, 0.1, 0.1] },
      { text: '', score: 0.9 },
      { text: '坏框', score: 0.8, box: [0.9, 0.9, 0.1, 0.1] },
      'not an object',
    ],
    regions: [[0.1, 0.1, 0.2, 0.2], [0, 0, 0, 1], ['x', 1, 2, 3]],
    full: false,
    ms: 812,
    w: 1280,
    h: 720,
  })
  assert.deepEqual(parsed.lines.map((line) => line.text), ['找到钥匙', '坏框'], 'score floor, empty text and junk dropped')
  assert.deepEqual(parsed.lines[0].box, [0.2, 0.1, 0.4, 0.15])
  assert.deepEqual(parsed.lines[1].box, [0.1, 0.1, 0.9, 0.9], 'reversed box is normalized')
  assert.deepEqual(parsed.regions, [[0.1, 0.1, 0.2, 0.2]])
  assert.equal(parsed.full, false)
  assert.equal(parsed.ms, 812)
  assert.equal(parseSceneResponse(null).lines.length, 0)
  assert.equal(parseSceneResponse({ lines: 'nope' }).lines.length, 0)
  // A hard cap keeps one bad answer from flooding the recorder.
  const many = { lines: Array.from({ length: 300 }, (_, index) => ({ text: 'line ' + index, score: 0.9 })) }
  assert.equal(parseSceneResponse(many, { maxLines: 50 }).lines.length, 50)
})

test('one decision row per pass carries the verification counters', () => {
  const row = scenePassDecision({
    mode: 'change', full: false, reason: 'change', regions: 3, lines: 9, kept: 4, filtered: 5,
    rejected: { 'host-chrome': 3, 'window-title': 0, 'same-line': 2 },
    at: 1234, ms: 870, w: 1280, h: 720,
  })
  assert.equal(row.kind, 'ocr-frame')
  assert.equal(row.mode, 'change')
  assert.equal(row.full, false)
  assert.equal(row.reason, 'change')
  assert.equal(row.regions, 3)
  assert.equal(row.lines, 9)
  assert.equal(row.kept, 4)
  assert.equal(row.filtered, 5)
  assert.deepEqual(row.rejected, { 'host-chrome': 3, 'same-line': 2 }, 'zero reasons are not written')
  assert.equal(row.at, 1234)
  assert.equal(row.ms, 870)
  // Optional counters stay absent instead of being written as zero.
  const plain = scenePassDecision({ mode: 'full' })
  assert.equal('filtered' in plain, false)
  assert.equal('rejected' in plain, false)
  assert.equal('w' in plain, false)
  assert.equal(plain.mode, 'full', 'mode is normalized')
})

test('the status summary is stable for the settings page', () => {
  const summary = sceneFrameSummary({
    mode: 'change', passes: 7, fullPasses: 2, changePasses: 5, kept: 11,
    lastReason: 'sweep', lastAt: 5000, lastMs: 640, lastRegions: 1, lastLines: 6,
  })
  assert.equal(summary.label, '变化区域')
  assert.equal(summary.passes, 7)
  assert.equal(summary.fullPasses, 2)
  assert.equal(summary.changePasses, 5)
  assert.equal(summary.lastReason, 'sweep')
  assert.equal(summary.dedupe, true)
  assert.equal(sceneFrameSummary({ mode: 'nonsense' }).label, '字幕条带')
  assert.equal(sceneFrameSummary({}).passes, 0)
})
