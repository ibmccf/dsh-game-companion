/**
 * Headless test of the client config page: a tiny React runtime with real hooks,
 * enough to mount the page, assert the rendered controls, and click 保存 to see
 * the exact Host write operations. Run with ELECTRON_RUN_AS_NODE=1.
 */
import { readFileSync } from 'node:fs'
import { runInThisContext } from 'node:vm'

// ---------- minimal React ----------
let hooksByDepth = []
const depthStack = []
let pendingEffects = []
let scheduled = false
let activeHooks = null

function currentHooks() {
  if (!activeHooks) throw new Error('hook called outside a component')
  return activeHooks
}

const React = {
  createElement: (...args) => ({ args }),
  useState(init) {
    const hooks = currentHooks()
    const index = hooks.index++
    if (!(index in hooks.slots)) hooks.slots[index] = { value: typeof init === 'function' ? init() : init }
    const set = (next) => {
      const slot = hooks.slots[index]
      const value = typeof next === 'function' ? next(slot.value) : next
      if (Object.is(value, slot.value)) return
      slot.value = value
      scheduled = true
    }
    return [hooks.slots[index].value, set]
  },
  useEffect(fn, deps) {
    const hooks = currentHooks()
    const index = hooks.index++
    const prev = hooks.slots[index]
    const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
      || deps.some((dep, i) => !Object.is(dep, prev.deps[i]))
    hooks.slots[index] = { deps }
    if (changed) pendingEffects.push(fn)
  },
  useMemo(fn, deps) {
    const hooks = currentHooks()
    const index = hooks.index++
    const prev = hooks.slots[index]
    const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
      || deps.some((dep, i) => !Object.is(dep, prev.deps[i]))
    if (changed) hooks.slots[index] = { deps, value: fn() }
    return hooks.slots[index].value
  },
}

/** Hook container for one nesting depth, created on first use and kept across passes. */
function containerAt(depth) {
  if (!hooksByDepth[depth]) hooksByDepth[depth] = { index: 0, slots: {} }
  return hooksByDepth[depth]
}

function walk(node) {
  if (node === null || node === undefined || typeof node !== 'object' || !node.args) return node
  const [tag, props, ...children] = node.args
  if (typeof tag === 'function') {
    // A component's depth stays pushed while its returned tree is walked, so
    // children get their own depth and siblings keep separate containers.
    const depth = depthStack.length
    depthStack.push(depth)
    const hooks = containerAt(depth)
    hooks.index = 0
    const previous = activeHooks
    activeHooks = hooks
    let output
    try {
      output = tag({ ...(props || {}), children: children.length === 1 ? children[0] : children })
    } finally {
      activeHooks = previous
    }
    const rendered = walk(output)
    depthStack.pop()
    return rendered
  }
  const renderedChildren = []
  for (const child of children) {
    if (Array.isArray(child)) for (const item of child) renderedChildren.push(walk(item))
    else renderedChildren.push(walk(child))
  }
  return { tag, props: props || {}, children: renderedChildren }
}

function render(factory, reset = true) {
  // Each render() call is a fresh mount: state persists across the passes that
  // belong to it, then the containers start clean for the next page.
  if (reset) {
    hooksByDepth = []
    depthStack.length = 0
  }
  for (let pass = 0; pass < 20; pass += 1) {
    pendingEffects = []
    scheduled = false
    const tree = walk(factory())
    for (const effect of pendingEffects) effect()
    if (!scheduled) return tree
  }
  throw new Error('render did not settle')
}

/** Depth-first search for an element whose tag and text match. */
function find(tree, tag, label) {
  if (!tree) return null
  if (tree.tag === tag && (label === undefined || tree.children.includes(label))) return tree
  for (const child of tree.children || []) {
    const hit = find(child, tag, label)
    if (hit) return hit
  }
  return null
}

/** Every element with one tag, depth first. */
function findAll(tree, tag, out = []) {
  if (!tree || typeof tree !== 'object') return out
  if (tree.tag === tag) out.push(tree)
  for (const child of tree.children || []) findAll(child, tag, out)
  return out
}

function collectText(tree, out = []) {
  if (typeof tree === 'string') out.push(tree)
  for (const child of (tree && tree.children) || []) collectText(child, out)
  return out
}

/** Whether any rendered text node contains a phrase (labels often concatenate). */
function textIncludes(tree, needle) {
  return collectText(tree).some((text) => typeof text === 'string' && text.includes(needle))
}

