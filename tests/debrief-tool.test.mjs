/** The debrief packer stays wired: tool, template and data layer. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEBRIEF_TEMPLATE as sheet } from '../lib/debrief.js'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('the plugin exposes game_debrief and reads the data layer', () => {
  assert.match(source, /name: 'game_debrief'/)
  assert.match(source, /from '\.\/lib\/debrief\.js'/)
  assert.match(source, /const stats = summarize\(\{ decisions, evidence, speech, window: \{ from, to \} \}\)/)
  assert.match(source, /renderPrompt\(template, \{ session, files, stats: statsBlock \}\)/)
})

test('every automatic answer records the model that produced it', () => {
  // The label is read from the session that received the notice, never guessed.
  assert.match(source, /const notifyModelLabel = \(\) => modelLabelOf\(watcher\.notifyAgent\)/)
  assert.match(source, /model: modelLabelOf\(agent\) \}/)
  assert.match(source, /const notice = \{ messageId, token/)
  // Wake, silent answer and text answer all carry it, so latency can be grouped.
  assert.match(source, /kind: 'wake',\n        beatId,\n        \/\/ The model that will answer this beat/)
  assert.match(source, /model: receipt\.model \|\| '', delayMs: Date\.now\(\) - receipt\.sourceAt/)
  assert.match(source, /model: receipt\.model \|\| '',\n      delayMs: Date\.now\(\) - receipt\.sourceAt,/)
})

test('tool and CLI build the stats table from one function', () => {
  assert.match(source, /const statsBlock = renderStats\(stats\)/)
  assert.match(source, /import \{[^}]*renderStats[^}]*\} from '\.\/lib\/debrief\.js'/)
  const cli = readFileSync(join(here, '..', 'tools', 'review-pack.mjs'), 'utf8')
  assert.match(cli, /const statsBlock = renderStats\(stats\)/)
  assert.match(cli, /'dialogue\.csv', csv\(dialogue, \['time', 'trigger', 'beatId', 'model'/)
})

test('the task sheet asks for latency and model per model', () => {
  assert.match(sheet, /回复处理时间/)
  assert.match(sheet, /按模型分组/)
  assert.match(sheet, /含「无」的回合/)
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
