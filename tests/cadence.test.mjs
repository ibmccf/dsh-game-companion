/**
 * The adaptive cadence: how long the companion stays quiet after a beat.
 *
 * The cases below pin the whole contract, not just the happy path: the base
 * window is sampled (0 and 1 are its edges), the scene factors multiply before
 * the busy/reading bonuses add, `scare` deliberately stays at ×1, and the hard
 * [45 s, 300 s] clamp survives a configuration that asks for 10 s or for 400 s.
 *
 * Every expected value is exact because `random` is injected: a flaky cadence is
 * worse than a fixed one, so the arithmetic is asserted, not the range alone.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { nextGapMs, nextGapMsFromConfig } from '../lib/banter-trigger.js'

/** A deterministic draw. */
const fixed = (value) => () => value

const REASONS = new Set(['base', 'emotional', 'revelation', 'busy', 'long-line', 'combo'])

test('the base window is sampled, not fixed', () => {
  assert.deepEqual(nextGapMs({ random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.deepEqual(nextGapMs({ random: fixed(1) }), { gapMs: 130_000, reason: 'base' })
  assert.deepEqual(nextGapMs({ random: fixed(0.5) }), { gapMs: 102_500, reason: 'base' })
})

test('no arguments still yields a usable gap inside the default window', () => {
  const { gapMs, reason } = nextGapMs()
  assert.ok(gapMs >= 75_000 && gapMs <= 130_000, String(gapMs))
  assert.equal(reason, 'base')
  // 默认参数走的是同一条路径：显式传 0 与不传 random 必须落在同一区间。
  assert.equal(Number.isInteger(nextGapMs({}).gapMs), true)
})

test('an emotional scene doubles the wait', () => {
  assert.deepEqual(nextGapMs({ sceneKind: 'emotional', random: fixed(0) }), { gapMs: 150_000, reason: 'emotional' })
  assert.deepEqual(nextGapMs({ sceneKind: 'emotional', random: fixed(1) }), { gapMs: 260_000, reason: 'emotional' })
  assert.deepEqual(nextGapMs({ sceneKind: 'emotional', random: fixed(0.5) }), { gapMs: 205_000, reason: 'emotional' })
})

test('a revelation stretches it by 1.4', () => {
  assert.deepEqual(nextGapMs({ sceneKind: 'revelation', random: fixed(0) }), { gapMs: 105_000, reason: 'revelation' })
  assert.deepEqual(nextGapMs({ sceneKind: 'revelation', random: fixed(1) }), { gapMs: 182_000, reason: 'revelation' })
})

test('a scare does not stretch the cadence', () => {
  // 惊吓段在闸门那边已经静音过，这里再拉长会把「回过神来的那句」推得太晚。
  assert.deepEqual(nextGapMs({ sceneKind: 'scare', random: fixed(0.5) }), { gapMs: 102_500, reason: 'base' })
  assert.equal(nextGapMs({ sceneKind: 'scare', random: fixed(0) }).gapMs, nextGapMs({ sceneKind: 'dialogue', random: fixed(0) }).gapMs)
})

test('sceneKind is normalised, and a prototype name is not a scene', () => {
  assert.equal(nextGapMs({ sceneKind: ' Emotional ', random: fixed(0) }).gapMs, 150_000)
  assert.equal(nextGapMs({ sceneKind: 'EMOTIONAL', random: fixed(0) }).reason, 'emotional')
  assert.deepEqual(nextGapMs({ sceneKind: 'toString', random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.deepEqual(nextGapMs({ sceneKind: null, random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
})

test('a player who just pressed a key gets 30 more seconds', () => {
  assert.deepEqual(nextGapMs({ now: 100_000, playerBusyAt: 95_000, random: fixed(0) }), { gapMs: 105_000, reason: 'busy' })
})

test('the busy bonus only applies inside eight seconds', () => {
  // 边界是开区间：正好 8000ms 不算刚操作过，7999ms 才算。
  assert.equal(nextGapMs({ now: 100_000, playerBusyAt: 92_000, random: fixed(0) }).gapMs, 75_000)
  assert.equal(nextGapMs({ now: 100_000, playerBusyAt: 92_001, random: fixed(0) }).gapMs, 105_000)
  assert.equal(nextGapMs({ now: 100_000, playerBusyAt: 70_000, random: fixed(0) }).gapMs, 75_000)
  // 跨进程时钟快几秒：未来的时间戳仍算「刚操作过」，不能当成无记录。
  assert.equal(nextGapMs({ now: 100_000, playerBusyAt: 102_000, random: fixed(0) }).gapMs, 105_000)
})

test('an unknown last-input stamp is not a busy player', () => {
  // playerBusyAt=0 是「没记录」：刚开局的 now 只有 3000，不能被当成刚操作过。
  assert.deepEqual(nextGapMs({ now: 3_000, playerBusyAt: 0, random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.deepEqual(nextGapMs({ now: 3_000, random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.deepEqual(nextGapMs({ playerBusyAt: Number.NaN, random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
})

test('long lines buy reading time', () => {
  assert.deepEqual(nextGapMs({ lastLineChars: 10, random: fixed(0) }), { gapMs: 79_000, reason: 'long-line' })
  assert.deepEqual(nextGapMs({ lastLineChars: 20, random: fixed(0) }), { gapMs: 83_000, reason: 'long-line' })
  assert.deepEqual(nextGapMs({ lastLineChars: 49, random: fixed(0) }), { gapMs: 91_000, reason: 'long-line' })
  assert.deepEqual(nextGapMs({ lastLineChars: 50, random: fixed(0) }), { gapMs: 95_000, reason: 'long-line' })
  // 上限 +20 秒：再长的句子也不会把间隔无限拉长。
  assert.deepEqual(nextGapMs({ lastLineChars: 500, random: fixed(0) }), { gapMs: 95_000, reason: 'long-line' })
})

test('short, fractional and negative line lengths are normalised', () => {
  assert.deepEqual(nextGapMs({ lastLineChars: 9, random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.equal(nextGapMs({ lastLineChars: 10.9, random: fixed(0) }).gapMs, 79_000)
  assert.equal(nextGapMs({ lastLineChars: -20, random: fixed(0) }).gapMs, 75_000)
  assert.equal(nextGapMs({ lastLineChars: 'abc', random: fixed(0) }).gapMs, 75_000)
})

test('a scene factor multiplies the base, it does not double the bonuses', () => {
  const combo = nextGapMs({ sceneKind: 'emotional', now: 100_000, playerBusyAt: 95_000, lastLineChars: 20, random: fixed(0) })
  assert.deepEqual(combo, { gapMs: 188_000, reason: 'combo' })
  assert.notEqual(combo.gapMs, (75_000 + 30_000 + 8_000) * 2)
})

test('busy plus a long line also reports combo', () => {
  assert.deepEqual(nextGapMs({ now: 100_000, playerBusyAt: 95_000, lastLineChars: 10, random: fixed(0) }), { gapMs: 109_000, reason: 'combo' })
  assert.deepEqual(nextGapMs({ sceneKind: 'revelation', now: 100_000, playerBusyAt: 95_000, random: fixed(0) }), { gapMs: 135_000, reason: 'combo' })
})

test('the result is clamped to [45 s, 300 s]', () => {
  // 低端：配置给出 10–20 秒的窗口，结果仍不低于 45 秒，否则每一句都成了插话。
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 10, maxSec: 20, random: fixed(0.5) }), { gapMs: 45_000, reason: 'base' })
  // 高端：情绪 ×2 + 忙碌 + 50 字 = 310 秒，封顶 300 秒。
  assert.deepEqual(
    nextGapMs({ sceneKind: 'emotional', now: 5_000, playerBusyAt: 1_000, lastLineChars: 50, random: fixed(1) }),
    { gapMs: 300_000, reason: 'combo' },
  )
})

test('random is injectable and a broken draw cannot produce a bad gap', () => {
  assert.equal(nextGapMs({ random: fixed(2) }).gapMs, 130_000)
  assert.equal(nextGapMs({ random: fixed(-1) }).gapMs, 75_000)
  assert.equal(nextGapMs({ random: fixed(Number.NaN) }).gapMs, 102_500)
  const { gapMs } = nextGapMs({ random: null })
  assert.ok(Number.isInteger(gapMs) && gapMs >= 75_000 && gapMs <= 130_000)
})

test('gapMs is a whole millisecond', () => {
  assert.equal(nextGapMs({ random: fixed(0.333) }).gapMs, 93_315)
  assert.equal(Number.isInteger(nextGapMs({ sceneKind: 'revelation', random: fixed(0.7), lastLineChars: 13 }).gapMs), true)
})

test('nextGapMsFromConfig defaults are the same window as nextGapMs', () => {
  for (const random of [fixed(0), fixed(0.5), fixed(1)]) {
    assert.deepEqual(nextGapMsFromConfig({ random }), nextGapMs({ random }))
  }
  assert.deepEqual(
    nextGapMsFromConfig({ sceneKind: 'emotional', random: fixed(0) }),
    nextGapMs({ sceneKind: 'emotional', random: fixed(0) }),
  )
})

test('configuration moves the base window', () => {
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 100, maxSec: 100, random: fixed(0.5) }), { gapMs: 100_000, reason: 'base' })
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 60, maxSec: 90, random: fixed(1) }), { gapMs: 90_000, reason: 'base' })
  // 因子仍然乘在配置窗口上。
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 100, maxSec: 100, sceneKind: 'emotional', random: fixed(0) }), {
    gapMs: 200_000,
    reason: 'emotional',
  })
})

test('an inverted or unusable configuration falls back instead of throwing', () => {
  // 上沿低于下沿时抬高上沿：baseSec 是「最少隔多久」，不能被写错的 maxSec 压低。
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 140, maxSec: 80, random: fixed(0) }), { gapMs: 140_000, reason: 'base' })
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 140, maxSec: 80, random: fixed(1) }), { gapMs: 140_000, reason: 'base' })
  // 只给一个大于默认上沿的 baseSec：窗口塌成那个最小值，也不回到 75–130。
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 200, random: fixed(0) }), { gapMs: 200_000, reason: 'base' })
  // 非数字 / 0 回落到默认 75–130。
  assert.deepEqual(nextGapMsFromConfig({ baseSec: Number.NaN, maxSec: 'abc', random: fixed(0) }), { gapMs: 75_000, reason: 'base' })
  assert.deepEqual(nextGapMsFromConfig({ baseSec: 0, random: fixed(1) }), { gapMs: 130_000, reason: 'base' })
})

test('the shape is exactly { gapMs, reason }', () => {
  const result = nextGapMs({ random: fixed(0.5) })
  assert.deepEqual(Object.keys(result).sort(), ['gapMs', 'reason'])
  assert.equal(typeof result.gapMs, 'number')
  assert.equal(typeof result.reason, 'string')
})

test('every reason is one of the documented labels', () => {
  const cases = [
    {},
    { sceneKind: 'emotional' },
    { sceneKind: 'revelation' },
    { sceneKind: 'scare' },
    { playerBusyAt: 1_000, now: 2_000 },
    { lastLineChars: 30 },
    { sceneKind: 'emotional', playerBusyAt: 1_000, now: 2_000, lastLineChars: 30 },
  ]
  for (const input of cases) {
    assert.ok(REASONS.has(nextGapMs({ ...input, random: fixed(0) }).reason), JSON.stringify(input))
  }
})
