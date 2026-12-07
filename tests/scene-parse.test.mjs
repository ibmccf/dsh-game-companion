/**
 * Scene facts from region templates plus OCR lines: pure, no picture needed.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { buildFacts, describeFacts, linesInRegion, normalizeRegions } from '../lib/scene-parse.js'

const HUD = { x: 0, y: 0.02, w: 0.6, h: 0.12 }
const INVENTORY = { x: 0.7, y: 0.2, w: 0.28, h: 0.4 }
const MAP = { x: 0.05, y: 0.7, w: 0.25, h: 0.2 }

test('normalizeRegions reads strings, objects and arrays into fraction rects', () => {
  const result = normalizeRegions({
    hud: '0.02,0.03,0.2,0.1',
    inventory: { x: 0.7, y: 0.2, w: 0.25, h: 0.5 },
    map: [0.05, 0.75, 0.2, 0.2],
  })
  assert.deepEqual(result.hud, { x: 0.02, y: 0.03, w: 0.2, h: 0.1 })
  assert.deepEqual(result.inventory, { x: 0.7, y: 0.2, w: 0.25, h: 0.5 })
  assert.deepEqual(result.map, { x: 0.05, y: 0.75, w: 0.2, h: 0.2 })
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(normalizeRegions({ map: '0,0,1,1' }).map, { x: 0, y: 0, w: 1, h: 1 })
})

test('normalizeRegions leaves unset regions null without a warning', () => {
  const result = normalizeRegions({ hud: '', inventory: null, map: '   ' })
  assert.equal(result.hud, null)
  assert.equal(result.inventory, null)
  assert.equal(result.map, null)
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(normalizeRegions(null), { hud: null, inventory: null, map: null, warnings: [] })
})

test('normalizeRegions drops out-of-bounds and malformed rects with a warning', () => {
  const result = normalizeRegions({
    hud: '1.2,0.1,0.2,0.1',
    inventory: { x: 0.9, y: 0.1, w: 0.2, h: 0.1 },
    map: 'not-a-rect',
  })
  assert.equal(result.hud, null)
  assert.equal(result.inventory, null)
  assert.equal(result.map, null)
  assert.equal(result.warnings.length, 3)
  assert.match(result.warnings[0], /^hud: /)
  assert.match(result.warnings[0], /已忽略/)
  assert.match(result.warnings[1], /^inventory: /)
  assert.match(result.warnings[2], /^map: /)
})

test('normalizeRegions rejects zero-size, negative and incomplete rects', () => {
  const result = normalizeRegions({
    hud: '0.1,0.1,0,0.2',
    inventory: '-0.1,0.1,0.2,0.2',
    map: { x: 0.1, y: 0.1 },
  })
  assert.equal(result.hud, null)
  assert.equal(result.inventory, null)
  assert.equal(result.map, null)
  assert.equal(result.warnings.length, 3)
  assert.match(result.warnings[0], /宽高/)
  assert.match(result.warnings[1], /分率/)
  assert.match(result.warnings[2], /x\/y\/w\/h/)
})

test('normalizeRegions is idempotent', () => {
  const once = normalizeRegions({ hud: '0.1,0.2,0.3,0.4', inventory: '' })
  const twice = normalizeRegions(once)
  assert.deepEqual(twice.hud, once.hud)
  assert.equal(twice.inventory, null)
  assert.deepEqual(twice.warnings, [])
})

test('linesInRegion keeps rows inside the vertical span, boundaries included', () => {
  const lines = [
    { text: '太靠上', y: 0.5 },
    { text: '上边界', y: 0.7 },
    { text: '中间', y: 0.75 },
    { text: '下边界', y: 0.9 },
    { text: '太靠下', y: 0.95 },
  ]
  const result = linesInRegion(lines, { x: 0, y: 0.7, w: 1, h: 0.2 })
  assert.deepEqual(result.lines.map((line) => line.text), ['上边界', '中间', '下边界'])
  assert.equal(result.meta.verticalOnly, true)
  assert.equal(result.meta.mode, 'vertical-only')
  assert.equal(result.meta.matched, 3)
})

test('linesInRegion sorts by y and leaves the input array alone', () => {
  const lines = [
    { text: '第三', y: 0.85 },
    { text: '第一', y: 0.75 },
    { text: '第二', y: 0.8 },
    { text: '没有坐标' },
  ]
  const before = lines.slice()
  const result = linesInRegion(lines, { x: 0, y: 0.7, w: 1, h: 0.2 })
  assert.deepEqual(result.lines.map((line) => line.text), ['第一', '第二', '第三'])
  assert.deepEqual(lines, before)
})

test('linesInRegion filters horizontally only when the rect and every row carry x', () => {
  const lines = [
    { text: '左', y: 0.5, x: 0.15 },
    { text: '右', y: 0.5, x: 0.8 },
  ]
  const narrow = linesInRegion(lines, { x: 0.1, y: 0.4, w: 0.2, h: 0.2 })
  assert.deepEqual(narrow.lines.map((line) => line.text), ['左'])
  assert.equal(narrow.meta.mode, 'rect')
  assert.equal(narrow.meta.verticalOnly, false)

  const mixed = linesInRegion([...lines, { text: '无横向坐标', y: 0.5 }], { x: 0.1, y: 0.4, w: 0.2, h: 0.2 })
  assert.equal(mixed.meta.mode, 'vertical-only')
  assert.deepEqual(mixed.lines.map((line) => line.text), ['左', '右', '无横向坐标'])
})

test('linesInRegion converts a pixel rect against the frame height', () => {
  const lines = [
    { text: '命中', y: 0.5 },
    { text: '偏离', y: 0.6 },
  ]
  const result = linesInRegion(lines, { x: 0, y: 480, w: 1280, h: 40 }, { unit: 'px', height: 1000 })
  assert.deepEqual(result.lines.map((line) => line.text), ['命中'])
  assert.equal(result.meta.unit, 'px')

  const missing = linesInRegion(lines, { x: 0, y: 480, w: 1280, h: 40 }, { unit: 'px' })
  assert.deepEqual(missing.lines, [])
  assert.match(missing.meta.note, /height/)
})

test('linesInRegion accepts a y/h band and refuses an unusable rect', () => {
  const lines = [{ text: '字幕', y: 0.85 }, { text: '上面', y: 0.3 }]
  const band = linesInRegion(lines, { y: 0.8, h: 0.2 })
  assert.deepEqual(band.lines.map((line) => line.text), ['字幕'])
  assert.equal(band.meta.mode, 'vertical-only')

  const broken = linesInRegion(lines, { x: 0.1, y: 0.1, w: 0, h: 0.2 })
  assert.deepEqual(broken.lines, [])
  assert.equal(broken.meta.mode, 'none')
  assert.match(broken.meta.note, /宽或高/)
})

test('buildFacts groups rows by region and keeps y order', () => {
  const lines = [
    { text: '一层大厅', y: 0.8, score: 0.9 },
    { text: 'HP 10', y: 0.05, score: 0.8 },
    { text: '钥匙', y: 0.3, score: 0.9 },
    { text: '火把', y: 0.25, score: 0.7 },
  ]
  const { facts, unknown } = buildFacts({ lines, regions: { hud: HUD, inventory: INVENTORY, map: MAP } })
  assert.deepEqual(facts.map((fact) => fact.kind), ['hud', 'inventory', 'inventory', 'map'])
  assert.deepEqual(facts.map((fact) => fact.text), ['HP 10', '火把', '钥匙', '一层大厅'])
  assert.deepEqual(unknown, [])
  assert.equal(facts[0].evidence, 1)
  assert.equal(facts[0].sourceLines[0], lines[1])
})

test('buildFacts maps icon placeholders and merges repeated readings into evidence 2', () => {
  const lines = [
    { text: '@key', y: 0.3 },
    { text: '钥匙', y: 0.31 },
    { text: '@key ', y: 0.32 },
    { text: '* x2', y: 0.4 },
  ]
  const { facts } = buildFacts({ lines, regions: { inventory: INVENTORY }, iconMap: { '@key': '钥匙', '*': '火把' } })
  assert.equal(facts.length, 2)
  assert.equal(facts[0].text, '钥匙')
  assert.equal(facts[0].evidence, 2)
  assert.deepEqual(facts[0].sourceLines, [lines[0], lines[1], lines[2]])
  assert.equal(facts[1].text, '火把 x2')
  assert.equal(facts[1].evidence, 1)
})

test('buildFacts keeps at most four facts per region and stops at maxFacts', () => {
  const lines = [0.21, 0.22, 0.23, 0.24, 0.25, 0.26].map((y, index) => ({ text: '条目' + (index + 1), y }))
  const capped = buildFacts({ lines, regions: { inventory: INVENTORY } })
  assert.equal(capped.facts.length, 4)
  assert.deepEqual(capped.facts.map((fact) => fact.text), ['条目1', '条目2', '条目3', '条目4'])

  const short = buildFacts({ lines, regions: { inventory: INVENTORY }, maxFacts: 2 })
  assert.deepEqual(short.facts.map((fact) => fact.text), ['条目1', '条目2'])
  // 被上限挡下的行仍在区域内，不该进 unknown。
  assert.deepEqual(short.unknown, [])

  const none = buildFacts({ lines, regions: { inventory: INVENTORY }, maxFacts: 0 })
  assert.deepEqual(none.facts, [])
})

test('buildFacts hands back rows outside every region as unknown, without duplicates', () => {
  const lines = [
    { text: 'HP 10', y: 0.05 },
    { text: '走廊', y: 0.5 },
    { text: '走廊', y: 0.52 },
    { text: '   ', y: 0.6 },
    { text: '没有坐标' },
    '悬空字符串',
  ]
  const { facts, unknown } = buildFacts({ lines, regions: { hud: HUD } })
  assert.deepEqual(facts.map((fact) => fact.text), ['HP 10'])
  assert.deepEqual(unknown, ['走廊', '没有坐标', '悬空字符串'])
})

test('buildFacts treats an unparsable region as absent', () => {
  const lines = [{ text: '读不到的区域', y: 0.5 }]
  const { facts, unknown } = buildFacts({ lines, regions: { hud: 'map', inventory: '' } })
  assert.deepEqual(facts, [])
  assert.deepEqual(unknown, ['读不到的区域'])
})

test('buildFacts reports a non-story region as kind text', () => {
  const lines = [{ text: '石碑上写着「回头」', y: 0.5 }]
  const { facts } = buildFacts({ lines, regions: { text: { x: 0, y: 0.4, w: 1, h: 0.2 } } })
  assert.deepEqual(facts.map((fact) => fact.kind), ['text'])
  assert.equal(describeFacts(facts), '文字：石碑上写着「回头」')
})

test('buildFacts accepts normalizeRegions output as regions', () => {
  const regions = normalizeRegions({ hud: '0,0.02,0.6,0.12', inventory: '0.7,0.2,0.28,0.4', map: '' })
  const { facts } = buildFacts({ lines: [{ text: 'HP 10', y: 0.05 }], regions })
  assert.deepEqual(facts.map((fact) => fact.text), ['HP 10'])
})

test('buildFacts attributes a row to every region whose band it crosses', () => {
  const lines = [{ text: '重叠处', y: 0.55 }]
  const regions = {
    inventory: { x: 0.7, y: 0.2, w: 0.3, h: 0.6 },
    map: { x: 0, y: 0.5, w: 0.3, h: 0.2 },
  }
  const { facts, unknown } = buildFacts({ lines, regions })
  assert.deepEqual(facts.map((fact) => fact.kind), ['inventory', 'map'])
  assert.deepEqual(unknown, [])
})

test('describeFacts joins facts into one Chinese line', () => {
  assert.equal(describeFacts([
    { kind: 'inventory', text: '钥匙 2 把' },
    { kind: 'map', text: '一层大厅' },
    { kind: 'inventory', text: '钥匙 2 把' },
  ]), '物品栏：钥匙 2 把；地图：一层大厅')

  const built = buildFacts({
    lines: [{ text: 'HP 10', y: 0.05 }, { text: '钥匙', y: 0.25 }],
    regions: { hud: HUD, inventory: INVENTORY },
  })
  assert.equal(describeFacts(built.facts), '状态栏：HP 10；物品栏：钥匙')
})

test('describeFacts returns an empty string when there is nothing to say', () => {
  assert.equal(describeFacts([]), '')
  assert.equal(describeFacts(null), '')
  assert.equal(describeFacts([{ kind: 'map', text: '   ' }]), '')
})