// ---------- load the plugin client module ----------
// The page fetches the live target list, the WGC capability probe and the
// standalone-pet status from the Host; the fixtures are mutable so both
// availability branches can be exercised. The wake-prompt endpoint answers
// like the Host does: it derives the instruction from the draft, so the page
// must render exactly this string.
const hostWakePrompt = ({ preset, custom }) => `HOST::${preset}::${String(custom || '')}`
let wgcFixture = { backend: 'wgc', available: false, code: 'helper_missing', reason: '未安装窗口采集组件' }
let petStatusFixture = { state: 'connected', ok: true, port: 17890, tokenSource: 'app-config', protocol: { name: 'dsh-pet-protocol', version: 1 } }
let petTestFixture = { ok: true, state: 'connected', messageId: 'p-test', shown: true, shownAt: 1234, delivery: 'event' }
let petTestCalls = 0
globalThis.fetch = async (url, options) => {
  const target = String(url)
  if (target.includes('/dsh-game-companion/pet-standalone/status')) {
    return { ok: true, json: async () => petStatusFixture }
  }
  if (target.includes('/dsh-game-companion/pet-standalone/test') && options && options.method === 'POST') {
    petTestCalls += 1
    return { ok: true, json: async () => petTestFixture }
  }
  if (target.includes('/dsh-game-companion/targets')) {
    return {
      ok: true,
      json: async () => ({ windows: [
        { title: 'Rusty Lake: Roots', process: 'RustyLake.exe', width: 1280, height: 720 },
        { title: 'The Room (2020)', process: 'TheRoom.exe', width: 1280, height: 720 },
      ], wgc: wgcFixture }),
    }
  }
  if (String(url).includes('/dsh-game-companion/wake-prompt')) {
    const body = JSON.parse(String(options && options.body ? options.body : '{}'))
    const preset = ['buddy', 'narrator', 'custom'].includes(body.preset) ? body.preset : 'buddy'
    return { ok: true, json: async () => ({ preset, effective: hostWakePrompt({ preset, custom: body.custom }) }) }
  }
  throw new Error('unexpected fetch ' + url)
}

let loaded = null
globalThis.window = { __ModuleLoader__: { load: (entry) => { loaded = entry } } }
const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
runInThisContext(source, { filename: 'client.js' })

const mod = loaded.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
console.log('module id:', loaded.id, '| inject:', JSON.stringify(mod.inject))

// ---------- Host-shaped config form ----------
let accepted = { captureMode: 'screen', windowTitle: '', processName: '', intervalMs: 1500, changeThreshold: 0.03 }
const writes = []
let listeners = []
const form = {
  getSnapshot: () => ({ status: 'ready', value: accepted, base: {}, user: {}, revision: 7, writable: true }),
  subscribe: (listener) => { listeners.push(listener); return () => { listeners = listeners.filter(l => l !== listener) } },
  mutate: async (ops) => {
    writes.push(ops)
    for (const op of ops) accepted = { ...accepted, [op.path[0]]: op.value }
    for (const listener of listeners) listener()
    return true
  },
}

const registrations = []
const ctx = {
  configForms: { get: (id) => { console.log('configForms.get:', id); return form } },
  slots: {
    inject: (owner, cb) => cb(),
    register: (options, component) => registrations.push({ options, component }),
  },
}
mod.apply(ctx)
console.log('registrations:', registrations.map(r => r.options.name + '#' + (r.options.key || r.options.id)).join(', '))

// ---------- mount the Plugins tab page ----------
const tab = registrations.find(r => r.options.name === 'plugins.tab')
const tree = render(() => tab.component())

console.log('title present:', collectText(tree).includes('肥鱼实况'))
console.log('mode buttons:', ['全屏', '窗口区域', '指定窗口（WGC）'].map(l => !!find(tree, 'button', l)).join(','))
console.log('field inputs:', findAll(tree, 'input').length)

// Row-config entry point renders the same fields from the host-supplied form.
const rowReg = registrations.find(r => r.options.name === 'plugins.row.config')
const rowTree = render(() => rowReg.component({ view: 'page', form: { state: form.getSnapshot(), mutate: (ops) => form.mutate(ops) } }))
console.log('row page inputs:', findAll(rowTree, 'input').length)
console.log('row page save button:', !!find(rowTree, 'button', '保存'))

