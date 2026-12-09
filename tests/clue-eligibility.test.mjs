import assert from 'node:assert/strict'
import test from 'node:test'

import { extractClues } from '../lib/clue-extract.js'
import { clueEligibility, hasClueHostChrome, shortNumberNoticeAllowed } from '../lib/clue-eligibility.js'

test('standalone short numbers from browsers require a verified player crop before notifying', () => {
  assert.equal(shortNumberNoticeAllowed('11', { region: 'band', processName: 'msedge' }), false)
  assert.equal(shortNumberNoticeAllowed('７', { region: 'full', processName: 'Chrome.exe' }), false)
  assert.equal(shortNumberNoticeAllowed('11', { region: 'clue', processName: 'msedge', insideVideo: true }), true)
  assert.equal(shortNumberNoticeAllowed('11', { region: 'titlebar', insideVideo: true }), false)
  assert.equal(shortNumberNoticeAllowed('11', { region: 'full', processName: 'Game.exe' }), true)
  const browser = { region: 'clue', processName: 'msedge', includeThreeDigits: true }
  assert.equal(shortNumberNoticeAllowed('117', browser), false)
  assert.equal(shortNumberNoticeAllowed('117', { ...browser, insideVideo: true }), true)
  assert.equal(shortNumberNoticeAllowed('门牌 117', browser), true)
  assert.equal(shortNumberNoticeAllowed('2413', browser), true)
  assert.equal(shortNumberNoticeAllowed('1 / 2', { region: 'full', processName: 'msedge' }), true)
})

const scan = { source: 'scan', captureMode: 'window', region: 'full' }
const band = { source: 'ocr', captureMode: 'window', region: 'band' }
const values = (clues) => clues.map(({ kind, value }) => [kind, value])

const settingsScan = ['dleepseekHARNESs', '插件市场', '安装、启用和配置插件①', '默认工作区', '18分钟']
const settingsBand = ['使用自定义唤醒提示词', '唤醒提示词', '你是坐在玩家旁边的看剧搭子，不是解说员。只说当下这一下的反应：一句', '最短提醒间隔(秒）', '20']

const historicalPollution = [
  ['18分钟', { ...scan, frameLines: settingsScan }, 'host-chrome'],
  ['Grow - StartScene - Windows, Mac, Linux - Unity 2021.3.45f2c1 Personal <DX11>', scan, 'window-title'],
  ['【解谜扩展·叠加在陪看上，不改变上面的陪看规则】', band, 'host-chrome'],
  ['20', { ...band, frameLines: settingsBand.map((text) => ({ text })) }, 'host-chrome'],
]

test('all six historically false observations are excluded at the evidence boundary', () => {
  for (const [text, provenance, reason] of historicalPollution) {
    assert.deepEqual(clueEligibility(text, provenance), { eligible: false, reason, clues: [] }, text)
  }
  assert.equal(hasClueHostChrome(settingsScan), true)
  assert.equal(hasClueHostChrome(settingsBand), true)
  assert.equal(hasClueHostChrome(['记忆', '唤醒', '桌宠', '20']), false)
  assert.equal(hasClueHostChrome(['2024年2月29日', '桌宠配置']), false)
})

test('numbers and similar wording still work when read from gameplay rather than known chrome', () => {
  for (const text of ['18', '20', '2413']) {
    assert.deepEqual(values(clueEligibility(text, band).clues), [['number', text]], text)
  }
  assert.deepEqual(values(clueEligibility('18分钟', scan).clues), [['number', '18']])
  assert.deepEqual(values(clueEligibility('必须在18分钟内唤醒桌宠，才能打开记忆之门', scan).clues), [['number', '18']])
  assert.deepEqual(values(clueEligibility('实验室编号 DX11', scan).clues), [['roman', 'DX'], ['number', '11']])
  assert.deepEqual(values(clueEligibility('旧版 Unity 存档：2024.2.29', scan).clues), [['date', '2024.2.29']])
  assert.deepEqual(values(clueEligibility('2413', { ...scan, windowTitle: '游戏：暗房 2413' }).clues), [['number', '2413']])
  assert.deepEqual(clueEligibility('档案室 DX11', { ...scan, region: 'titlebar' }), { eligible: false, reason: 'window-title', clues: [] })
})

test('desktop balance, reset, growth timer and capture device lines are not clues', () => {
  for (const text of [
    '余额',
    '余额 ¥27.0573',
    '重置:2026/12/600:06:36',
    '周末时段——全谷价·34小时33分后进入高峰',
    '小时38分后进入高峰',
    '采集中·扬声器 (Steam Streaming Speakers) [Loopback]',
  ]) {
    assert.equal(clueEligibility(text, scan).eligible, false, text)
  }
  // Ordinary prose that happens to mention a balance still reaches the story.
  assert.equal(clueEligibility('她说余额不多了', scan).reason, 'scan-text')
})

test('scan wall notes and strong narrative remain eligible but are not structured clues', () => {
  assert.deepEqual(clueEligibility('拾起钥匙，只有哭声停止之后才开门。', scan), { eligible: true, reason: 'narrative', clues: [] })
  assert.deepEqual(clueEligibility('那盆花是妈妈送给我的。', scan), { eligible: true, reason: 'scan-text', clues: [] })
  assert.equal(clueEligibility('那盆花是妈妈送给我的。', band).eligible, false)
  assert.equal(clueEligibility('2021.3.45', scan).reason, 'invalid-date')
})

test('Gregorian date extraction handles leap centuries, month lengths and malformed widths', () => {
  const valid = ['2024-02-29', '2000/2/29', '2024年2月29日', '2024.4.30', '２０２４／２／２９']
  for (const text of valid) {
    assert.deepEqual(values(clueEligibility(text, band).clues), [['date', text]], text)
  }
  for (const text of ['1900-02-29', '2023/2/29', '2021.3.45', '2024年4月31日', '2024-00-01', '2024/13/1', '2024/1/0', '2024-02-003', '0000/1/1', '2024年2.29', '2021.3.5f12c1', '2021.03.05.41']) {
    assert.deepEqual(extractClues(text), [], text)
    assert.equal(clueEligibility(text, scan).eligible, false, text)
  }
  const text = '坏日期2021.03.45，门号2413，日记📓2024年2月29日。'
  const extracted = extractClues(text)
  assert.deepEqual(values(extracted), [['date', '2024年2月29日'], ['number', '2413']])
  for (const { span, value } of extracted) assert.equal(text.slice(...span), value)
  assert.deepEqual(values(extractClues('1 2 3 4')), [['number', '1'], ['number', '2'], ['number', '3'], ['number', '4']])
})
