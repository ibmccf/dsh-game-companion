import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')

// Exercise the real row-config slot offline with a minimal React hook harness.
// Effects are not run, so nothing touches the live Host or captures audio.
function openForm(initial) {
  const hooks = []
  let cursor = 0
  const hook = initialValue => {
    const index = cursor++
    if (!(index in hooks)) hooks[index] = typeof initialValue === 'function' ? initialValue() : initialValue
    return index
  }
  const react = {
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } }
    },
    useState(value) {
      const index = hook(value)
      return [hooks[index], next => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next }]
    },
    useRef(value) { return hooks[hook({ current: value })] },
    useMemo(fn) { return fn() },
    useEffect() {},
  }
  let page
  runInNewContext(source, { window: { __ModuleLoader__: { load({ factory }) {
    factory(() => react).apply({
      configForms: { get() {} },
      slots: {
        inject(_name, register) { register() },
        register(spec, candidate) {
          if (spec.name === 'plugins.row.config') page = candidate
        },
      },
    })
  } } } })
  const saved = []
  const snapshot = { status: 'ready', revision: 1, value: { ...initial } }
  const form = {
    state: snapshot,
    mutate(ops) {
      const changes = Object.fromEntries(Array.from(ops, op => [op.path[0], op.value]))
      saved.push(changes)
      snapshot.value = { ...snapshot.value, ...changes }
      snapshot.revision++
      return true
    },
  }
  const render = () => {
    const { type, props } = page({ form })
    cursor = 0
    return type(props).props
  }
  return { render, saved }
}

function find(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, predicate)
      if (match) return match
    }
  } else if (node && typeof node === 'object') {
    return predicate(node) ? node : find(node.props?.children, predicate)
  }
}

const control = (view, label) => find(view.fields, node => node.type?.name === 'Row'
  && (node.props.label === label || node.props.fieldId === label))?.props.children
const values = select => Array.from(select.props.children.flat(), option => option.props.value)
const change = (element, value) => element.props.onChange({ target: { value } })
const save = view => find(view.footer, node => node.type === 'button' && node.props.children === '保存').props.onClick()

test('Qwen hydrates with its own controls, shared filter and context hotwords, but no confidence', () => {
  const { render } = openForm({ asrEngine: 'qwen3-asr', asrLanguage: 'yue', asrArtifactFilter: false })
  const view = render()
  assert.equal(control(view, '转写引擎').props.value, 'qwen3-asr')
  assert.deepEqual(values(control(view, '转写引擎')), ['faster-whisper', 'qwen3-asr', 'http-api', 'qwen-cloud', 'deepseek-asr', 'dsh-speech'])
  assert.deepEqual(values(control(view, 'asrQwenDevice')), ['cpu', 'cuda'])
  assert.equal(control(view, 'asrQwenDevice').props.value, 'cpu')
  assert.equal(control(view, 'asrQwenModelPath').props.value, '')
  assert.equal(control(view, 'asrQwenModelPath').props.placeholder, 'asr/models/Qwen3-ASR-0.6B')
  assert.equal(control(view, 'asrQwenPython').props.value, '')
  assert.equal(control(view, 'asrQwenPython').props.placeholder, 'asr/qwen-venv/Scripts/python.exe')
  assert.deepEqual(values(control(view, '语言')), ['auto', 'zh', 'en', 'yue', 'ja', 'ko'])
  assert.equal(control(view, '语言').props.value, 'yue')
  const setup = control(view, 'asrQwenSetup')
  assert.match(find(setup, node => node.type === 'p').props.children, /安装.*依赖.*下载.*权重.*重新开启盯屏.*环境自检/)
  find(setup, node => node.type === 'button').props.onClick()
  assert.equal(render().location.page, '环境自检')
  assert.equal(render().location.target, '检查当前环境')
  assert.ok(control(view, '热词'))
  assert.ok(control(view, '按视频保存热词'))
  assert.equal(control(view, '编造过滤').props.checked, false)
  for (const label of ['转写置信度', '运行设备', '模型路径', 'API 地址']) assert.equal(control(view, label), undefined)
})