// Settings section entry point renders too.
const settingsReg = registrations.find(r => r.options.name === 'settings.section')
const settingsTree = render(() => settingsReg.component({}))
console.log('settings page title:', collectText(settingsTree).includes('肥鱼实况'))

// The target list arrives asynchronously; pump once more after it resolves and
// assert the dropdowns actually offer the open windows. Window pickers only
// render in window mode now, so switch modes first.
await new Promise((resolve) => setTimeout(resolve, 10))
const loadedTree = render(() => tab.component(), false)
const screenModeSelects = findAll(loadedTree, 'select').length
const modeButton = find(loadedTree, 'button', '窗口区域')
if (!modeButton) throw new Error('mode switch button not found')
modeButton.props.onClick()
const windowTree = render(() => tab.component(), false)
const selects = findAll(windowTree, 'select')
const optionLabels = selects.flatMap(select => (select.children || []).filter(child => child && child.tag === 'option').map(option => (option.children || [])[0]))
console.log('selects in screen mode:', screenModeSelects, '| in window mode:', selects.length)
console.log('title option present:', optionLabels.some(label => label === 'Rusty Lake: Roots'))
console.log('escaped exact-match value:', selects[0] && selects[0].children.some(option => option.props && option.props.value === 'The Room \\(2020\\)'))
const processPresent = optionLabels.some(label => typeof label === 'string' && label.startsWith('RustyLake.exe'))
console.log('process option present:', processPresent)
if (!processPresent) throw new Error('process option missing or not prefixed with its exe name')
console.log('refresh control:', collectText(windowTree).some(text => typeof text === 'string' && text.includes('刷新窗口')))
const badges = findAll(windowTree, 'span').filter(node => (node.children || []).some(child => child === '?'))
console.log('hint badges:', badges.length)
console.log('hint text length (should be small):', collectText(windowTree).filter(t => typeof t === 'string').join('').length)

// 采集范围现在是三选一，但没有窗口采集组件时第三项必须禁用并给出原因：
// 可选项仍然只有原来的两个，不能出现一个选了却无法工作的选项。
const gatedWgc = find(loadedTree, 'button', '指定窗口（WGC）')
const gatedWindow = find(loadedTree, 'button', '窗口区域')
console.log('wgc disabled without helper:', gatedWgc && gatedWgc.props.disabled === true,
  '| reason shown:', textIncludes(loadedTree, '未安装窗口采集组件'))
if (!gatedWgc || gatedWgc.props.disabled !== true) throw new Error('WGC option must be disabled without the helper')
if (!gatedWindow || gatedWindow.props.disabled === true) throw new Error('window capture must stay selectable')
if (!textIncludes(loadedTree, '未安装窗口采集组件')) throw new Error('disabled WGC option must explain why')

// 保留档位：默认「自定义」暴露四个数值；选中档位后换成 Host 换算的摘要。
const retentionCustomTree = render(() => tab.component(), false)
const customShowsNumbers = collectText(retentionCustomTree).includes('磁盘保留帧数')
accepted = { ...accepted, retentionPreset: '60m' }
for (const listener of listeners) listener()
const tierTree = render(() => tab.component(), false)
const tierText = collectText(tierTree).join('')
const tierHidesNumbers = !tierText.includes('磁盘保留帧数')
const tierShowsSummary = tierText.includes('保留时长') && tierText.includes('本档保留')
accepted = { ...accepted, retentionPreset: 'custom' }
for (const listener of listeners) listener()
const backToCustom = collectText(render(() => tab.component(), false)).includes('磁盘保留帧数')
const sectionTitles = ['画面与采样', '非文字画面（可选）', '恐怖解谜扩展', '画面文字（OCR）', '声音与语音（ASR）', '唤醒与提醒', '剧情记忆', '语义记忆（实验）', '缓存与保留', '桌宠与吐槽', '环境自检']
const sections = sectionTitles.map(label => collectText(tierTree).includes(label))
const boxes = findAll(tierTree, 'section').length
console.log('custom numbers:', customShowsNumbers, '| tier hides them:', tierHidesNumbers, '| summary:', tierShowsSummary, '| back to custom:', backToCustom, '| sections:', sections.join(','), '| boxes:', boxes)
if (!customShowsNumbers || !tierHidesNumbers || !tierShowsSummary || !backToCustom) throw new Error('retention tier gating failed')
if (sections.some(present => !present)) throw new Error('section headers missing')
if (boxes !== sectionTitles.length) throw new Error(`expected ${sectionTitles.length} section boxes, got ${boxes}`)

