import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { branchSettings } from '../lib/branch-runtime.js'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')
const client = read('client/client.js')

const ACTIONS = ['actionMode', 'actionModel', 'actionFps', 'actionWindowMs', 'actionStrideMs', 'actionRetainDebugFrames']
const MUSIC = ['musicMode', 'musicModel', 'musicWindowMs', 'musicStrideMs', 'musicMinScore']
const CAPTION = ['actionCaption', 'actionCaptionModel', 'actionCaptionMaxPer10Min', 'actionCaptionTimeoutMs', 'actionCaptionStripFrames', 'actionCaptionBackend', 'actionCaptionCloudUrl', 'actionCaptionCloudModel', 'actionCaptionCloudKeyEnv', 'actionCaptionCloudTimeoutMs', 'actionCaptionCloudMaxPer10Min', 'actionCaptionCloudConsent', 'actionCaptionCloudAllowUncropped', 'actionCaptionLogText']

test('both branches exist in the schema with an off default', () => {
  assert.ok(source.includes("actionMode: z.union([z.const('off'), z.const('shadow'), z.const('assist')]).default('off')"))
  assert.ok(source.includes("musicMode: z.union([z.const('off'), z.const('shadow'), z.const('assist')]).default('off')"))
  assert.ok(source.includes("actionModel: z.union([z.const('baseline'), z.const('movinet_a0'), z.const('movinet_a2')]).default('baseline')"))
})

test('the configuration tool can set every key and clamps the numbers', () => {
  for (const key of [...ACTIONS, ...MUSIC, ...CAPTION]) {
    assert.ok(source.includes('args.' + key), 'setter ' + key)
    assert.ok(source.includes(key + ': { type:'), 'parameter description ' + key)
  }
  assert.ok(source.includes('numberOption(args.actionFps, 1, 10, 5)'))
  assert.ok(source.includes('numberOption(args.musicWindowMs, 3000, 8000, 5000)'))
})

test('the settings page carries the rows and the directory lists them', () => {
  for (const key of [...ACTIONS, ...MUSIC, ...CAPTION]) assert.ok(client.includes("'" + key + "'"), 'client field ' + key)
  const pages = client.slice(client.indexOf('const pages = {'), client.indexOf('const searchHints'))
  assert.ok(client.includes("checked: draft.values.actionRetainDebugFrames === true"), 'debug frame retention toggle is rendered')
  assert.ok(client.includes("update('actionRetainDebugFrames', on)"), 'debug frame retention toggle is writable')
  // 云端同意必须明确写在页面上：图像会离开本机；key 只填环境变量名。
  assert.ok(client.includes("update('actionCaptionCloudConsent', on)"), 'cloud consent toggle is writable')
  assert.ok(client.includes("update('actionCaptionLogText', on)"), 'log-text toggle is writable')
  assert.ok(client.includes('把描述文本写进日志'), 'log-text toggle is labelled')
  assert.ok(source.includes('actionCaptionLogText: readOption(config,'), 'log-text reaches the branch runtime')
  assert.ok(client.includes("'动作描述（实验）': ["), "caption has its own settings page")
  assert.ok(client.includes("group('动作描述开关组', '动作描述总开关|动作候选支路（实验）|动作调试帧|动作描述支路（实验）')"), "candidate and caption share the caption page switch group")
  assert.ok(client.includes("draft.values.actionMode === 'assist' && draft.values.actionCaptionBackend === 'cloud' ? h('div'"), "cloud fields only render for assist+cloud")
  assert.ok(client.includes("update('actionMode', 'assist')"), "master switch turns candidate to assist")
  assert.ok(client.includes("update('actionCaption', 'shadow')"), "master switch turns caption to shadow")
  assert.equal(client.split("draft.values.actionMode === 'assist' ? h('div'").length - 1, 2, "caption sub-controls only render when candidate is assist")
  assert.equal(client.split("(draft.values.actionMode !== 'off' || draft.values.actionCaption !== 'off') ? h(Row").length - 1, 3, "candidate, debug-frame and caption rows all hide when both modes are off")
  assert.ok(client.includes("else { update('actionMode', 'off'); update('actionCaption', 'off'); update('actionRetainDebugFrames', false) }"), "master off disables both branches and clears frame retention")
  assert.equal(client.split("draft.values.actionCaptionBackend === 'cloud' ? h(Toggle,").length - 1, 2, "both cloud toggles only render for the cloud backend")
  assert.ok(client.includes('图像会离开本机'), 'settings page states images leave the machine')
  assert.ok(client.includes('Key 环境变量名（不存 key）'), 'key field is an env-var name, not the key')
  assert.ok(source.includes('formatActionBlock(branchRuntime.recentActionCaptions())'), 'wake injection is wired')
  assert.ok(source.includes("watcher.queue.add('action'"), 'captions enter the event timeline as kind=action')
  assert.ok(source.includes("actionCaption() === 'on'"), 'shadow captions stay out of wakes')
  for (const label of ['动作候选支路（实验）', '动作调试帧', '动作描述支路（实验）', '音乐描述支路（实验）']) {
    assert.ok(client.includes("label: '" + label + "'"), 'row ' + label)
    assert.ok(pages.includes(label), 'directory ' + label)
  }
})

test('the runtime starts with the watch and stops with it', () => {
  assert.ok(source.includes('await startShadowBranches()'), 'start wired')
  assert.ok(source.includes("await stopShadowBranches('watch-stopped')"), 'stop wired')
  assert.ok(source.includes("rawFrameDir: join(framesDir(), 'raw-frames')"), 'raw frame directory')
  // off 时连参数都不传：否则 agent 会在默认配置下开始写低清帧。
  assert.ok(source.includes('const rawFrameStart = actionRawFrames()'))
})

test('the raw-frame hook only exists when the branch asks for frames', () => {
  assert.ok(source.includes("if (actionRawFrames() && typeof agent.onRawFrame === 'function')"))
  assert.ok(source.includes('branchRuntime?.onRawFrame(line)'))
})

test('the debug ring is opted into, logged and cleaned through the capture agent', () => {
  // 调试留存必须真的走到采集端：只加一个设置控件而没人读它，等于没接。
  assert.ok(source.includes('rawFrameRetainDebug: readOption(config, \'actionRetainDebugFrames\', false) === true'))
  assert.ok(source.includes("cleanupExpiredRawFrames(join(framesDir(), 'raw-frames'))"))
  assert.ok(source.includes("kind: 'action-debug-retained'"))
  assert.ok(source.includes('agent.onRawDebug('))
  // 宿主关闭时才写清单，监听器要活到 dispose 之后。
  assert.ok(source.includes('void disposeAgent().finally(detachRawDebug)'))
})

test('both modes read as off unless the profile says otherwise', () => {
  const settings = branchSettings({})
  assert.equal(settings.actionMode, 'off')
  assert.equal(settings.musicMode, 'off')
  assert.equal(settings.actionRetainDebugFrames, false)
  // 一个拼错的档位不能把分支打开。
  assert.equal(branchSettings({ actionMode: 'on', musicMode: 'shadwo' }).actionMode, 'off')
  assert.equal(branchSettings({ actionMode: 'on', musicMode: 'shadwo' }).musicMode, 'off')
})