test('the Qwen selection restores after toggling off and saving, including Host hydration', async () => {
  const { render, saved } = openForm({ asrEngine: 'qwen3-asr' })
  let view = render()
  control(view, '语音转写（ASR）').props.onChange(false)
  view = render()
  assert.equal(control(view, '转写引擎'), undefined)
  await save(view)
  view = render()
  control(view, '语音转写（ASR）').props.onChange(true)
  view = render()
  assert.equal(control(view, '转写引擎').props.value, 'qwen3-asr')
  await save(view)
  assert.deepEqual(saved, [{ asrEngine: '' }, { asrEngine: 'qwen3-asr' }])
})

test('switching engines does not overwrite an unknown shared language setting', async () => {
  const { render, saved } = openForm({ asrEngine: 'faster-whisper', asrLanguage: ' pt-BR ' })
  change(control(render(), '转写引擎'), 'qwen3-asr')
  let view = render()
  assert.equal(control(view, '语言').props.value, ' pt-BR ')
  await save(view)
  assert.deepEqual(saved, [{ asrEngine: 'qwen3-asr' }])
  view = render()
  assert.equal(control(view, '语言').props.value, ' pt-BR ')
})

test('Qwen changes save separately from faster-whisper overrides and hydrate back', async () => {
  const { render, saved } = openForm({ asrEngine: 'faster-whisper', asrDevice: 'cpu', asrModel: 'turbo-dir', asrLanguage: 'de' })
  let view = render()
  assert.equal(control(view, '语言').type, 'input')
  assert.ok(control(view, '转写置信度'))
  assert.equal(control(view, 'asrQwenDevice'), undefined)
  assert.equal(control(view, 'asrQwenSetup'), undefined)
  change(control(view, '转写引擎'), 'qwen3-asr')
  view = render()
  assert.equal(control(view, '语言').props.value, 'de')
  assert.equal(find(control(view, '语言'), node => node.type === 'option' && node.props.value === 'de').props.children, '自定义（当前配置）: de')
  change(control(view, 'asrQwenDevice'), 'cuda')
  change(control(view, 'asrQwenModelPath'), ' E:/model with spaces ')
  change(control(view, 'asrQwenPython'), ' E:/runtime/python.exe ')
  change(control(view, '语言'), 'ko')
  control(view, '编造过滤').props.onChange(false)
  await save(render())
  assert.deepEqual(saved, [{
    asrEngine: 'qwen3-asr', asrLanguage: 'ko', asrArtifactFilter: false,
    asrQwenDevice: 'cuda', asrQwenModelPath: 'E:/model with spaces', asrQwenPython: 'E:/runtime/python.exe',
  }])
  view = render()
  assert.match(find(view.footer, node => node.props?.role === 'status').props.children, /Qwen 运行设置在下次开启盯屏时生效/)
  assert.equal(control(view, 'asrQwenDevice').props.value, 'cuda')
  assert.equal(control(view, 'asrQwenModelPath').props.value, 'E:/model with spaces')
  assert.equal(control(view, 'asrQwenPython').props.value, 'E:/runtime/python.exe')
  assert.equal(control(view, '语言').props.value, 'ko')
  assert.equal(control(view, '编造过滤').props.checked, false)
})

test('DeepSeek ASR saves independently and hides unsupported settings', async () => {
  const { render, saved } = openForm({ asrEngine: 'http-api', asrLanguage: 'ja', asrApiUrl: 'https://example.com' })
  change(control(render(), '转写引擎'), 'deepseek-asr')
  const cloud = render()
  assert.equal(control(cloud, '转写引擎').props.value, 'deepseek-asr')
  const cloudRow = find(cloud.fields, node => node.type?.name === 'Row' && node.props.label === '转写引擎')
  assert.equal(control(cloud, '转写引擎').props['aria-describedby'], cloudRow.props.inlineHint)
  assert.match(cloudRow.props.hintContent[0], /逐路允许云端转写.*撤回授权.*不再提交.*DeepSeek 官方 API.*计费/)
  find(cloudRow.props.hintContent, node => node.type === 'button').props.onClick()
  assert.equal(render().location.page, '环境自检')
  for (const label of ['语言', '热词', 'API 地址', '密钥环境变量', '转写置信度', '编造过滤']) assert.equal(control(cloud, label), undefined)
  await save(cloud)
  assert.deepEqual(saved, [{ asrEngine: 'deepseek-asr' }])
  change(control(render(), '转写引擎'), 'http-api')
  assert.equal(control(render(), '语言').props.value, 'ja')
  assert.equal(control(render(), 'API 地址').props.value, 'https://example.com')
})