// 唤醒提示词预设：预览框显示 Host 现算的指令，自定义才出现可编辑框。
accepted = {
  ...accepted,
  autoNotify: true,
  wakePromptPreset: 'buddy',
  useCustomWakePrompt: false,
}
for (const listener of listeners) listener()
await new Promise((resolve) => setTimeout(resolve, 10))
const wakeTree = render(() => tab.component(), false)
const buddyButton = find(wakeTree, 'button', '搭子')
const narratorButton = find(wakeTree, 'button', '解说员')
const customButton = find(wakeTree, 'button', '自定义')
const buddyPreview = findAll(wakeTree, 'textarea').find(node => node.props && node.props.readOnly === true)
if (!buddyButton || !narratorButton || !customButton || !buddyPreview) throw new Error('wake preset controls missing')
// Preview must be the Host answer verbatim — not a local copy of the preset body.
if (buddyPreview.props.value !== hostWakePrompt({ preset: 'buddy' })) {
  throw new Error('buddy preview is not the Host answer: ' + JSON.stringify(buddyPreview.props.value))
}
customButton.props.onClick()
const customTree = render(() => tab.component(), false)
const customBox = findAll(customTree, 'textarea').find(node => node.props && node.props.readOnly !== true)
if (!customBox) throw new Error('custom wake prompt editor missing')
customBox.props.onChange({ target: { value: '只说这类改动。' } })
render(() => tab.component(), false)
await new Promise((resolve) => setTimeout(resolve, 10))
const customPreview = findAll(render(() => tab.component(), false), 'textarea')
  .find(node => node.props && node.props.readOnly === true)
if (!customPreview || customPreview.props.value !== hostWakePrompt({ preset: 'custom', custom: '只说这类改动。' })) {
  throw new Error('custom preview is not the Host answer: ' + JSON.stringify(customPreview && customPreview.props.value))
}
narratorButton.props.onClick()
render(() => tab.component(), false)
await new Promise((resolve) => setTimeout(resolve, 10))
const narratorPreview = findAll(render(() => tab.component(), false), 'textarea')
  .find(node => node.props && node.props.readOnly === true)
if (!narratorPreview || narratorPreview.props.value !== hostWakePrompt({ preset: 'narrator', custom: '只说这类改动。' })) {
  throw new Error('narrator preview is not the Host answer')
}
console.log('wake presets: preview follows the Host answer for buddy/custom/narrator')
accepted = { ...accepted, wakePrompt: '' }

// 旧配置没有 wakePromptPreset 时，useCustomWakePrompt=true 仍迁移到自定义。
accepted = { ...accepted, wakePromptPreset: undefined, useCustomWakePrompt: true }
for (const listener of listeners) listener()
// Mount a fresh legacy profile: pending unsaved narrator edits from the
// preceding check intentionally survive host revisions on the same mount.
const legacyWakeTree = render(() => tab.component())
const legacyEditor = findAll(legacyWakeTree, 'textarea').find(node => node.props && node.props.readOnly !== true)
if (!legacyEditor) throw new Error('legacy custom wake prompt migration failed')

// 最短提醒间隔：清空后不能被自动填回 45，空 = 0。
accepted = { ...accepted, autoNotify: true, notifyMinGapMs: 45000, useCustomWakePrompt: false }
for (const listener of listeners) listener()
const gapTree = render(() => tab.component(), false)
const gapInput = findAll(gapTree, 'input').find(node => node.props && node.props.type === 'number' && node.props.max === 3600)
if (!gapInput) throw new Error('notify gap input not found')
const gapBefore = gapInput.props.value
gapInput.props.onChange({ target: { value: '' } })
const clearedTree = render(() => tab.component(), false)
const clearedInput = findAll(clearedTree, 'input').find(node => node.props && node.props.type === 'number' && node.props.max === 3600)
const saveButton = find(clearedTree, 'button', '保存')
console.log('gap before:', JSON.stringify(gapBefore), '| after clearing:', JSON.stringify(clearedInput.props.value), '| save enabled:', saveButton ? !saveButton.props.disabled : false)
if (gapBefore !== '45') throw new Error('gap should start at 45')
if (clearedInput.props.value !== '') throw new Error('cleared gap must stay empty, not reset to 45')
if (!saveButton || saveButton.props.disabled) throw new Error('clearing the gap must count as a change')

