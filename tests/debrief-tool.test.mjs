/** The debrief packer stays wired: tool, template and data layer. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const sheet = readFileSync(join(here, '..', 'docs', '复盘提示词.md'), 'utf8')

test('the plugin exposes game_debrief and reads the data layer', () => {
  assert.match(source, /name: 'game_debrief'/)
  assert.match(source, /from '\.\/lib\/debrief\.js'/)
  assert.match(source, /const stats = summarize\(\{ decisions, evidence, speech, window: \{ from, to \} \}\)/)
  assert.match(source, /renderPrompt\(template, \{ session, files, stats: statsBlock \}\)/)
})

test('the tool is read-only with respect to capture', () => {
  const start = source.indexOf("name: 'game_debrief'")
  const end = source.indexOf("name: 'game_events'", start)
  assert.ok(start > 0 && end > start)
  const body = source.slice(start, end)
  for (const forbidden of ['captureFrame(', 'startSampler(', 'game_look', 'requestCapture(']) {
    assert.equal(body.includes(forbidden), false, 'debrief must not capture: ' + forbidden)
  }
  assert.match(body, /copyFile\(path, join\(outDir, 'frames', name\)\)/)
})

test('the task sheet keeps its placeholders and the eight review dimensions', () => {
  for (const token of ['{{SESSION}}', '{{FILES}}', '{{STATS}}']) assert.ok(sheet.includes(token), token)
  const dims = ['唤醒时机', '画面内容', '故事情节', '人物关系', '自然', '遗漏', '错误理解', '故事概要', '主要任务', '内容类型']
  for (const dim of dims) assert.ok(sheet.includes(dim), '任务书缺少维度：' + dim)
})

test('the task sheet fixes the evidence rules', () => {
  assert.match(sheet, /观察／?|观察=/)
  assert.match(sheet, /推断/)
  assert.match(sheet, /假设/)
  assert.match(sheet, /分母/)
})
