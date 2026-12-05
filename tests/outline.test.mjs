/**
 * The zero-image text map: windows, bars, labels and the 推荐 mark.
 *
 * The one property that matters is that a cut shows up as a cut and a stretch of
 * subtitles does not outrank it — otherwise the map sends the model to the
 * chattiest window instead of the busiest one.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { BAR_CELLS, LEVELS, buildOutline, windowLabel, windowScore } from '../lib/outline.js'

const T = Date.UTC(2026, 11, 5, 1, 0, 0)
const at = (sec) => T + Math.round(sec * 1000)
const event = (kind, sec, extra = {}) => ({ kind, at: at(sec), ...extra })

test('a quiet timeline still answers, but says it is empty', () => {
  const outline = buildOutline([], { windows: 6, to: at(30) })
  assert.equal(outline.empty, true)
  assert.deepEqual(outline.lines, [])
})

test('windows split the span evenly and line up with their events', () => {
  const outline = buildOutline([
    event('motion', 2, { change: 'cut', text: '70.0%' }),
    event('motion', 5, { change: 'cut', text: '65.0%' }),
    event('speech', 12, { text: '我有件事想请你帮忙' }),
    event('speech', 13.5, { text: '关于那份委托' }),
    event('ocr', 25, { text: '等一下' }),
  ], { windows: 4, to: at(40), lastSec: 40 })

  assert.equal(outline.lines.length, 4)
  assert.deepEqual(outline.windows.map((window) => window.cuts), [2, 0, 0, 0])
  assert.equal(outline.windows[1].speech, 2)
  assert.equal(outline.windows[2].ocrChars, 3)
  assert.deepEqual(outline.windows[3].texts, [])
})

test('every line has the fixed shape: clock range, 8-cell bar, counts, label', () => {
  const outline = buildOutline([
    event('motion', 1, { change: 'cut', text: '70.0%' }),
    event('speech', 3, { text: '嗯' }),
  ], { windows: 2, to: at(20), lastSec: 20 })

  for (const line of outline.lines) {
    const match = /^(\d{2}:\d{2}:\d{2})~(\d{2}:\d{2}:\d{2}) ([▁▂▃▄▅▆▇█]+) cuts=(\d+) 字=(\d+) 话=(\d+) (\S+)/.exec(line)
    assert.ok(match, line)
    assert.equal(match[3].length, BAR_CELLS)
    assert.ok(LEVELS.includes(match[3][0]))
  }
})

test('a window with a cut is recommended before a window of pure chatter', () => {
  const outline = buildOutline([
    // One cut.
    event('motion', 2, { change: 'cut', text: '80.0%' }),
    // A lot of subtitle text, but no picture change.
    ...Array.from({ length: 12 }, (_, index) => event('ocr', 12 + index * 0.5, { text: '这是一句很长的台词' })),
  ], { windows: 4, to: at(40), lastSec: 40, maxRecommended: 1 })

  const recommended = outline.windows.filter((window) => window.recommended)
  assert.equal(recommended.length, 1)
  assert.equal(recommended[0].cuts, 1)
  assert.match(outline.lines[recommended[0].index], /← 推荐（约 \d+s 前）/)
})

test('the 推荐 line carries an age, because lastSec is measured from now', () => {
  const to = at(40)
  const outline = buildOutline([event('motion', 10, { change: 'cut' })], { windows: 4, to, lastSec: 40 })
  const hit = outline.windows.find((window) => window.recommended)
  assert.ok(hit, 'expected a recommended window')
  const line = outline.lines[hit.index]
  const expected = Math.max(0, Math.round((to - hit.to) / 1000))
  assert.match(line, new RegExp(`约 ${expected}s 前`))
})

test('lastSec trims the map instead of stretching it over an idle hour', () => {
  const outline = buildOutline([
    event('motion', 1, { change: 'cut' }),
    event('motion', 58, { change: 'cut' }),
  ], { windows: 4, to: at(60), lastSec: 20 })

  assert.equal(outline.windows.reduce((sum, window) => sum + window.cuts, 0), 1)
  assert.equal(outline.span.from, at(40))
})

test('overlay and flash never count as a cut, and never as motion either', () => {
  const outline = buildOutline([
    event('motion', 2, { change: 'overlay' }),
    event('motion', 2.5, { change: 'flash' }),
    event('motion', 3, { change: 'partial' }),
  ], { windows: 2, to: at(10), lastSec: 10 })

  const total = outline.windows.reduce((sum, window) => sum + window.cuts + window.motion, 0)
  assert.equal(total, 1)
})

test('a cut outweighs a wall of subtitles in the score', () => {
  assert.ok(windowScore({ cuts: 1 }) > windowScore({ ocrChars: 200 }))
  assert.ok(windowScore({ cuts: 1, speech: 4 }) > windowScore({ cuts: 1 }))
})

test('labels describe what the window holds', () => {
  assert.equal(windowLabel({ cuts: 4 }), '快剪/连续转场')
  assert.equal(windowLabel({ cuts: 1, speech: 2 }), '换场+对话')
  assert.equal(windowLabel({ cuts: 1 }), '换景')
  assert.equal(windowLabel({ ocrChars: 60 }), '文字密集')
  assert.equal(windowLabel({ speech: 5 }), '对话')
  assert.equal(windowLabel({}), '安静')
})

test('window count is clamped, so a tiny session cannot produce a hairline bucket', () => {
  const outline = buildOutline([event('motion', 1, { change: 'cut' })], { windows: 1000, to: at(2) })
  assert.equal(outline.lines.length, 24)
})