// OCR / ASR 是两个开关，关掉后细节卡片收起。
accepted = { ...accepted, ocrEngine: 'rapidocr', asrEngine: '' }
for (const listener of listeners) listener()
const cardsTree = render(() => tab.component(), false)
const ocrLabel = findAll(cardsTree, 'label').find(node => collectText(node).includes('读取画面文字'))
const asrLabel = findAll(cardsTree, 'label').find(node => collectText(node).includes('把语音转成文字'))
if (!ocrLabel || !asrLabel) throw new Error('OCR/ASR toggles missing')
const ocrBox = findAll(ocrLabel, 'input')[0]
const asrBox = findAll(asrLabel, 'input')[0]
console.log('ocr on:', ocrBox.props.checked, '| ocr card:', collectText(cardsTree).includes('识别引擎'), '| asr card:', collectText(cardsTree).includes('转写引擎'))
if (ocrBox.props.checked !== true) throw new Error('OCR should start enabled')
if (!collectText(cardsTree).includes('识别引擎')) throw new Error('OCR card should show while on')
if (collectText(cardsTree).includes('转写引擎')) throw new Error('ASR card should hide while off')

ocrBox.props.onChange({ target: { checked: false } })
const ocrOffTree = render(() => tab.component(), false)
asrBox.props.onChange({ target: { checked: true } })
const asrOnTree = render(() => tab.component(), false)
console.log('ocr off -> card gone:', !collectText(ocrOffTree).includes('识别引擎'), '| asr on -> card:', collectText(asrOnTree).includes('转写引擎'))
if (collectText(ocrOffTree).includes('识别引擎')) throw new Error('OCR card should collapse when off')
if (!collectText(asrOnTree).includes('转写引擎')) throw new Error('ASR card should appear when on')
const asrQualityText = collectText(asrOnTree).join('')
if (!asrQualityText.includes('当前视频独立热词') || !asrQualityText.includes('转写置信度')) throw new Error('ASR quality controls missing')

// 吐槽指令：宠物后端起用后才有这一组；开吐槽模式、再开自定义，指令框才出现。
accepted = { ...accepted, petBackend: 'dsh-pet', banterMode: 'lines', useCustomBanterPrompt: false }
for (const listener of listeners) listener()
const banterTree = render(() => tab.component(), false)
const hasBanterToggle = collectText(banterTree).includes('使用自定义指令')
const isBanterEditor = (node) => node.props.readOnly !== true
const banterBoxHidden = findAll(banterTree, 'textarea').filter(isBanterEditor).length === 0
accepted = { ...accepted, useCustomBanterPrompt: true }
for (const listener of listeners) listener()
const banterCustomTree = render(() => tab.component(), false)
const banterBoxShown = findAll(banterCustomTree, 'textarea').filter(isBanterEditor).length
console.log('banter toggle:', hasBanterToggle, '| textarea off:', banterBoxHidden, '| textarea on:', banterBoxShown)
if (!hasBanterToggle) throw new Error('banter custom-prompt toggle missing')
if (!banterBoxHidden || banterBoxShown !== 1) throw new Error('custom banter prompt gating failed')

// 触发节奏：有戏才说时才出现门槛输入框。
const rhythmTree = render(() => tab.component(), false)
const rhythmText = (node) => collectText(node).some(t => typeof t === 'string' && t.includes('攒够就说'))
const rhythmSelect = findAll(rhythmTree, 'select').find(rhythmText)
if (!rhythmSelect) throw new Error('banter rhythm select missing')
const isScoreInput = (node) => Boolean(node.props) && node.props.type === 'number' && node.props.min === 20 && node.props.max === 100
console.log('DEBUG', JSON.stringify(findAll(rhythmTree, 'input').filter(isScoreInput).map((n) => ({ v: n.props.value, l: n.props['aria-label'], min: n.props.min, max: n.props.max }))))
const noScoreInput = findAll(rhythmTree, 'input').every(node => !isScoreInput(node))
rhythmSelect.props.onChange({ target: { value: 'events' } })
const eventsTree = render(() => tab.component(), false)
const scoreInput = findAll(eventsTree, 'input').find(isScoreInput)
console.log('rhythm select:', !!rhythmSelect, '| score input off:', noScoreInput, '| on:', !!scoreInput)
if (!noScoreInput || !scoreInput) throw new Error('banter threshold gating failed')

