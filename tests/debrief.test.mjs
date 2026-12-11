import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildDialogue, buildTimeline, clockOf, filterWindow, framesToCopy, parseJsonl, renderPrompt, renderStats, summarize,
} from '../lib/debrief.js'

const t0 = Date.parse('2026-12-07T21:00:00+08:00')
const at = (sec) => t0 + sec * 1000

test('a half-written last line does not lose the rest', () => {
  const text = '{"t":1,"kind":"wake"}\n\n{"t":2,"kind":"reply"}\n{"t":3,"kind":'
  assert.deepEqual(parseJsonl(text), [{ t: 1, kind: 'wake' }, { t: 2, kind: 'reply' }])
})

test('the window is half-open', () => {
  const rows = [{ t: at(0) }, { t: at(10) }, { t: at(20) }]
  assert.equal(filterWindow(rows, { from: at(10), to: at(20) }).length, 1)
  assert.equal(filterWindow(rows, { from: at(10) }).length, 2)
  assert.equal(filterWindow(rows, { to: at(10) }).length, 1)
})

test('clock uses the review timezone, not the machine zone', () => {
  assert.equal(clockOf(at(0)), '21:00:00')
})

test('silence is counted against wakes, not against replies', () => {
  const decisions = [
    { t: at(0), kind: 'wake', beatId: 'b-1' },
    { t: at(1), kind: 'wake', beatId: 'b-2' },
    { t: at(2), kind: 'notice-outcome', beatId: 'b-2', status: 'model-silent' },
    { t: at(3), kind: 'reply', beatId: 'b-1', marker: 'fish', chars: 20, delayMs: 3000 },
  ]
  const stats = summarize({ decisions, window: { from: at(0), to: at(60) } })
  assert.equal(stats.wakes, 2)
  assert.equal(stats.silences, 1)
  assert.equal(stats.silenceOfWakes, 0.5)
  assert.equal(stats.avgChars, 20)
  assert.equal(stats.avgDelayMs, 3000)
})

test('a reply is paired with the beat that asked for it', () => {
  const decisions = [
    { t: at(0), kind: 'wake', beatId: 'b-9', reason: '换镜 48%' },
    { t: at(3), kind: 'reply', beatId: 'b-9', text: '门开了', marker: 'fish', chars: 4, delayMs: 3000 },
    { t: at(9), kind: 'reply', beatId: '', text: '无主的回复', marker: 'fish' },
  ]
  const rows = buildDialogue(decisions)
  assert.equal(rows.length, 2)
  assert.deepEqual([rows[0].trigger, rows[0].reason], ['wake', '换镜 48%'])
  assert.equal(rows[1].trigger, 'unmatched')
})

test('the dialogue keeps the model that answered each beat', () => {
  const rows = buildDialogue([
    { t: at(0), kind: 'wake', beatId: 'b-1', model: 'p/one' },
    { t: at(2), kind: 'reply', beatId: 'b-1', text: '嗯', marker: 'fish', model: 'p/one', delayMs: 2000 },
  ])
  assert.equal(rows[0].model, 'p/one')
})

test('latency is grouped by the model that answered', () => {
  const decisions = [
    { t: at(0), kind: 'wake', beatId: 'b-1', model: 'a/one' },
    { t: at(3), kind: 'reply', beatId: 'b-1', model: 'a/one', marker: 'fish', chars: 10, delayMs: 3000, status: 'accepted' },
    { t: at(4), kind: 'reply', beatId: 'b-2', model: 'b/two', marker: 'fish', chars: 10, delayMs: 9000, status: 'accepted' },
    { t: at(5), kind: 'notice-outcome', beatId: 'b-3', model: 'b/two', status: 'model-silent', delayMs: 5000 },
  ]
  const stats = summarize({ decisions })
  // Two denominators: words only, and every model answer including 「无」.
  assert.equal(stats.replySamples, 2)
  assert.equal(stats.avgDelayMs, 6000)
  assert.equal(stats.medianDelayMs, 6000)
  assert.equal(stats.turnSamples, 3)
  assert.equal(stats.avgTurnMs, 5667)
  assert.deepEqual(stats.models, [['b/two', 2], ['a/one', 1]])
  assert.deepEqual(stats.modelLatency.map((row) => [row.model, row.turns, row.avgMs, row.medianMs]), [
    ['b/two', 2, 7000, 7000],
    ['a/one', 1, 3000, 3000],
  ])
  assert.equal(stats.modelUnknown, 0)
})

test('logs older than the model field stay visible instead of being dropped', () => {
  const stats = summarize({ decisions: [{ t: at(1), kind: 'reply', chars: 5, delayMs: 1000, status: 'accepted' }] })
  assert.equal(stats.replySamples, 1)
  assert.equal(stats.turnSamples, 1)
  assert.deepEqual(stats.models, [])
  assert.equal(stats.modelUnknown, 1)
  const table = renderStats(stats)
  assert.match(table, /模型分布 \| 无（本条日志早于模型字段）/)
  assert.match(table, /平均回复时延 \| 1000 ms/)
})

test('the stats table carries sample sizes and per-model latency', () => {
  const stats = summarize({
    decisions: [
      { t: at(0), kind: 'reply', model: 'b/two', marker: 'fish', chars: 10, delayMs: 9000, status: 'accepted' },
      { t: at(1), kind: 'reply', model: 'b/two', marker: 'fish', chars: 10, delayMs: 5000, status: 'accepted' },
      { t: at(2), kind: 'wake' },
      { t: at(3), kind: 'notice-outcome', status: 'model-silent', delayMs: 4000 },
    ],
    window: { from: at(0), to: at(60) },
  })
  const table = renderStats(stats)
  assert.match(table, /平均回复时延 \| 7000 ms（中位 7000 \/ P90 8600，n=2 条有正文回复）/)
  assert.match(table, /平均回合时延 \| 6000 ms（中位 5000，n=3 回合：含静默与过期）/)
  assert.match(table, /每模型时延 \| b\/two 7000 ms（中位 7000，n=2）/)
  assert.match(table, /模型分布 \| b\/two 2（另有 1 回合未记录）/)
})

test('the timeline merges three logs in order and drops records without a time', () => {
  const rows = buildTimeline({
    decisions: [{ t: at(5), kind: 'wake' }, { kind: 'reply' }],
    evidence: [{ t: at(1), source: 'ocr', kind: 'line', text: '你好' }],
    speech: [{ t: at(3), text: '语音' }],
  })
  assert.deepEqual(rows.map((row) => row.type), ['evidence/ocr-line', 'speech', 'decision/wake'])
})

test('frame list is de-duplicated, ordered, and capped', () => {
  const rows = [{ frame: 'a.png' }, { frame: 'b.png' }, { frame: 'a.png' }, { frame: '' }]
  assert.deepEqual(framesToCopy(rows), ['a.png', 'b.png'])
  assert.deepEqual(framesToCopy(rows, { max: 1 }), ['b.png'])
})

test('the task sheet only substitutes its three placeholders', () => {
  const out = renderPrompt('# {{SESSION}}\n{{FILES}}\n{{STATS}}\n', { session: 'S', files: 'F', stats: 'T' })
  assert.equal(out, '# S\nF\nT\n')
  assert.doesNotMatch(out, /\{\{/)
})
