/**
 * Headless test of the client config page: a tiny React runtime with real hooks,
 * enough to mount the page, assert the rendered controls, and click 保存 to see
 * the exact Host write operations. Run with ELECTRON_RUN_AS_NODE=1.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInThisContext } from 'node:vm'

// ---------- minimal React ----------
const mounted = new Map()
let visited
let pendingEffects = []
let scheduled = false
let activeHooks = null

function currentHooks() {
  if (!activeHooks) throw new Error('hook called outside a component')
  return activeHooks
}

const React = {
  createElement: (...args) => ({ args }),
  useRef(init) {
    const hooks = currentHooks()
    const index = hooks.index++
    if (!(index in hooks.slots)) hooks.slots[index] = { current: init }
    return hooks.slots[index]
  },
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
    if (changed) {
      if (prev?.cleanup) prev.cleanup()
      const slot = { deps }
      hooks.slots[index] = slot
      pendingEffects.push(() => { slot.cleanup = fn() })
    }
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

function unmount(path) {
  const hooks = mounted.get(path)
  for (const slot of Object.values(hooks.slots)) slot.cleanup?.()
  mounted.delete(path)
}

function walk(node, path) {
  if (Array.isArray(node)) return node.flatMap((child, index) => walk(child, `${path}/${index}`))
  if (node === null || node === undefined || typeof node !== 'object' || !node.args) return node
  const [tag, props, ...children] = node.args
  if (typeof tag === 'function') {
    // Categories replace component trees. Siblings must not reuse one another's state.
    const componentPath = `${path}/${tag.name}:${props?.key ?? ''}`
    visited.add(componentPath)
    if (!mounted.has(componentPath)) mounted.set(componentPath, { index: 0, slots: {} })
    const hooks = mounted.get(componentPath)
    hooks.index = 0
    const previous = activeHooks
    activeHooks = hooks
    let output
    try {
      output = tag({ ...(props || {}), children: children.length === 1 ? children[0] : children })
    } finally {
      activeHooks = previous
    }
    return walk(output, componentPath)
  }
  return { tag, props: props || {}, children: walk(children, `${path}/${tag}:${props?.key ?? ''}`) }
}

function render(factory, reset = true) {
  // Reset starts a new page. Keeping the mount exercises navigation on one draft.
  if (reset) {
    for (const path of mounted.keys()) unmount(path)
  }
  for (let pass = 0; pass < 20; pass += 1) {
    pendingEffects = []
    scheduled = false
    visited = new Set()
    const tree = walk(factory(), 'root')
    for (const path of mounted.keys()) if (!visited.has(path)) unmount(path)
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
  if (tree?.tag === 'style') return out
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
let audioDeviceFixture = {
  loopback: [{ index: 1, name: 'Speakers' }],
  input: [{ index: 7, name: 'Game Cable' }, { index: 8, name: 'Microphone' }],
  routing: { line: '游戏=关闭 · 桌面=loopback' },
}
let audioLevelFixture = { running: false }
const qwenKeyCalls = []
globalThis.fetch = async (url, options) => {
  const target = String(url)
  if (target.includes('/dsh-game-companion/audio-devices')) {
    return { ok: true, json: async () => audioDeviceFixture }
  }
  if (target.includes('/dsh-game-companion/audio-level')) {
    return { ok: true, json: async () => audioLevelFixture }
  }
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
  if (String(url).includes('/dsh-game-companion/qwen-key')) {
    const body = JSON.parse(String(options && options.body ? options.body : '{}'))
    qwenKeyCalls.push(body)
    return {
      ok: true,
      json: async () => ({
        ok: true,
        action: body.action,
        configured: body.action === 'save',
        source: body.action === 'save' ? 'file' : '',
        plaintextCleared: body.action === 'save',
      }),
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
let writable = true
const form = {
  getSnapshot: () => ({ status: 'ready', value: accepted, base: {}, user: {}, revision: 7, writable }),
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
const categories = ['常用设置', '画面与字幕', '动作描述（实验）', '声音与转写', '提醒', '桌宠', '记忆与回看', '恐怖解谜', '环境自检']
const tabTree = () => render(() => tab.component(), false)

function button(page, label) {
  const node = findAll(page, 'button').find((item) => collectText(item).includes(label))
  assert.ok(node, `missing button ${label}`)
  return node
}

function openCategory(label, page = tabTree()) {
  button(page, label).props.onClick()
  const next = tabTree()
  assert.equal(button(next, label).props['aria-current'], 'page', `active category ${label}`)
  return next
}

function namedElement(tree, tag, label) {
  const node = findAll(tree, tag).find((item) => item.props['aria-label'] === label)
  assert.ok(node, `missing ${tag} with accessible name ${label}`)
  return node
}

function regionGroup(page, label) {
  const group = namedElement(page, 'div', label)
  assert.equal(group.props.role, 'group')
  return group
}

function openRegion(page, label) {
  const open = button(regionGroup(page, label), '编辑区域')
  assert.ok(!open.props.disabled, `${label} should open for editing`)
  open.props.onClick()
  return regionGroup(tabTree(), label)
}

function regionCoordinates(group, unit) {
  return ['左边距', '上边距', '宽度', '高度'].map((name) => {
    const field = namedElement(group, 'input', `${name}（${unit}）`)
    assert.equal(field.props.type, 'number')
    assert.notEqual(String(field.props.value), '', `${name} should have a value`)
    return Number(field.props.value)
  })
}

function dragRegion(group, start, end) {
  const board = regionGroup(group, '区域画板')
  const currentTarget = {
    getBoundingClientRect: () => ({ left: 40, top: 30, width: 400, height: 200 }),
    setPointerCapture() {},
    releasePointerCapture() {},
  }
  const pointer = ([clientX, clientY]) => ({ currentTarget, clientX, clientY, pointerId: 1, button: 0, preventDefault() {} })
  board.props.onPointerDown(pointer(start))
  board.props.onPointerMove(pointer(end))
  board.props.onPointerUp(pointer(end))
}

function checkbox(page, label) {
  const control = findAll(page, 'label').filter((item) => collectText(item).includes(label))
    .flatMap((item) => findAll(item, 'input')).find((item) => item.props.type === 'checkbox')
  assert.ok(control, `missing checkbox ${label}`)
  return control
}

const tree = render(() => tab.component())
assert.ok(collectText(tree).includes('肥鱼实况'))
assert.ok(collectText(tree).includes('全屏'))
button(tree, '更改来源')
assert.equal(find(tree, 'button', '窗口区域'), null)

// Row-config entry point renders the same fields from the host-supplied form.
const rowReg = registrations.find(r => r.options.name === 'plugins.row.config')
const rowTree = render(() => rowReg.component({ view: 'page', form: { state: form.getSnapshot(), mutate: (ops) => form.mutate(ops) } }))
button(rowTree, '保存')

// Settings section entry point renders too.
const settingsReg = registrations.find(r => r.options.name === 'settings.section')
const settingsTree = render(() => settingsReg.component({}))
assert.ok(collectText(settingsTree).includes('肥鱼实况'))
for (const page of [tree, rowTree, settingsTree]) {
  for (const name of categories) button(page, name)
  assert.equal(button(page, '常用设置').props['aria-current'], 'page')
  assert.ok(findAll(page, 'input').some((item) => item.props.type === 'search'))
  button(page, '撤销修改')
  checkbox(page, '读取画面文字')
  checkbox(page, '画面变化时唤醒我')
}

// Continue on a single mounted Plugins tab after inspecting the other entry points.
render(() => tab.component())
// The target list arrives asynchronously; pump once more after it resolves and
// assert the dropdowns actually offer the open windows. Window pickers only
// render in window mode now, so switch modes first.
await new Promise((resolve) => setTimeout(resolve, 10))
button(tabTree(), '更改来源').props.onClick()
const loadedTree = tabTree()
assert.equal(button(loadedTree, '画面与字幕').props['aria-current'], 'page')
for (const label of ['全屏', '窗口区域', '指定窗口（WGC）']) button(loadedTree, label)
const screenModeSelects = findAll(loadedTree, 'select').length
const modeButton = find(loadedTree, 'button', '窗口区域')
if (!modeButton) throw new Error('mode switch button not found')
modeButton.props.onClick()
const windowTree = render(() => tab.component(), false)
const selects = findAll(windowTree, 'select')
const optionLabels = selects.flatMap(select => (select.children || []).filter(child => child && child.tag === 'option').map(option => (option.children || [])[0]))
assert.ok(selects.length >= screenModeSelects + 2, 'window mode adds title and process pickers')
assert.ok(optionLabels.includes('Rusty Lake: Roots'))
assert.ok(selects.some((select) => select.children.some((option) => option?.props?.value === 'The Room \\(2020\\)')))
const processPresent = optionLabels.some(label => typeof label === 'string' && label.startsWith('RustyLake.exe'))
console.log('process option present:', processPresent)
if (!processPresent) throw new Error('process option missing or not prefixed with its exe name')
button(windowTree, '刷新窗口')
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
const retentionCustomTree = openCategory('记忆与回看')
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
if (!customShowsNumbers || !tierHidesNumbers || !tierShowsSummary || !backToCustom) throw new Error('retention tier gating failed')

// Use a field from each panel to distinguish mounted controls from persistent navigation.
const panelFields = {
  '画面与字幕': '采样间隔（毫秒）', '声音与转写': '把语音转成文字', '动作描述（实验）': '动作描述总开关',
  '提醒': '复用专用盯屏对话', '桌宠': '显示在哪',
  '记忆与回看': '启用语义去重与召回', '恐怖解谜': '开启恐怖解谜扩展', '环境自检': '开始检测',
}
for (const category of categories) {
  const panel = openCategory(category)
  for (const [owner, label] of Object.entries(panelFields)) {
    assert.equal(collectText(panel).includes(label), owner === category, `${category} mounting ${label}`)
  }
}

// 唤醒提示词预设：预览框显示 Host 现算的指令，自定义才出现可编辑框。
accepted = {
  ...accepted,
  autoNotify: true,
  wakePromptPreset: 'buddy',
  useCustomWakePrompt: false,
}
for (const listener of listeners) listener()
button(openCategory('常用设置'), '全部提醒设置 →').props.onClick()
assert.equal(button(tabTree(), '提醒').props['aria-current'], 'page')
await new Promise((resolve) => setTimeout(resolve, 10))
const wakeTree = tabTree()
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
button(tabTree(), '解说员').props.onClick()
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
const legacyWakeTree = openCategory('提醒', render(() => tab.component()))
const legacyEditor = findAll(legacyWakeTree, 'textarea').find(node => node.props && node.props.readOnly !== true)
if (!legacyEditor) throw new Error('legacy custom wake prompt migration failed')

// 最短提醒间隔：清空后不能被自动填回 45，空 = 0。
accepted = { ...accepted, autoNotify: true, notifyMinGapMs: 45000, useCustomWakePrompt: false }
for (const listener of listeners) listener()
const gapTree = openCategory('常用设置')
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
const pictureTree = openCategory('画面与字幕')
const ocrBox = checkbox(pictureTree, '读取画面文字')
if (ocrBox.props.checked !== true) throw new Error('OCR should start enabled')
if (!collectText(pictureTree).includes('识别引擎')) throw new Error('OCR card should show while on')
ocrBox.props.onChange({ target: { checked: false } })
const ocrOffTree = tabTree()
const audioTree = openCategory('声音与转写')
const asrBox = checkbox(audioTree, '把语音转成文字')
assert.equal(asrBox.props.checked, false)
if (collectText(audioTree).includes('转写引擎')) throw new Error('ASR card should hide while off')
asrBox.props.onChange({ target: { checked: true } })
const asrOnTree = render(() => tab.component(), false)
console.log('ocr off -> card gone:', !collectText(ocrOffTree).includes('识别引擎'), '| asr on -> card:', collectText(asrOnTree).includes('转写引擎'))
if (collectText(ocrOffTree).includes('识别引擎')) throw new Error('OCR card should collapse when off')
if (!collectText(asrOnTree).includes('转写引擎')) throw new Error('ASR card should appear when on')
const asrQualityText = collectText(asrOnTree).join('')
if (!asrQualityText.includes('当前视频独立热词') || !asrQualityText.includes('转写置信度')) throw new Error('ASR quality controls missing')

// 读取范围开关组：默认字幕条带；全域/变化区域才显示去重，变化区域才有补扫间隔。
accepted = { ...accepted, ocrEngine: 'rapidocr' }
for (const listener of listeners) listener()
const rangeTree = openCategory('画面与字幕', render(() => tab.component()))
checkbox(rangeTree, '读取画面文字').props.onChange({ target: { checked: true } })
const frameBandTree = render(() => tab.component(), false)
const readRange = findAll(frameBandTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
if (!readRange) throw new Error('OCR read-range select missing')
if (readRange.props.value !== 'band') throw new Error('read range must default to the subtitle band')
if (!textIncludes(frameBandTree, '游戏画面全域') || !textIncludes(frameBandTree, '变化区域（省算力）')) throw new Error('read-range options missing')
if (!textIncludes(frameBandTree, '一次读几帧')) throw new Error('band mode keeps the batch rows')
readRange.props.onChange({ target: { value: 'change' } })
const frameChangeTree = render(() => tab.component(), false)
if (!textIncludes(frameChangeTree, '补扫间隔（秒）')) throw new Error('change mode must offer the sweep interval')
if (!textIncludes(frameChangeTree, '按文字和位置去重')) throw new Error('frame modes must offer position de-duplication')
if (textIncludes(frameChangeTree, '一次读几帧') || textIncludes(frameChangeTree, '对话带缓冲')) throw new Error('band batch rows must hide in frame modes')
const changeRange = findAll(frameChangeTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
changeRange.props.onChange({ target: { value: 'full' } })
const frameFullTree = render(() => tab.component(), false)
if (textIncludes(frameFullTree, '补扫间隔（秒）')) throw new Error('sweep interval is change-only')
if (!textIncludes(frameFullTree, '按文字和位置去重')) throw new Error('full mode must offer position de-duplication')
const fullRange = findAll(frameFullTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
fullRange.props.onChange({ target: { value: 'band' } })
render(() => tab.component(), false)
console.log('CLIENT OCR READ RANGE OK')

// 整帧上云：只有「游戏画面全域 + DeepSeek Flash」才出现同意开关，默认关；
// 变化区域走云端会提示退回；撤销同意后回到字幕条带。
accepted = { ...accepted, ocrEngine: 'deepseek-flash' }
for (const listener of listeners) listener()
const cloudRangeTree = openCategory('画面与字幕', render(() => tab.component()))
const cloudRange = findAll(cloudRangeTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
cloudRange.props.onChange({ target: { value: 'full' } })
const cloudFullTree = render(() => tab.component(), false)
if (!textIncludes(cloudFullTree, '允许整帧上云')) throw new Error('cloud full mode must offer the whole-frame consent switch')
const consentBox = checkbox(cloudFullTree, '允许整帧上云（DeepSeek Flash）')
if (consentBox.props.checked !== false) throw new Error('whole-frame upload must be opt-in')
if (!textIncludes(cloudFullTree, '需要先勾选下方的「允许整帧上云」')) throw new Error('a consent reminder is shown while the switch is off')
consentBox.props.onChange({ target: { checked: true } })
const cloudConsentTree = render(() => tab.component(), false)
if (!textIncludes(cloudConsentTree, '每 10 分钟整帧上云次数')) throw new Error('the cloud budget row appears once consent is on')
const quotaInput = findAll(cloudConsentTree, 'input').find(node => node.props && node.props.type === 'number' && node.props.max === 60 && node.props.value === '6')
if (!quotaInput) throw new Error('the cloud budget defaults to 6')
const consentOff = checkbox(cloudConsentTree, '允许整帧上云（DeepSeek Flash）')
consentOff.props.onChange({ target: { checked: false } })
const cloudChangeTree = (() => {
  const tree = openCategory('画面与字幕', render(() => tab.component()))
  const select = findAll(tree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
  select.props.onChange({ target: { value: 'change' } })
  return render(() => tab.component(), false)
})()
if (!textIncludes(cloudChangeTree, '变化区域需要本地 RapidOCR')) throw new Error('change mode must explain the cloud engine is unsupported')
const backRange = findAll(cloudChangeTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
backRange.props.onChange({ target: { value: 'band' } })
accepted = { ...accepted, ocrEngine: 'rapidocr' }
for (const listener of listeners) listener()
openCategory('画面与字幕', render(() => tab.component()))
console.log('CLIENT OCR CLOUD CONSENT OK')

// 本地小米 OCR：游戏画面全域可用（画面不出本机，无需上云同意），但慢且只作上下文；
// 变化区域仍提示需要本地 RapidOCR。
accepted = { ...accepted, ocrEngine: 'xiaomi-ocr' }
for (const listener of listeners) listener()
const xiaomiRangeTree = openCategory('画面与字幕', render(() => tab.component()))
const xiaomiRange = findAll(xiaomiRangeTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
xiaomiRange.props.onChange({ target: { value: 'full' } })
const xiaomiFullTree = render(() => tab.component(), false)
if (!textIncludes(xiaomiFullTree, '本地小米 OCR 整帧：画面不出本机')) throw new Error('Xiaomi full mode must explain the local/slow trade-off')
if (textIncludes(xiaomiFullTree, '该模式需要本地 RapidOCR')) throw new Error('Xiaomi full mode must not be presented as unsupported')
const xiaomiRangeAgain = findAll(xiaomiFullTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
xiaomiRangeAgain.props.onChange({ target: { value: 'change' } })
const xiaomiChangeTree = render(() => tab.component(), false)
if (!textIncludes(xiaomiChangeTree, '变化区域需要本地 RapidOCR')) throw new Error('Xiaomi change mode must explain the fallback')
const xiaomiBack = findAll(xiaomiChangeTree, 'select').find(node => node.props && node.props['aria-label'] === '读取范围')
xiaomiBack.props.onChange({ target: { value: 'band' } })
accepted = { ...accepted, ocrEngine: 'rapidocr' }
for (const listener of listeners) listener()
openCategory('画面与字幕', render(() => tab.component()))
console.log('CLIENT OCR XIAOMI FULL OK')

// 千问云 ASR：地址/模型走插件配置；API Key 直接 POST 给 Host 存进 DSH 凭据库，
// 不进入普通保存的草稿；热词以即时热词发送；语言交给云端自动检测。
accepted = {
  ...accepted,
  asrEngine: 'qwen-cloud',
  asrQwenCloudKeySet: true,
  asrQwenCloudKeyStored: true,
  asrQwenCloudKeySource: 'credential',
  asrQwenCloudKeyRef: 'DASHSCOPE_API_KEY',
}
for (const listener of listeners) listener()
const qwenCloudTree = openCategory('声音与转写', render(() => tab.component()))
if (!textIncludes(qwenCloudTree, '千问云 ASR')) throw new Error('Qwen cloud ASR option missing')
if (!textIncludes(qwenCloudTree, 'API 地址（千问云）')) throw new Error('Qwen cloud base URL row missing')
if (!textIncludes(qwenCloudTree, 'API Key（千问云）')) throw new Error('Qwen cloud API-key row missing')
if (!textIncludes(qwenCloudTree, '模型（千问云）')) throw new Error('Qwen cloud model row missing')
if (!textIncludes(qwenCloudTree, '热词')) throw new Error('the hotword row must stay available for the cloud engine')
if (textIncludes(qwenCloudTree, 'dsh-speech 只认 auto')) throw new Error('the language row must be hidden for the cloud engine')
if (!textIncludes(qwenCloudTree, '当前来源：DSH 凭据库')) throw new Error('a stored key must say where it lives')
const qwenKeyInput = findAll(qwenCloudTree, 'input').find(node => node.props && node.props.type === 'password')
if (!qwenKeyInput) throw new Error('the Qwen API key must be a password field')
if (qwenKeyInput.props.placeholder !== '已保存在 DSH 凭据库；粘贴新 Key 可替换') throw new Error('a stored key must show the replace hint')
const qwenBase = findAll(qwenCloudTree, 'input').find(node => node.props && node.props.value === 'https://maas.qianwenaiapi.com/api/v1')
if (!qwenBase) throw new Error('Qwen cloud base URL must default to the 千问AI平台 MaaS host')

// 保存到凭据库：只发 POST，不产生普通配置写入。
qwenKeyInput.props.onChange({ target: { value: 'sk-new-test-key' } })
const qwenTypedTree = render(() => tab.component(), false)
const saveKeyButton = find(qwenTypedTree, 'button', '保存到 DSH 凭据库')
if (!saveKeyButton) throw new Error('the API-key row must offer a credential-store save button')
await saveKeyButton.props.onClick()
if (qwenKeyCalls.at(-1).action !== 'save' || qwenKeyCalls.at(-1).key !== 'sk-new-test-key') throw new Error('the key must be posted to the credential route')
if (!textIncludes(render(() => tab.component(), false), '当前来源：DSH 凭据库')) throw new Error('the saved key must report the credential store')
if (writes.some(ops => JSON.stringify(ops).includes('sk-new-test-key'))) throw new Error('the key must never enter a normal config write')

// 清除已保存 Key：走同一个凭据路由的 clear 动作。
const qwenStoredTree = render(() => tab.component(), false)
const clearKeyButton = find(qwenStoredTree, 'button', '清除已保存 Key')
if (!clearKeyButton) throw new Error('a stored key must offer a clear button')
await clearKeyButton.props.onClick()
if (qwenKeyCalls.at(-1).action !== 'clear') throw new Error('clear must call the credential route')
if (!textIncludes(render(() => tab.component(), false), '当前未配置 Key')) throw new Error('cleared key must say it is unconfigured')

accepted = { ...accepted, asrEngine: '', asrQwenCloudKeySet: false, asrQwenCloudKeyStored: false, asrQwenCloudKeySource: '' }
for (const listener of listeners) listener()
openCategory('常用设置', render(() => tab.component()))
console.log('CLIENT QWEN CLOUD ASR OK')

// 吐槽指令：宠物后端起用后才有这一组；开吐槽模式、再开自定义，指令框才出现。
accepted = { ...accepted, petBackend: 'dsh-pet', banterMode: 'lines', useCustomBanterPrompt: false }
for (const listener of listeners) listener()
const banterTree = openCategory('桌宠')
const shadowLink = '全局影子运行已开启，吐槽只记录、不播报。前往提醒设置 →'
assert.ok(!textIncludes(banterTree, shadowLink))
const beforeShadow = writes.length
checkbox(openCategory('提醒'), '只记录，不发送').props.onChange({ target: { checked: true } })
button(openCategory('桌宠'), shadowLink).props.onClick()
assert.equal(button(tabTree(), '提醒').props['aria-current'], 'page')
assert.equal(checkbox(tabTree(), '只记录，不发送').props.checked, true)
assert.equal(writes.length, beforeShadow)
checkbox(tabTree(), '只记录，不发送').props.onChange({ target: { checked: false } })
openCategory('桌宠')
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
const isScoreInput = (node) => Boolean(node.props) && node.props['aria-label'] === '开腔门槛'
const noScoreInput = findAll(rhythmTree, 'input').every(node => !isScoreInput(node))
rhythmSelect.props.onChange({ target: { value: 'events' } })
const eventsTree = render(() => tab.component(), false)
const scoreInput = findAll(eventsTree, 'input').find(isScoreInput)
console.log('rhythm select:', !!rhythmSelect, '| score input off:', noScoreInput, '| on:', !!scoreInput)
if (!noScoreInput || !scoreInput) throw new Error('banter threshold gating failed')

// 记忆分组：打开文件夹的按钮只在记忆开着时出现。
accepted = { ...accepted, memoryEnabled: true }
for (const listener of listeners) listener()
const memoryCardTree = openCategory('记忆与回看')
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

accepted = { ...accepted, petBackend: 'dsh-pet', banterMode: 'facts', hudRect: '17,29,811,183', banterShadow: true, trustAudioSource: false }
const factsTree = openCategory('桌宠', render(() => tab.component()))
const factsLabels = collectText(factsTree)
assert.ok(factsLabels.includes('影子验证'))
const hudSummary = collectText(regionGroup(factsTree, 'HUD 区域')).join(' ')
assert.match(hudSummary, /811\s*px.*183\s*px/, 'stored pixel size is visible before opening the picker')
const hudEditor = openRegion(factsTree, 'HUD 区域')
assert.deepEqual(regionCoordinates(hudEditor, '像素'), [17, 29, 811, 183], 'open a legacy pixel crop')
namedElement(hudEditor, 'input', '宽度（像素）').props.onChange({ target: { value: '512' } })
button(regionGroup(tabTree(), 'HUD 区域'), '取消').props.onClick()
assert.match(collectText(regionGroup(tabTree(), 'HUD 区域')).join(' '), /811\s*px/)
assert.equal(button(tabTree(), '保存').props.disabled, true, 'cancelling a local crop edit keeps the draft clean')
const routeTree = openCategory('声音与转写')
assert.ok(collectText(routeTree).includes('音频通道'))
assert.ok(!collectText(routeTree).includes('使用此音源作为素材'))
// 2026-12-07 新增的可调项必须真的出现在页面上，并且保存时写回 Host。
// 「节奏」只在按台词吐槽时出现，先切回该模式再断言。
accepted = { ...accepted, banterMode: 'lines', memoryEnabled: true, autoNotify: true, textWakeEnabled: true }
for (const listener of listeners) listener()
render(() => tab.component())
for (const [category, labels] of Object.entries({
  // 唤醒密度的主旋钮（分数/间隔/条数/静默）必须能直接看到，不能只藏在高级项里。
  '桌宠': ['长回复拆条', '节奏'],
  '提醒': ['文本唤醒的节奏', '最低分（20–100）', '间隔（秒）', '每 10 分钟（条）', '画面唤醒后静默（秒）',
    '疑问（分）', '惊恐（分）', '自问自答（分）', '允许插队', '最小间隔（秒）', '这类事件的门槛（分）'],
  '记忆与回看': ['人物事实条数', '静默整理（实验）', '记忆整理（实验）'],
  '声音与转写': ['音频通道', '游戏音频', '桌面音频', '玩家麦克风', '音乐描述支路（实验）', '最短片段（字）', '相似度（0.5–1）'],
  '画面与字幕': ['局部突变也唤醒', '面积变化也唤醒', '小 VLM 描述'],
})) {
  const tuningTree = openCategory(category)
  for (const label of labels) assert.ok(textIncludes(tuningTree, label), `missing ${label} in ${category}`)
}
const visionToggle = findAll(tabTree(), 'label').find((node) => collectText(node).includes('启用小 VLM'))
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
// 动态热词：只在支持热词的转写引擎下出现，且保存时真的写回 Host。
accepted = { ...accepted, asrEngine: 'faster-whisper', dynamicHotwords: false }
for (const listener of listeners) listener()
render(() => tab.component())
const hotwordTree = openCategory('声音与转写')
assert.ok(textIncludes(hotwordTree, '动态热词'), 'dynamic hotword row missing with faster-whisper')
const dynamicToggle = findAll(tabTree(), 'label').find((node) => collectText(node).includes('允许模型自动追加本局热词'))
if (!dynamicToggle) throw new Error('dynamic hotword toggle missing')
findAll(dynamicToggle, 'input')[0].props.onChange({ target: { checked: true } })
const dynamicTree = render(() => tab.component(), false)
const dynamicSave = find(dynamicTree, 'button', '保存')
if (!dynamicSave || dynamicSave.props.disabled) throw new Error('enabling dynamic hotwords must count as a change')
const beforeDynamicSave = writes.length
await dynamicSave.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 10))
const dynamicOps = writes[beforeDynamicSave] || []
console.log('dynamic hotword save ops:', JSON.stringify(dynamicOps.map((op) => [op.path[0], op.value])))
if (!dynamicOps.some((op) => op.path[0] === 'dynamicHotwords' && op.value === true)) {
  throw new Error('dynamic hotword toggle did not persist')
}
console.log('CLIENT TUNING OK')

console.log('CLIENT RENDER OK')

// ---------- 旧配置：缺省 windowCaptureBackend 就是 bitblt ----------
// 归一化只用于显示：旧配置切到「窗口区域」时不能凭空写出一个 backend 字段。
wgcFixture = { backend: 'wgc', available: false, code: 'helper_missing', reason: '未安装窗口采集组件' }
accepted = { captureMode: 'screen', windowTitle: '', processName: 'msedge', intervalMs: 1500, changeThreshold: 0.03 }
for (const listener of listeners) listener()
render(() => tab.component())
const legacyTree = openCategory('画面与字幕')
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
const availableTree = openCategory('画面与字幕')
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
const commonSource = render(() => tab.component())
assert.ok(textIncludes(commonSource, '指定窗口（WGC） · msedge'))
for (const label of ['指定窗口（WGC）', '刷新窗口', '预览当前帧']) assert.equal(find(commonSource, 'button', label), null)
const echoedTree = openCategory('画面与字幕', commonSource)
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
const petTree = openCategory('桌宠')
const petSelect = findAll(petTree, 'select').find((node) => collectText(node).includes('独立桌宠（standalone-pet）'))
if (!petSelect) throw new Error('standalone pet backend option missing')
const petOptionValues = (petSelect.children || [])
  .filter((child) => child && child.tag === 'option')
  .map((option) => option.props.value)
console.log('pet backend options:', petOptionValues.join(','))
if (petOptionValues.join(',') !== 'off,dsh-pet,fish-withu,webhook,standalone') throw new Error('five-way pet backend mismatch')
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

// Search includes field-level matches while their parent switches are off.
accepted = { ocrEngine: 'rapidocr', asrEngine: '', petBackend: 'off', autoNotify: true, notifyMinGapMs: 45000 }
render(() => tab.component())
function searchFor(query) {
  const search = findAll(tabTree(), 'input').find((node) => node.props.type === 'search')
  assert.ok(search, 'settings search input')
  search.props.onChange({ target: { value: query } })
  return tabTree()
}
assert.equal(button(tabTree(), '保存').props.disabled, true, 'legacy profile starts with a clean draft')
const writesBeforeSearch = writes.length
assert.ok(textIncludes(button(searchFor('记忆整理'), '记忆整理（实验）'), '记忆与回看 / 后台整理'))
assert.ok(textIncludes(button(searchFor('实际发送的提示词'), '实际发送的提示词'), '提醒 / 回复风格 / 提示词预览'))
const petOff = openCategory('桌宠')
assert.deepEqual(findAll(petOff, 'h4').flatMap(node => collectText(node)), ['桌宠连接'])
const hotwordResults = searchFor('热词')
assert.notEqual(button(hotwordResults, '热词'), button(hotwordResults, '按视频保存热词'))
const tokenResults = searchFor('配对令牌')
const tokenResult = button(tokenResults, '配对令牌')
assert.ok(textIncludes(tokenResult, '桌宠') && textIncludes(tokenResult, '独立桌宠'))
tokenResult.props.onClick()
const tokenDestination = tabTree()
assert.equal(button(tokenDestination, '桌宠').props['aria-current'], 'page')
assert.ok(textIncludes(tokenDestination, '配对令牌'))
assert.ok(textIncludes(tokenDestination, '独立桌宠'))
assert.ok(findAll(tokenDestination, 'input').every((item) => item.props.type !== 'password'))
for (const query of ['无话不谈', '只播有料', '只发有料的', '严格动作标签', '加动作标签', '配合动作']) {
  const target = ['加动作标签', '配合动作'].includes(query) ? '加动作标签' : '自动播报模式'
  const result = button(searchFor(query), target)
  assert.ok(textIncludes(result, '桌宠 / 播报内容') && textIncludes(result, '选择一个桌宠后端。'))
  result.props.onClick()
  assert.ok(textIncludes(tabTree(), `${target} · 选择一个桌宠后端。`))
}
const samplingResults = searchFor('采样间隔')
button(samplingResults, '采样间隔（毫秒）').props.onClick()
assert.equal(button(tabTree(), '画面与字幕').props['aria-current'], 'page')
assert.ok(collectText(tabTree()).includes('采样间隔（毫秒）'))
assert.equal(writes.length, writesBeforeSearch)

// Edit through the common page, read the same fields in their full panels,
// and select a separate ASR engine. A third panel owns neither set of edits.
function gapSeconds(page) {
  const input = findAll(page, 'input').find((node) => node.props.type === 'number' && node.props.max === 3600)
  assert.ok(input, 'minimum notification interval')
  return input
}
function asrEngineSelect(page) {
  const select = findAll(page, 'select').find((node) => findAll(node, 'option').some((option) => option.props.value === 'dsh-speech'))
  assert.ok(select, 'ASR engine selection')
  return select
}
function editAcrossCategories() {
  const common = openCategory('常用设置')
  checkbox(common, '读取画面文字').props.onChange({ target: { checked: false } })
  gapSeconds(tabTree()).props.onChange({ target: { value: '12' } })
  assert.equal(checkbox(openCategory('画面与字幕'), '读取画面文字').props.checked, false)
  assert.equal(gapSeconds(openCategory('提醒')).props.value, '12')
  checkbox(openCategory('声音与转写'), '把语音转成文字').props.onChange({ target: { checked: true } })
  asrEngineSelect(tabTree()).props.onChange({ target: { value: 'dsh-speech' } })
  const other = openCategory('记忆与回看')
  assert.equal(button(other, '保存').props.disabled, false)
  assert.equal(button(other, '撤销修改').props.disabled, false)
  return other
}
const beforeDraft = writes.length
button(editAcrossCategories(), '撤销修改').props.onClick()
assert.equal(button(tabTree(), '保存').props.disabled, true)
assert.equal(checkbox(openCategory('画面与字幕'), '读取画面文字').props.checked, true)
assert.equal(gapSeconds(openCategory('常用设置')).props.value, '45')
assert.equal(checkbox(openCategory('声音与转写'), '把语音转成文字').props.checked, false)
assert.equal(writes.length, beforeDraft, 'navigation and undo must not submit edits')

await button(editAcrossCategories(), '保存').props.onClick()
assert.equal(writes.length, beforeDraft + 1, 'one Host mutation for all three edited fields')
assert.deepEqual([...writes[beforeDraft]].sort((a, b) => a.path[0].localeCompare(b.path[0])), [
  { op: 'set', path: ['asrEngine'], value: 'dsh-speech' },
  { op: 'set', path: ['notifyMinGapMs'], value: 12000 },
  { op: 'set', path: ['ocrEngine'], value: 'off' },
])
assert.equal(button(tabTree(), '撤销修改').props.disabled, true)
const reloaded = render(() => tab.component())
assert.equal(checkbox(reloaded, '读取画面文字').props.checked, false)
assert.equal(gapSeconds(reloaded).props.value, '12')
assert.equal(asrEngineSelect(openCategory('声音与转写')).props.value, 'dsh-speech')
assert.equal(button(tabTree(), '保存').props.disabled, true)
console.log('CLIENT FIELD SEARCH AND SHARED DRAFT OK')

function checkDelivery(page, marked) {
  assert.equal(collectText(page).includes('聊天回复也上桌宠'), marked)
  assert.equal(collectText(page).includes('把聊天回复也放到桌宠'), marked)
  const group = namedElement(page, 'div', '自动播报模式')
  assert.equal(group.props.role, 'radiogroup')
  assert.deepEqual(findAll(group, 'button').map(item => [collectText(item)[0], item.props.role, item.props['aria-checked']]), [
    ['无话不谈', 'radio', !marked], ['只播有料', 'radio', marked],
  ])
}
for (const [petBackend, petDelegateToPet, banterMode, visible] of [
  ['fish-withu', true, 'lines', false],
  ['fish-withu', false, 'lines', true],
  ['fish-withu', true, 'facts', true],
  ['dsh-pet', true, 'lines', true],
  ['webhook', true, 'lines', true],
  ['standalone', true, 'lines', true],
]) {
  accepted = { petBackend, petDelegateToPet, banterMode }
  render(() => tab.component())
  const text = collectText(openCategory('桌宠'))
  for (const label of ['显示时长（毫秒）', '气泡字数上限', '长回复拆条']) {
    assert.equal(text.includes(label), visible, `${petBackend}/${petDelegateToPet}/${banterMode}: ${label}`)
  }
  if (petBackend === 'fish-withu') assert.ok(text.includes('裁切与排队交给桌宠（鱼你一起）'))
}
const legacyFish = { petBackend: 'fish-withu', petOnlyMarked: false, fishWithURequireTag: true }
for (const [profile, marked] of [
  [{ petBackend: 'fish-withu' }, true],
  [{ ...legacyFish, fishWithURequireTag: false }, false],
  [{ ...legacyFish, petOnlyMarked: true, fishWithURequireTag: false }, true],
  [{ ...legacyFish, petOnlyMarked: true }, true],
  [{ ...legacyFish, petBackend: 'dsh-pet' }, false],
  [legacyFish, true],
]) {
  accepted = profile
  render(() => tab.component())
  const page = openCategory('桌宠')
  checkDelivery(page, marked)
  assert.equal(button(page, '保存').props.disabled, true)
  for (const old of ['严格动作标签', '只发有料的', '配合动作']) assert.ok(!collectText(page).includes(old))
}
const actionLabel = '让模型在句尾加动作标签'
const beforePetEdits = writes.length
button(tabTree(), '无话不谈').props.onClick()
checkDelivery(tabTree(), false)
assert.equal(checkbox(tabTree(), actionLabel).props.checked, true)
checkbox(tabTree(), actionLabel).props.onChange({ target: { checked: false } })
button(openCategory('提醒'), '撤销修改').props.onClick()
checkDelivery(openCategory('桌宠'), true)
assert.equal(checkbox(tabTree(), actionLabel).props.checked, true)
assert.equal(writes.length, beforePetEdits)

// Only an explicit mode choice retires a true legacy flag, even on reselect.
checkbox(tabTree(), actionLabel).props.onChange({ target: { checked: false } })
checkDelivery(tabTree(), true)
assert.equal(checkbox(tabTree(), '让鱼你一起按脚本演').props.checked, true)
assert.equal(checkbox(tabTree(), '把聊天回复也放到桌宠').props.checked, true)
await button(openCategory('提醒'), '保存').props.onClick()
assert.deepEqual(writes.slice(beforePetEdits), [[{ op: 'set', path: ['petAnimations'], value: false }]])
button(openCategory('桌宠'), '只播有料').props.onClick()
await button(openCategory('常用设置'), '保存').props.onClick()
assert.deepEqual(writes.slice(beforePetEdits + 1), [[
  { op: 'set', path: ['petOnlyMarked'], value: true },
  { op: 'set', path: ['fishWithURequireTag'], value: false },
]])
assert.equal(checkbox(openCategory('桌宠'), actionLabel).props.checked, false)
button(tabTree(), '无话不谈').props.onClick()
await button(openCategory('提醒'), '保存').props.onClick()
assert.deepEqual(writes.slice(beforePetEdits + 2), [[{ op: 'set', path: ['petOnlyMarked'], value: false }]])
render(() => tab.component())
checkDelivery(openCategory('桌宠'), false)
const chatToggle = '把聊天回复也放到桌宠'
const chatResult = button(searchFor('聊天回复也上桌宠'), '聊天回复也上桌宠')
assert.ok(textIncludes(chatResult, '「无话不谈」已包含聊天回复'))
chatResult.props.onClick()
assert.ok(textIncludes(tabTree(), '「无话不谈」已包含聊天回复'))
button(tabTree(), '只播有料').props.onClick()
checkbox(tabTree(), chatToggle).props.onChange({ target: { checked: false } })
await button(tabTree(), '保存').props.onClick()
button(tabTree(), '无话不谈').props.onClick()
checkDelivery(tabTree(), false)
await button(tabTree(), '保存').props.onClick()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['petOnlyMarked'], value: false }])
openCategory('桌宠', render(() => tab.component()))
button(tabTree(), '只播有料').props.onClick()
assert.equal(checkbox(tabTree(), chatToggle).props.checked, false)
console.log('CLIENT PET DELIVERY AND LEGACY DRAFT OK')

accepted = { captureMode: 'screen', changeThreshold: 0.03, petBackend: 'dsh-pet', banterMode: 'lines' }
render(() => tab.component())
const sensitivity = findAll(openCategory('画面与字幕'), 'input').find(node => node.props.min === 0.1 && node.props.max === 100)
assert.equal(sensitivity.props.value, '3')
sensitivity.props.onChange({ target: { value: '4.5' } })
checkbox(openCategory('桌宠'), '使用自定义指令').props.onChange({ target: { checked: true } })
assert.ok(collectText(tabTree()).includes('吐槽指令'))
await button(tabTree(), '保存').props.onClick()
assert.deepEqual(writes.at(-1), [
  { op: 'set', path: ['changeThreshold'], value: 0.045 },
  { op: 'set', path: ['useCustomBanterPrompt'], value: true },
])

// Existing scene rectangles stay on the Host after their editor is hidden.
const legacyRegions = JSON.stringify({
  hud: [0.05, 0, 0.5, 0.15],
  inventory: '0.1,0.5,0.25,0.4',
  map: { x: 0.7, y: 0.6, w: 0.2, h: 0.3 },
  extra: { name: '二周目' },
})
const legacyIconMap = '{"@key":"钥匙"}'
accepted = { gameMode: 'horror-puzzle', puzzleClueRegion: 'full', sceneRegions: legacyRegions, sceneIconMap: legacyIconMap, visionVlm: true, visionVlmModel: 'qwen3-vl:2b-instruct' }
render(() => tab.component())
const scenePage = openCategory('画面与字幕')
const hiddenLabels = ['场景区域', '状态栏', '物品栏', '地图', '图标替换']
for (const label of hiddenLabels) {
  assert.equal(collectText(scenePage).includes(label), false, `hidden scene editor label: ${label}`)
  const results = searchFor(label)
  assert.equal(findAll(results, 'button').some(item => collectText(item).includes(label)), false, `hidden search result: ${label}`)
}
button(searchFor('小 VLM 描述'), '小 VLM 描述')
assert.ok(textIncludes(scenePage, '本机 Ollama'))
assert.deepEqual(findAll(scenePage, 'datalist')[0].children.map(option => option.props.value), ['qwen3.5:0.8b', 'qwen3-vl:2b-instruct'])
assert.equal(button(tabTree(), '保存').props.disabled, true)

const clueLabel = '线索识别区域'
for (const [from, to, spec] of [['整帧', '字幕带', 'band'], ['字幕带', '整帧', 'full']]) {
  const before = writes.length
  const clue = openRegion(openCategory('恐怖解谜'), clueLabel)
  assert.equal(button(clue, from).props['aria-pressed'], true)
  button(clue, to).props.onClick()
  const chosen = regionGroup(tabTree(), clueLabel)
  assert.equal(button(chosen, to).props['aria-pressed'], true)
  assert.equal(button(tabTree(), '保存').props.disabled, true)
  button(chosen, '应用区域').props.onClick()
  assert.equal(writes.length, before)
  await button(openCategory('常用设置'), '保存').props.onClick()
  assert.deepEqual(writes.slice(before), [[{ op: 'set', path: ['puzzleClueRegion'], value: spec }]])
}

const clue = openRegion(openCategory('恐怖解谜'), clueLabel)
assert.equal(regionGroup(clue, '区域画板').props['aria-disabled'], true)
dragRegion(clue, [340, 180], [140, 80])
assert.equal(button(regionGroup(tabTree(), clueLabel), '整帧').props['aria-pressed'], true, 'pixel drag needs an image size')
const reference = namedElement(clue, 'input', '选择本地截图')
assert.equal(reference.props.type, 'file')
reference.props.onChange({ target: { files: [new Blob([], { type: 'image/png' })] } })
const image = find(regionGroup(tabTree(), clueLabel), 'img')
assert.ok(image, 'local reference image preview')
image.props.onLoad({ currentTarget: { naturalWidth: 1600, naturalHeight: 800 } })
const withReference = regionGroup(tabTree(), clueLabel)
assert.equal(regionGroup(withReference, '区域画板').props['aria-disabled'], false)
// The displayed 400×200 board is offset by (40,30) and scaled down fourfold.
dragRegion(withReference, [340, 180], [140, 80])
const drawnClue = regionGroup(tabTree(), clueLabel)
assert.deepEqual(regionCoordinates(drawnClue, '像素'), [400, 200, 800, 400])
const widthField = namedElement(drawnClue, 'input', '宽度（像素）')
widthField.props.onChange({ target: { value: '1201' } })
const overflow = regionGroup(tabTree(), clueLabel)
assert.equal(button(overflow, '应用区域').props.disabled, true, 'reject a rectangle one pixel beyond the source image')
assert.equal(button(tabTree(), '保存').props.disabled, true)
namedElement(overflow, 'input', '宽度（像素）').props.onChange({ target: { value: '1200' } })
const rightEdge = regionGroup(tabTree(), clueLabel)
assert.equal(button(rightEdge, '应用区域').props.disabled, false, 'allow a rectangle ending at the last column')
button(rightEdge, '应用区域').props.onClick()
const beforeClueSave = writes.length
await button(openCategory('画面与字幕'), '保存').props.onClick()
assert.deepEqual(writes.slice(beforeClueSave), [[{ op: 'set', path: ['puzzleClueRegion'], value: '400,200,1200,400' }]])
assert.equal(accepted.sceneRegions, legacyRegions, 'saving other settings preserves the legacy scene configuration')
assert.equal(accepted.sceneIconMap, legacyIconMap, 'saving other settings preserves the legacy icon map')

// A read-only Host snapshot must gate the region controls through the normal settings entry point.
accepted = { ...accepted, captureMode: 'window', processName: 'test.exe', petBackend: 'dsh-pet', banterMode: 'facts' }
writable = false
render(() => tab.component())
for (const [category, labels] of [
  ['画面与字幕', ['手动裁剪区域']],
  ['桌宠', ['HUD 区域']], ['恐怖解谜', [clueLabel]],
]) {
  const readOnly = openCategory(category)
  for (const label of labels) {
    assert.equal(button(regionGroup(readOnly, label), '编辑区域').props.disabled, true, `read-only ${label}`)
  }
}
writable = true

// A pasted image must use the same native-size conversion as a chosen file.
accepted = { captureMode: 'window', processName: 'game', captureRect: '80,40,320,160' }
render(() => tab.component())
const cropLabel = '手动裁剪区域'
const cropEditor = openRegion(openCategory('画面与字幕'), cropLabel)
const clipImage = new Blob([], { type: 'image/png' })
let pasteHandled = false
namedElement(cropEditor, 'dialog', cropLabel).props.onPaste({
  clipboardData: { items: [{ kind: 'file', type: clipImage.type, getAsFile: () => clipImage }] },
  preventDefault() { pasteHandled = true },
})
assert.equal(pasteHandled, true)
find(regionGroup(tabTree(), cropLabel), 'img').props.onLoad({ currentTarget: { naturalWidth: 800, naturalHeight: 400 } })
namedElement(regionGroup(tabTree(), cropLabel), 'select', '坐标单位').props.onChange({ target: { value: 'fraction' } })
assert.deepEqual(regionCoordinates(regionGroup(tabTree(), cropLabel), '比例'), [0.1, 0.1, 0.4, 0.4])
namedElement(regionGroup(tabTree(), cropLabel), 'dialog', cropLabel).props.onCancel({ preventDefault() {} })
assert.equal(button(tabTree(), '保存').props.disabled, true, 'cancel a converted crop without writing it')

// A manual preview must go through the settings page's real picker and save controls.
async function testWindowPreview() {
  const saved = {
    windowTitle: 'Rusty Lake: Roots', processName: 'RustyLake.exe', windowCaptureBackend: 'bitblt',
    captureRect: '160,80,480,240', autoVideoBox: false,
  }
  const draft = {
    ...saved, windowTitle: 'The Room \\(2020\\)', processName: 'TheRoom.exe', windowCaptureBackend: 'wgc',
    captureRect: '240,80,480,240', autoVideoBox: true,
  }
  const frame = {
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
    width: 1600, height: 800, title: 'Rusty Lake: Roots', processName: saved.processName, backend: 'bitblt',
    sampledAt: Date.UTC(2026, 11, 7, 12), crop: [160, 80, 480, 240], cropSource: 'manual',
  }
  const draftFrame = {
    ...frame, image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==',
    title: 'The Room (2020)', processName: draft.processName, backend: 'wgc',
    crop: [80, 160, 800, 400], cropSource: 'auto',
  }
  const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data })
  const requests = []
  const previewReplies = []
  let watchReply = response({ running: true })
  const mockFetch = globalThis.fetch
  const path = '/dsh-game-companion/window-preview'
  const watchPath = '/dsh-game-companion/watch-state'
  globalThis.fetch = async (url, options = {}) => {
    const pathname = new URL(url, 'http://test.invalid').pathname
    requests.push({ pathname, options })
    if (pathname === path) return new Promise(resolve => previewReplies.push(resolve))
    if (pathname === watchPath) return watchReply
    return mockFetch(url, options)
  }
  const nextTurn = () => new Promise(resolve => setImmediate(resolve))
  const previewImage = page => findAll(page, 'img').find(img => img.props.alt === '当前窗口预览')
  function assertNoFrame(page) {
    assert.equal(previewImage(page), undefined, 'a stale frame must disappear')
    assert.equal(find(page, 'button', '用此帧框选区域'), null, 'a stale frame must not be offered for cropping')
  }
  let clicks = 0
  function requestPreview(expected) {
    const action = button(tabTree(), '预览当前帧')
    assert.ok(!action.props.disabled)
    action.props.onClick()
    ++clicks
    const previewRequests = requests.filter(item => item.pathname === path)
    assert.equal(previewRequests.length, clicks, 'exactly one request per intentional preview click')
    const { options } = previewRequests.at(-1)
    assert.equal(options.method, 'POST')
    const headers = new Headers(options.headers)
    assert.equal(headers.get('X-FGC-Preview'), '1')
    assert.match(headers.get('Content-Type') || '', /^application\/json\b/i)
    assert.deepEqual(JSON.parse(options.body), expected)
    assert.equal(button(tabTree(), '正在取帧…').props.disabled, true)
    assertNoFrame(tabTree())
    return previewReplies.shift()
  }
  async function showPreview(expected, result) {
    requestPreview(expected)(response(result))
    await nextTurn()
    const page = tabTree()
    assert.equal(previewImage(page)?.props.src, result.image)
    const figure = find(page, 'figure')
    const caption = collectText(find(figure, 'figcaption')).join(' ')
    for (const field of [result.title, result.processName, result.backend.toUpperCase(),
      `${result.width} × ${result.height} px`, new Date(result.sampledAt).toLocaleTimeString()]) {
      assert.ok(caption.toUpperCase().includes(field.toUpperCase()), `missing preview metadata ${field}`)
    }
    const overlay = findAll(figure, 'span').find(item => item.props.className === 'fgc-preview-crop')
    if (result.crop) {
      const expectedPercent = result.crop.map((value, i) => `${100 * value / (i % 2 ? result.height : result.width)}%`)
      assert.deepEqual(['left', 'top', 'width', 'height'].map(key => overlay?.props.style[key]), expectedPercent)
      assert.ok(caption.includes(result.cropSource === 'auto' ? '自动定位区域' : '手动裁剪区域'))
    } else {
      assert.equal(overlay, undefined, 'a full window has no crop overlay')
    }
    return page
  }
  function changePicker(label, value) {
    namedElement(tabTree(), 'select', label).props.onChange({ target: { value } })
    return tabTree()
  }
  function openFrameEditor() {
    button(tabTree(), '用此帧框选区域').props.onClick()
    const editor = namedElement(tabTree(), 'dialog', cropLabel)
    const reference = find(regionGroup(editor, '区域画板'), 'img')
    assert.equal(reference?.props.src, frame.image)
    // The PNG can be resized for transport. Decoding it must not replace the original window dimensions.
    reference.props.onLoad?.({ currentTarget: { naturalWidth: 1, naturalHeight: 1 } })
    return namedElement(tabTree(), 'dialog', cropLabel)
  }
  const writesBefore = writes.length
  try {
    accepted = { captureMode: 'window', ...saved }
    wgcFixture = { backend: 'wgc', available: true, code: 'available', reason: '' }
    render(() => tab.component())
    await nextTurn()
    const picture = openCategory('画面与字幕')
    const previewButton = button(picture, '预览当前帧')
    const refreshButton = button(picture, '刷新窗口')
    assert.ok(findAll(picture, 'div').some(node => node.children.includes(previewButton) && node.children.includes(refreshButton)),
      'the manual preview belongs next to the window refresh action')
    refreshButton.props.onClick()
    tabTree()
    await nextTurn()
    assert.equal(previewReplies.length, 0, 'opening settings and refreshing the target list must not capture')
    const actionStart = requests.length

    const shown = await showPreview(saved, frame)
    assert.ok(textIncludes(shown, '当前已保存的选择'))
    assert.equal(button(shown, '保存').props.disabled, true)
    assertNoFrame(changePicker('窗口标题', draft.windowTitle))

    assertNoFrame(changePicker('窗口标题', saved.windowTitle)) // Returning to a prior target still needs a fresh click.

    // Even a Host that ignores an aborted fetch can finish after a new target was chosen.
    const lateSavedFrame = requestPreview(saved)
    changePicker('窗口标题', draft.windowTitle)
    changePicker('进程名', draft.processName)
    button(tabTree(), '指定窗口（WGC）').props.onClick()
    button(tabTree(), '自动跟踪播放器').props.onClick()
    const draftCrop = openRegion(tabTree(), cropLabel)
    namedElement(draftCrop, 'input', '左边距（像素）').props.onChange({ target: { value: '240' } })
    button(regionGroup(tabTree(), cropLabel), '应用区域').props.onClick()
    const ready = await showPreview(draft, draftFrame)
    assert.ok(textIncludes(ready, '未保存的选择'))
    button(ready, '用此帧框选区域').props.onClick()
    const autoEditor = namedElement(tabTree(), 'dialog', cropLabel)
    assert.deepEqual(regionCoordinates(autoEditor, '比例'), [0.05, 0.2, 0.5, 0.5], 'the editor opens with the automatic box shown on the frame')
    button(autoEditor, '取消').props.onClick()
    lateSavedFrame(response(frame))
    await nextTurn()
    assert.equal(previewImage(tabTree())?.props.src, draftFrame.image, 'late result must not replace the new target')

    requestPreview(draft)(response({ error: '目标窗口已关闭' }, 404))
    await nextTurn()
    assertNoFrame(tabTree())
    assert.ok(textIncludes(tabTree(), '目标窗口已关闭'))
    button(tabTree(), '撤销修改').props.onClick()
    await showPreview(saved, frame)

    const editor = openFrameEditor()
    const chooseUnit = group => namedElement(group, 'select', '坐标单位')
    chooseUnit(editor).props.onChange({ target: { value: 'fraction' } })
    assert.deepEqual(regionCoordinates(namedElement(tabTree(), 'dialog', cropLabel), '比例'), [0.1, 0.1, 0.3, 0.3])
    button(namedElement(tabTree(), 'dialog', cropLabel), '取消').props.onClick()
    assert.equal(find(tabTree(), 'dialog'), null)
    assert.equal(button(tabTree(), '保存').props.disabled, true, 'cancelling leaves the saved configuration intact')
    const reopened = openFrameEditor()
    dragRegion(reopened, [140, 80], [340, 180])
    chooseUnit(namedElement(tabTree(), 'dialog', cropLabel)).props.onChange({ target: { value: 'pixels' } })
    const selection = namedElement(tabTree(), 'dialog', cropLabel)
    assert.deepEqual(regionCoordinates(selection, '像素'), [400, 200, 800, 400])
    button(selection, '应用区域').props.onClick()
    assert.equal(find(tabTree(), 'dialog'), null)
    assert.equal(button(tabTree(), '保存').props.disabled, false)
    assert.equal(writes.length, writesBefore, 'previewing, cancelling and applying only touch local state')
    assert.equal(accepted.captureRect, saved.captureRect)
    await button(tabTree(), '保存').props.onClick()
    const crop = '400,200,800,400'
    assert.deepEqual(writes.slice(writesBefore), [[{ op: 'set', path: ['captureRect'], value: crop }]])

    // Hold the read-only status response until the player has opened the preview's editor.
    let replyWatchStatus
    watchReply = new Promise(resolve => { replyWatchStatus = resolve })
    const clear = openRegion(tabTree(), cropLabel)
    button(clear, '清除').props.onClick()
    button(regionGroup(tabTree(), cropLabel), '应用区域').props.onClick()
    await showPreview({ ...saved, captureRect: '' }, { ...frame, crop: null })
    openFrameEditor()
    replyWatchStatus(response({ running: false }))
    await nextTurn()
    assertNoFrame(tabTree())
    assert.equal(find(tabTree(), 'dialog'), null, 'the editor must also release the stopped frame')
    assert.equal(writes.length, writesBefore + 1)
    assert.equal(requests.filter(item => item.pathname === path).length, clicks, 'watch-state checks must not take another frame')
    assert.deepEqual(requests.slice(actionStart).filter(({ pathname }) => pathname !== watchPath && pathname !== path), [],
      'manual preview and editing must not toggle watch, send wakes, or invoke other Host actions')
    assert.ok(requests.filter(({ pathname }) => pathname === watchPath).every(({ options }) => (options.method || 'GET') === 'GET'))
  } finally {
    render(() => null)
    globalThis.fetch = mockFetch
  }
}
await testWindowPreview()
console.log('CLIENT MANUAL WINDOW PREVIEW OK')

// RapidOCR quality is opt-in and independent of engine selection.
accepted = { ocrEngine: 'rapidocr' }
render(() => tab.component())
const qualitySelect = page => namedElement(page, 'select', 'OCR 识别精度')
const engineSelect = page => findAll(page, 'select').find(item => find(item, 'option', 'RapidOCR（准确率高）'))
const choose = (field, value) => field.props.onChange({ target: { value } })
const qualityPage = () => openCategory('画面与字幕')
const saveQualityPage = () => button(tabTree(), '保存').props.onClick()
const qualityWritesStart = writes.length
assert.equal(qualitySelect(qualityPage()).props.value, 'standard')
assert.equal(button(tabTree(), '保存').props.disabled, true, 'missing quality is the clean Standard default')
assert.deepEqual(findAll(qualitySelect(tabTree()), 'option').map(option => [option.props.value, collectText(option)[0]]), [
  ['standard', '标准 OCR（默认）'], ['high', '高精度 OCR'],
])
const qualityHint = findAll(tabTree(), 'p').find(node => node.props.id === qualitySelect(tabTree()).props['aria-describedby'])
assert.ok(textIncludes(qualityHint, '在 CPU 上运行，使用 Small 检测模型和 Medium 识别模型，比标准模式慢'))
choose(qualitySelect(tabTree()), 'high')
assert.equal(writes.length, qualityWritesStart, 'editing should not save immediately')
await saveQualityPage()
assert.deepEqual(writes.slice(qualityWritesStart), [[{ op: 'set', path: ['ocrQuality'], value: 'high' }]])
assert.ok(textIncludes(tabTree(), 'OCR 识别精度在下次开启盯屏时生效'))

choose(engineSelect(tabTree()), 'windows')
assert.equal(find(tabTree(), 'option', '高精度 OCR'), null)
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrEngine'], value: 'windows' }])
assert.equal(accepted.ocrQuality, 'high')
namedElement(tabTree(), 'input', '搜索设置').props.onChange({ target: { value: '高精度 OCR' } })
assert.ok(textIncludes(tabTree(), '开启文字识别（OCR），并选择 RapidOCR 引擎。'))
button(tabTree(), 'OCR 识别精度').props.onClick()
assert.equal(find(tabTree(), 'option', '高精度 OCR'), null)
choose(engineSelect(tabTree()), 'rapidocr')
assert.equal(qualitySelect(tabTree()).props.value, 'high')
checkbox(tabTree(), '读取画面文字').props.onChange({ target: { checked: false } })
assert.equal(find(tabTree(), 'option', '高精度 OCR'), null)
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrEngine'], value: 'off' }])
assert.equal(accepted.ocrQuality, 'high')

render(() => tab.component())
checkbox(qualityPage(), '读取画面文字').props.onChange({ target: { checked: true } })
assert.equal(qualitySelect(tabTree()).props.value, 'high', 'the saved quality hydrates independently after reopening')
await saveQualityPage()
choose(qualitySelect(tabTree()), 'standard')
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrQuality'], value: 'standard' }])
assert.equal(accepted.ocrEngine, 'rapidocr')
choose(qualitySelect(tabTree()), 'high')
choose(engineSelect(tabTree()), 'windows')
await saveQualityPage()
assert.equal(accepted.ocrQuality, 'high', 'saving another engine retains the staged RapidOCR preference')
assert.equal(accepted.ocrEngine, 'windows')
assert.ok(textIncludes(tabTree(), '已保存。'))
assert.ok(!textIncludes(tabTree(), 'OCR 识别精度在下次开启盯屏时生效'))
console.log('CLIENT RAPIDOCR QUALITY OK')

// Xiaomi OCR is an opt-in, searchable engine with a separately saved local port.
accepted = {}
render(() => tab.component())
const xiaomiPort = page => findAll(page, 'input').find(input => input.props['aria-label'] === 'Xiaomi OCR 的 Ollama 端口') ?? null
const searchOcr = value => namedElement(tabTree(), 'input', '搜索设置').props.onChange({ target: { value } })
assert.equal(engineSelect(qualityPage()).props.value, 'rapidocr')
assert.equal(button(tabTree(), '保存').props.disabled, true)
assert.equal(xiaomiPort(tabTree()), null)
searchOcr('xiaomi-ocr')
button(tabTree(), '识别引擎').props.onClick()
assert.equal(engineSelect(tabTree()).props.value, 'rapidocr')
searchOcr('ollama')
assert.ok(textIncludes(tabTree(), '开启文字识别（OCR），并选择 Xiaomi OCR（本机 Ollama）。'))
button(tabTree(), '识别引擎').props.onClick()
choose(engineSelect(tabTree()), 'xiaomi-ocr')
assert.equal(xiaomiPort(tabTree()).props.value, '11434')
assert.equal(xiaomiPort(tabTree()).props.min, 1024)
assert.equal(xiaomiPort(tabTree()).props.max, 65535)
assert.equal(find(tabTree(), 'option', '高精度 OCR'), null)
assert.ok(!textIncludes(tabTree(), '一次读几帧'))
assert.ok(!textIncludes(tabTree(), '对话带缓冲'))
assert.ok(textIncludes(tabTree(), '重复静音阈值'))
const xiaomiHint = findAll(tabTree(), 'p').find(node => node.props.id === xiaomiPort(tabTree()).props['aria-describedby'])
assert.ok(find(xiaomiHint, 'code', 'ollama pull longwayxu/xiaomi-ocr-0:bf16'))
assert.ok(textIncludes(xiaomiHint, '每次处理一张裁剪图，不是逐帧识别'))
assert.ok(textIncludes(xiaomiHint, '解谜线索和 HUD 仍用 RapidOCR'))
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrEngine'], value: 'xiaomi-ocr' }])
assert.ok(textIncludes(tabTree(), '识别引擎在下次开启盯屏时生效'))
const portWritesStart = writes.length
for (const invalid of ['1023', '12000.5', '65536']) {
  choose(xiaomiPort(tabTree()), invalid)
  assert.equal(xiaomiPort(tabTree()).props['aria-invalid'], true)
  await saveQualityPage()
  assert.equal(writes.length, portWritesStart)
  assert.ok(textIncludes(tabTree(), 'Ollama 端口必须是 1024–65535 之间的整数。'))
}
choose(xiaomiPort(tabTree()), '12345')
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrXiaomiPort'], value: 12345 }])
assert.ok(textIncludes(tabTree(), 'Xiaomi OCR 的 Ollama 端口在下次开启盯屏时生效'))
render(() => tab.component())
assert.equal(engineSelect(qualityPage()).props.value, 'xiaomi-ocr')
assert.equal(xiaomiPort(tabTree()).props.value, '12345')
checkbox(tabTree(), '读取画面文字').props.onChange({ target: { checked: false } })
assert.equal(xiaomiPort(tabTree()), null)
await saveQualityPage()
assert.ok(textIncludes(tabTree(), '已保存。'))
checkbox(tabTree(), '读取画面文字').props.onChange({ target: { checked: true } })
assert.equal(engineSelect(tabTree()).props.value, 'xiaomi-ocr')
assert.equal(xiaomiPort(tabTree()).props.value, '12345')
await saveQualityPage()
choose(engineSelect(tabTree()), 'windows')
assert.equal(xiaomiPort(tabTree()), null)
assert.ok(textIncludes(tabTree(), 'OCR 语言'))
await saveQualityPage()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['ocrEngine'], value: 'windows' }])
assert.equal(accepted.ocrXiaomiPort, 12345)
assert.ok(textIncludes(tabTree(), '识别引擎在下次开启盯屏时生效'))
console.log('CLIENT XIAOMI OCR OK')

// ---------- Audio provenance, per-route permission, and legacy migration ----------
accepted = { ...accepted, audioSource: 'loopback', trustAudioSource: true, audioChannels: '', asrEngine: '' }
render(() => tab.component())
openCategory('声音与转写')
await new Promise(resolve => setImmediate(resolve))
const audioPick = channel => namedElement(tabTree(), 'select', `${channel} · ${channel === '游戏音频' ? '音源' : '设备'}`)
const audioEnable = channel => namedElement(tabTree(), 'input', `${channel} · 启用通道`)
const audioConsent = channel => namedElement(tabTree(), 'input', `${channel} · 允许此通道发送语音到远端 ASR`)
const gameConfirm = () => checkbox(tabTree(), '我确认此设备只接收目标游戏的声音')
const tickBox = (control, checked) => {
  assert.notEqual(control.props.disabled, true)
  control.props.onChange({ target: { checked } })
}
const saveAudio = async () => { await button(tabTree(), '保存').props.onClick() }
assert.ok(textIncludes(tabTree(), '旧回环仅用于诊断'))
assert.ok(textIncludes(tabTree(), '已保存配置的路由：'))
for (const title of ['音频通道', '游戏音频', '桌面音频', '玩家麦克风']) {
  const heading = find(tabTree(), 'span', title)
  assert.ok(find(heading, 'span', '?'), `${title} shows a title-side help badge`)
}
assert.equal(textIncludes(tabTree(), '游戏音源不可用时不会改用桌面混音'), false, 'game help is not inline')
assert.equal(textIncludes(tabTree(), '授权后，此通道的语音片段'), false, 'upload help is not inline')
assert.ok(textIncludes(tabTree(), '选择游戏音源'))
assert.ok(textIncludes(tabTree(), '不要用麦克风代替'))
assert.equal(button(tabTree(), '保存').props.disabled, true, 'showing defaults does not write them')
assert.equal(audioPick('桌面音频').props.value, 'loopback')
assert.equal(audioEnable('玩家麦克风').props.checked, false)
assert.equal(audioEnable('游戏音频').props.disabled, true)
assert.equal(gameConfirm().props.disabled, true)
assert.equal(audioConsent('桌面音频').props.checked, false)
assert.deepEqual(findAll(audioPick('游戏音频'), 'option').map(option => option.props.value), ['', 'window', '7', '8'])
assert.deepEqual(findAll(audioPick('桌面音频'), 'option').map(option => option.props.value), ['loopback', '1'])
assert.deepEqual(findAll(audioPick('玩家麦克风'), 'option').map(option => option.props.value), ['default', '7', '8'])
tickBox(checkbox(tabTree(), '把语音转成文字'), true)
await saveAudio()
assert.deepEqual(writes.at(-1), [{ op: 'set', path: ['asrEngine'], value: 'faster-whisper' }], 'unrelated save cannot migrate or enable audio')
choose(audioPick('游戏音频'), '7')
tickBox(audioEnable('游戏音频'), true)
assert.equal(audioConsent('游戏音频').props.disabled, true)
tickBox(gameConfirm(), true)
tickBox(audioConsent('游戏音频'), true)
assert.equal(audioConsent('桌面音频').props.checked, false)
assert.ok(textIncludes(tabTree(), '音频配置有未保存的修改'))
await saveAudio()
assert.deepEqual(writes.at(-1).map(op => op.path), [['audioChannels']])
const savedRoutes = () => JSON.parse(accepted.audioChannels)
assert.deepEqual(savedRoutes()[0], { channel: 'game', source: '7', deviceName: 'Game Cable', enabled: true, confirmed: true, allowCloud: true, story: true })
assert.deepEqual(savedRoutes()[1], { channel: 'desktop', source: 'loopback', enabled: true, allowCloud: false, story: false })
assert.equal(savedRoutes()[2].enabled, false)
tabTree() // Run the post-save device refresh effect before awaiting its response.
await new Promise(resolve => setImmediate(resolve))
choose(audioPick('游戏音频'), '8')
assert.equal(gameConfirm().props.checked, false, 'changing device clears story confirmation')
assert.equal(audioConsent('游戏音频').props.checked, false, 'changing device clears remote permission')
button(tabTree(), '撤销修改').props.onClick()
audioDeviceFixture = { ...audioDeviceFixture, input: [{ index: 7, name: 'Replacement Mic' }] }
button(tabTree(), '刷新设备').props.onClick()
tabTree()
await new Promise(resolve => setImmediate(resolve))
assert.equal(audioPick('游戏音频').props.value, '__unavailable', 'reused device index is not trusted')
assert.ok(textIncludes(tabTree(), '已保存的设备不可用或需要重新选择 · Game Cable'))
assert.equal(button(tabTree(), '保存').props.disabled, true, 'device refresh does not mutate provenance')
button(tabTree(), '关闭所有音频通道').props.onClick()
assert.ok(textIncludes(tabTree(), '音频配置有未保存的修改'))
await saveAudio()
assert.equal(savedRoutes().length, 3)
assert.ok(savedRoutes().every(route => !route.enabled && !route.allowCloud))
assert.equal(savedRoutes()[0].confirmed, false)
assert.equal(accepted.audioSource, 'loopback', 'explicit disabled routes override but do not rewrite legacy audio')
assert.ok(textIncludes(tabTree(), '已保存的设置关闭了所有音频通道'))
render(() => null)
console.log('CLIENT AUDIO ROUTING OK')

// ---------- Native window audio is explicit and never presented as loopback ----------
accepted = {
  ...accepted, captureMode: 'screen', windowTitle: '', processName: '', audioSource: '',
  audioChannels: JSON.stringify([{ channel: 'game', source: '7', deviceName: 'Game Cable', enabled: true, confirmed: true, allowCloud: true }]),
}
audioDeviceFixture = { ...audioDeviceFixture, input: [{ index: 7, name: 'Game Cable' }] }
const loadAudioPanel = async () => {
  openCategory('声音与转写', render(() => tab.component()))
  await new Promise(resolve => setImmediate(resolve))
  return tabTree()
}
const windowConfirm = () => checkbox(tabTree(), '我确认盯屏匹配到的窗口进程及其子进程的声音可作为游戏音频')
const gameAudioPick = () => audioPick('游戏音频')
const gameAudioConsent = () => audioConsent('游戏音频')
const gameAudioEnable = () => audioEnable('游戏音频')
const acceptedWithGameCable = accepted
accepted = { ...accepted, audioChannels: '' }
await loadAudioPanel()
namedElement(tabTree(), 'input', '搜索设置').props.onChange({ target: { value: '跟随盯屏窗口' } })
button(tabTree(), '游戏音频').props.onClick()
assert.equal(gameAudioPick().props.value, '', 'window source is never preselected')
choose(gameAudioPick(), 'window')
assert.equal(gameAudioEnable().props.checked, false, 'source choice alone does not enable game capture')
assert.equal(windowConfirm().props.disabled, true)
assert.equal(gameAudioConsent().props.disabled, true)
assert.equal(audioEnable('桌面音频').props.checked, true, 'the desktop default is unchanged')
assert.equal(audioEnable('玩家麦克风').props.checked, false, 'the microphone default is unchanged')
accepted = acceptedWithGameCable
await loadAudioPanel()
const windowOption = find(gameAudioPick(), 'option', '跟随盯屏窗口')
assert.equal(windowOption.props.value, 'window')
assert.notEqual(windowOption.props.disabled, true, 'native routing can be saved before window mode is set up')
choose(gameAudioPick(), 'window')
assert.equal(gameAudioEnable().props.checked, true, 'changing a valid source does not close an enabled channel')
assert.equal(windowConfirm().props.checked, false, 'a hardware device confirmation does not apply to a process tree')
assert.equal(gameAudioConsent().props.checked, false)
assert.equal(gameAudioConsent().props.disabled, true, 'window ASR still needs explicit game confirmation')
assert.ok(textIncludes(tabTree(), '可先保存此音源；须切换为窗口采集并匹配到目标窗口才会采音。'))
const scopeNote = find(tabTree(), 'span', '需要 Windows 窗口音频组件；采集实际匹配窗口所属进程及其子进程的声音，不保证只录到一个浏览器标签页。')
assert.ok(gameAudioPick().props['aria-describedby'].split(' ').includes(scopeNote.props.id), 'screen readers receive the process-tree limitation')
const consentNote = find(tabTree(), 'span', '确认和远端授权随盯屏目标生效，切换目标前请重新核对。')
assert.deepEqual(windowConfirm().props['aria-describedby'].split(' '), [scopeNote.props.id, consentNote.props.id])
assert.equal(gameAudioConsent().props['aria-describedby'], consentNote.props.id)
await saveAudio()
assert.deepEqual(savedRoutes()[0], { channel: 'game', source: 'window', enabled: true, confirmed: false, allowCloud: false, story: true })
tickBox(windowConfirm(), true)
tickBox(gameAudioConsent(), true)
await saveAudio()
assert.deepEqual(savedRoutes()[0], { channel: 'game', source: 'window', enabled: true, confirmed: true, allowCloud: true, story: true })

// A failed endpoint/device enumeration cannot hide the saved native source or
// make it look like a virtual-device route. The warnings do not mutate config.
audioDeviceFixture = { ...audioDeviceFixture, error: '设备暂不可用', input: [], routing: { line: '游戏=需要窗口采集模式' } }
let windowPanel = await loadAudioPanel()
assert.equal(gameAudioPick().props.value, 'window')
assert.equal(windowConfirm().props.checked, true)
assert.equal(gameAudioConsent().props.checked, true)
assert.equal(button(windowPanel, '保存').props.disabled, true)
assert.ok(textIncludes(windowPanel, '已保存配置的路由： 游戏=需要窗口采集模式'))
button(windowPanel, '前往采集范围').props.onClick()
assert.equal(button(tabTree(), '画面与字幕').props['aria-current'], 'page')
button(tabTree(), '窗口区域').props.onClick()
windowPanel = openCategory('声音与转写')
assert.ok(textIncludes(windowPanel, '请先设置窗口标题或进程名；实际匹配到窗口后才会采音。'))
button(windowPanel, '前往窗口目标').props.onClick()
assert.equal(button(tabTree(), '画面与字幕').props['aria-current'], 'page')

// In window mode, report Host plan/runtime diagnostics and real per-channel
// meters; a desktop level must not appear as game audio while native is down.
accepted = { ...accepted, captureMode: 'window', windowTitle: '^The Room', processName: 'TheRoom.exe' }
audioDeviceFixture = { ...audioDeviceFixture, error: '', input: [{ index: 7, name: 'Game Cable' }], routing: { line: '游戏=等待匹配盯屏窗口' } }
audioLevelFixture = {
  running: true,
  routing: { line: '游戏=缺少窗口音频组件 · 桌面=loopback', routes: [{ channel: 'game', source: 'window', ready: false, error: '进程回环启动失败' }] },
  channels: [
    { channel: 'game', source: 'window', bindingId: 'old', running: true, level: { db: -12, t: Date.now() } },
    { channel: 'desktop', running: true, level: { db: -22, t: Date.now() } },
  ],
}
windowPanel = await loadAudioPanel()
assert.equal(gameAudioPick().props.value, 'window')
assert.ok(!textIncludes(windowPanel, '须切换为窗口采集'))
assert.ok(!textIncludes(windowPanel, '请先设置窗口标题或进程名'))
assert.ok(textIncludes(windowPanel, '更改采集范围或窗口目标后，请保存并重新开启盯屏。'))
assert.ok(textIncludes(windowPanel, '已保存配置的路由： 游戏=等待匹配盯屏窗口'))
assert.ok(textIncludes(windowPanel, '当前采集路由： 游戏=缺少窗口音频组件 · 桌面=loopback'))
assert.ok(textIncludes(windowPanel, '游戏音频：进程回环启动失败'))
const dbMeters = panel => collectText(panel).filter(text => text.includes(' dB'))
assert.deepEqual(dbMeters(windowPanel), ['-22.0 dB'], 'no old game level while the native route is down')
audioLevelFixture = {
  ...audioLevelFixture,
  routing: { line: '游戏=跟随盯屏窗口 · 桌面=loopback', routes: [{ channel: 'game', source: 'window', ready: true, bindingId: 'new' }] },
}
windowPanel = await loadAudioPanel()
assert.deepEqual(dbMeters(windowPanel), ['-22.0 dB'], 'a new ready binding must not show a previous window level')
audioLevelFixture = {
  ...audioLevelFixture,
  channels: audioLevelFixture.channels.map(route => route.channel === 'game'
    ? { ...route, bindingId: 'new', level: { db: -32, t: Date.now() } } : route),
}
assert.deepEqual(dbMeters(await loadAudioPanel()), ['-32.0 dB', '-22.0 dB'], 'a matching native binding shows its own meter')
choose(gameAudioPick(), '7')
assert.equal(gameConfirm().props.checked, false, 'a process-tree confirmation does not apply to a hardware input')
assert.equal(gameAudioConsent().props.checked, false)
await saveAudio()
assert.deepEqual(savedRoutes()[0], { channel: 'game', source: '7', deviceName: 'Game Cable', enabled: true, confirmed: false, allowCloud: false, story: true })
choose(gameAudioPick(), 'window')
tickBox(windowConfirm(), true)
tickBox(gameAudioConsent(), true)
tickBox(windowConfirm(), false)
assert.equal(gameAudioConsent().props.checked, false, 'revoking provenance removes native upload permission')
tickBox(windowConfirm(), true)
tickBox(gameAudioConsent(), true)
tickBox(gameAudioEnable(), false)
await saveAudio()
assert.deepEqual(savedRoutes()[0], { channel: 'game', source: 'window', enabled: false, confirmed: false, allowCloud: false, story: true })
render(() => null)
console.log('CLIENT WINDOW AUDIO ROUTING OK')