// 记忆分组：打开文件夹的按钮只在记忆开着时出现。
accepted = { ...accepted, memoryEnabled: true }
for (const listener of listeners) listener()
const memoryCardTree = render(() => tab.component(), false)
const openButton = find(memoryCardTree, 'button', '打开当前空间')
const openRootButton = find(memoryCardTree, 'button', '打开记忆库')
if (!openRootButton) throw new Error('memory root button missing')
accepted = { ...accepted, memoryEnabled: false }
for (const listener of listeners) listener()
const memoryOffTree = render(() => tab.component(), false)
const openButtonOff = find(memoryOffTree, 'button', '打开当前空间')
console.log('open memory button:', !!openButton, '| hidden when off:', !openButtonOff)
if (!openButton) throw new Error('open-memory button missing')
if (openButtonOff) throw new Error('open-memory button should hide with memory off')

accepted = { ...accepted, petBackend: 'dsh-pet', banterMode: 'facts', hudRect: '0,0,800,180', banterShadow: true, trustAudioSource: false }
const factsTree = render(() => tab.component())
const factsLabels = collectText(factsTree)
if (!factsLabels.includes('HUD 区域') || !factsLabels.includes('影子验证') || !factsLabels.includes('使用此音源作为素材')) {
  throw new Error('fact-mode settings missing')
}
if (!findAll(factsTree, 'input').some((node) => node.props.value === '0,0,800,180')) throw new Error('HUD crop was not read back')
// 2026-12-07 新增的可调项必须真的出现在页面上，并且保存时写回 Host。
// 「节奏」只在按台词吐槽时出现，先切回该模式再断言。
accepted = { ...accepted, banterMode: 'lines', memoryEnabled: true }
for (const listener of listeners) listener()
const tuningTree = render(() => tab.component())
for (const label of ['长回复拆条', '节奏', '人物事实条数', '多通道（实验）', '局部突变也唤醒', '面积变化也唤醒', '场景区域', '图标替换', '小 VLM 描述']) {
  if (!textIncludes(tuningTree, label)) throw new Error('config page is missing: ' + label)
}
const visionToggle = findAll(tuningTree, 'label').find((node) => collectText(node).includes('启用小 VLM'))
if (!visionToggle) throw new Error('vision toggle missing')
findAll(visionToggle, 'input')[0].props.onChange({ target: { checked: true } })
const visionTree = render(() => tab.component(), false)
const visionSave = find(visionTree, 'button', '保存')
if (!visionSave || visionSave.props.disabled) throw new Error('enabling the VLM must count as a change')
const beforeVisionSave = writes.length
await visionSave.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 10))
const visionOps = writes[beforeVisionSave] || []
console.log('tuning save ops:', JSON.stringify(visionOps.map((op) => [op.path[0], op.value])))
if (!visionOps.some((op) => op.path[0] === 'visionVlm' && op.value === true)) {
  throw new Error('vision toggle did not persist')
}
console.log('CLIENT TUNING OK')

console.log('CLIENT RENDER OK')

// ---------- 旧配置：缺省 windowCaptureBackend 就是 bitblt ----------
// 归一化只用于显示：旧配置切到「窗口区域」时不能凭空写出一个 backend 字段。
wgcFixture = { backend: 'wgc', available: false, code: 'helper_missing', reason: '未安装窗口采集组件' }
accepted = { captureMode: 'screen', windowTitle: '', processName: 'msedge', intervalMs: 1500, changeThreshold: 0.03 }
for (const listener of listeners) listener()
render(() => tab.component())
const legacyTree = render(() => tab.component(), false)
const legacyWindowButton = find(legacyTree, 'button', '窗口区域')
if (!legacyWindowButton || legacyWindowButton.props.disabled) throw new Error('window capture must be selectable from a legacy config')
legacyWindowButton.props.onClick()
const legacyChosenTree = render(() => tab.component(), false)
const legacySaveButton = find(legacyChosenTree, 'button', '保存')
await legacySaveButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 10))
const legacyOps = writes[writes.length - 1] || []
console.log('legacy -> window ops:', JSON.stringify(legacyOps.map((op) => [op.path[0], op.value])))
if (legacyOps.some((op) => op.path[0] === 'windowCaptureBackend')) {
  throw new Error('a legacy config must not write windowCaptureBackend just to select the existing window mode')
}
if (!legacyOps.some((op) => op.path[0] === 'captureMode' && op.value === 'window')) {
  throw new Error('selecting 窗口区域 from a legacy config must still write captureMode=window')
}

// ---------- 指定窗口（WGC）：门禁、回显与原子提交 ----------
// 组件可用时第三项才可点；选中它等于 captureMode=window + windowCaptureBackend=wgc，
// 两个字段必须在同一次保存里提交。
wgcFixture = { backend: 'wgc', available: true, code: 'available', reason: '' }
accepted = { captureMode: 'screen', windowTitle: '', processName: 'msedge', intervalMs: 1500, changeThreshold: 0.03 }
for (const listener of listeners) listener()
render(() => tab.component())
await new Promise((resolve) => setTimeout(resolve, 10))
const availableTree = render(() => tab.component(), false)
const readyWgc = find(availableTree, 'button', '指定窗口（WGC）')
const readyWindow = find(availableTree, 'button', '窗口区域')
console.log('wgc available:', readyWgc && readyWgc.props.disabled !== true,
  '| bitblt still selectable:', readyWindow && readyWindow.props.disabled !== true,
  '| no unavailable note:', !textIncludes(availableTree, '不可选'))
if (!readyWgc || readyWgc.props.disabled === true) throw new Error('WGC option must become selectable when the probe allows it')
if (!readyWindow || readyWindow.props.disabled === true) throw new Error('window capture lost its selectable state')
if (textIncludes(availableTree, '指定窗口（WGC）不可选')) throw new Error('available WGC still shows the unavailable note')

readyWgc.props.onClick()
const chosenTree = render(() => tab.component(), false)
const chosenWgc = find(chosenTree, 'button', '指定窗口（WGC）')
const chosenSelects = findAll(chosenTree, 'select')
console.log('wgc selected:', chosenWgc && chosenWgc.props['aria-checked'] === true,
  '| shared window pickers:', chosenSelects.length)
if (!chosenWgc || chosenWgc.props['aria-checked'] !== true) throw new Error('selecting WGC did not mark the radio')
if (chosenSelects.length < 2) throw new Error('WGC mode must keep the shared title/process pickers')

const wgcWritesBefore = writes.length
const chosenSave = find(chosenTree, 'button', '保存')
if (!chosenSave || chosenSave.props.disabled) throw new Error('choosing WGC must count as a change')
await chosenSave.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 10))
const wgcOps = writes[wgcWritesBefore] || []
console.log('wgc save ops:', JSON.stringify(wgcOps.map((op) => [op.path[0], op.value])))
const opFor = (key) => wgcOps.find((op) => op.path[0] === key)
if (writes.length !== wgcWritesBefore + 1) throw new Error('one radio click must be one atomic save')
if (!opFor('captureMode') || opFor('captureMode').value !== 'window') throw new Error('WGC choice must set captureMode=window')
if (!opFor('windowCaptureBackend') || opFor('windowCaptureBackend').value !== 'wgc') throw new Error('WGC choice must set windowCaptureBackend=wgc')

// 保存成功后的刷新：不重新挂载也要回到「已保存、无未保存修改」，第三项仍是选中态。
const afterSaveTree = render(() => tab.component(), false)
const afterSaveWgc = find(afterSaveTree, 'button', '指定窗口（WGC）')
const afterSaveButton = find(afterSaveTree, 'button', '保存')
console.log('after save selected:', afterSaveWgc && afterSaveWgc.props['aria-checked'] === true,
  '| save idle:', afterSaveButton && afterSaveButton.props.disabled === true)
if (!afterSaveWgc || afterSaveWgc.props['aria-checked'] !== true) throw new Error('saved WGC choice is not reflected after save')
if (!afterSaveButton || afterSaveButton.props.disabled !== true) throw new Error('save did not clear the dirty state')

// 重新加载：两字段都要回显成第三项，且页面不应因此变脏。
accepted = { ...accepted, captureMode: 'window', windowCaptureBackend: 'wgc' }
for (const listener of listeners) listener()
const echoedTree = render(() => tab.component())
const echoedWgc = find(echoedTree, 'button', '指定窗口（WGC）')
const echoedSave = find(echoedTree, 'button', '保存')
console.log('echoed wgc selected:', echoedWgc && echoedWgc.props['aria-checked'] === true,
  '| save idle:', echoedSave && echoedSave.props.disabled === true)
if (!echoedWgc || echoedWgc.props['aria-checked'] !== true) throw new Error('stored WGC pair must load back as the third choice')
if (!echoedSave || echoedSave.props.disabled !== true) throw new Error('a stored WGC pair must not look dirty')

// 切回「窗口区域」只改后端、不动 captureMode 的语义：提交 backend=bitblt。
const backWindow = find(echoedTree, 'button', '窗口区域')
backWindow.props.onClick()
const backTree = render(() => tab.component(), false)
const backSave = find(backTree, 'button', '保存')
const backBefore = writes.length
await backSave.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 10))
const backOps = writes[backBefore] || []
console.log('back to bitblt ops:', JSON.stringify(backOps.map((op) => [op.path[0], op.value])))
if (!backOps.some((op) => op.path[0] === 'windowCaptureBackend' && op.value === 'bitblt')) {
  throw new Error('switching back to window capture must write backend=bitblt')
}
if (backOps.some((op) => op.path[0] === 'captureMode')) throw new Error('switching backend alone must not rewrite captureMode')

// ---------- 桌宠后端：四选一 + 独立桌宠 ----------
// 旧配置默认 off；切换到独立桌宠后出现端口/令牌、连接状态与用户主动触发的测试气泡。
wgcFixture = { backend: 'wgc', available: false, code: 'helper_missing', reason: '未安装窗口采集组件' }
accepted = { captureMode: 'screen', windowTitle: '', processName: 'msedge', petBackend: 'off' }
for (const listener of listeners) listener()
render(() => tab.component())
const petTree = render(() => tab.component(), false)
const petSelect = findAll(petTree, 'select').find((node) => collectText(node).includes('独立桌宠（standalone-pet）'))
if (!petSelect) throw new Error('standalone pet backend option missing')
const petOptionValues = (petSelect.children || [])
  .filter((child) => child && child.tag === 'option')
  .map((option) => option.props.value)
console.log('pet backend options:', petOptionValues.join(','))
if (petOptionValues.join(',') !== 'off,dsh-pet,webhook,standalone') throw new Error('four-way pet backend mismatch')
if (findAll(petTree, 'input').some((node) => node.props && node.props.type === 'password')) {
  throw new Error('standalone fields must stay hidden while the backend is off')
}

petSelect.props.onChange({ target: { value: 'standalone' } })
const standaloneTree = render(() => tab.component(), false)
const portField = findAll(standaloneTree, 'input').find((node) => node.props && node.props.type === 'number' && node.props.value === '17890')
const tokenField = findAll(standaloneTree, 'input').find((node) => node.props && node.props.type === 'password')
console.log('standalone fields:', !!portField, '| token:', !!tokenField, '| panel:', textIncludes(standaloneTree, '连接状态：'))
if (!portField || !tokenField || !textIncludes(standaloneTree, '连接状态：')) throw new Error('standalone settings/panel missing')

await new Promise((resolve) => setTimeout(resolve, 20))
const statusTree = render(() => tab.component(), false)
console.log('pet status connected:', textIncludes(statusTree, '连接状态：已连接'), '| token source:', textIncludes(statusTree, '令牌：应用配置'))
if (!textIncludes(statusTree, '连接状态：已连接')) throw new Error('standalone connected state not rendered')
if (!textIncludes(statusTree, '令牌：应用配置')) throw new Error('standalone token source not rendered')
const testButton = find(statusTree, 'button', '测试气泡')
if (!testButton) throw new Error('test bubble button missing')
testButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
const testedTree = render(() => tab.component(), false)
console.log('test bubble calls:', petTestCalls, '| shown:', textIncludes(testedTree, '已显示'))
if (petTestCalls !== 1) throw new Error('test bubble did not call the host route once')
if (!textIncludes(testedTree, '已显示')) throw new Error('test bubble result not rendered')

const standaloneSave = find(testedTree, 'button', '保存')
if (!standaloneSave || standaloneSave.props.disabled) throw new Error('standalone choice must count as a change')
const beforeStandaloneSave = writes.length
await standaloneSave.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
const petOps = writes[beforeStandaloneSave] || []
console.log('standalone save ops:', JSON.stringify(petOps.map((op) => [op.path[0], op.value])))
if (!petOps.some((op) => op.path[0] === 'petBackend' && op.value === 'standalone')) {
  throw new Error('standalone backend not persisted')
}
if (petOps.some((op) => op.path[0] === 'standalonePort' || op.path[0] === 'standaloneToken')) {
  throw new Error('default standalone fields must not be written by switching the backend')
}
console.log('CLIENT STANDALONE RENDER OK')
