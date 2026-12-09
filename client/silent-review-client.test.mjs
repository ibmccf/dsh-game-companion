import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Inspect the config helpers and registration metadata without mounting a UI.
const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const entryPoint = '    return {\n      inject:'
assert.ok(source.includes(entryPoint))
let entry
const helpers = {}
runInNewContext(source.replace(entryPoint, `    capture({ buildDraft, isDirty, diffOps })\n${entryPoint}`), {
  window: { __ModuleLoader__: { load(value) { entry = value } } },
  capture(value) { Object.assign(helpers, value) },
})
const client = entry.factory(name => {
  assert.equal(name, 'react')
  return {}
})
const { buildDraft, isDirty, diffOps } = helpers
const ops = (draft, accepted) => JSON.parse(JSON.stringify(diffOps(draft, accepted)))
const set = (key, value) => ({ op: 'set', path: [key], value })

test('missing silent-review config defaults off and is not written on unrelated saves', () => {
  const accepted = buildDraft({ autoNotify: false, textWakeEnabled: false }).values
  assert.equal(accepted.silentReviewEnabled, false)
  delete accepted.silentReviewEnabled
  const draft = buildDraft(accepted).values
  assert.equal(isDirty(draft, accepted), false)
  assert.deepEqual(ops({ ...draft, autoNotify: true }, accepted), [set('autoNotify', true)])
})

test('explicit enable and disable write only the strict boolean regardless of alert settings', () => {
  const initial = buildDraft({ autoNotify: false, textWakeEnabled: false }).values
  const enabled = { ...initial, silentReviewEnabled: true }
  assert.deepEqual(ops(enabled, initial), [set('silentReviewEnabled', true)])
  assert.deepEqual(ops(initial, enabled), [set('silentReviewEnabled', false)])
  assert.deepEqual(ops({ ...initial, silentReviewEnabled: 'true' }, initial), [])
})

test('all existing configuration surfaces use the registered bilingual dictionary', () => {
  const slots = new Map()
  const dictionaries = new Map()
  let disposed = false
  let dispose
  client.apply({
    configForms: { get() { return {} } },
    effect(register) { dispose = register() },
    locale: {
      register(namespace, dictionary) {
        dictionaries.set(namespace, dictionary)
        return () => { disposed = true }
      },
    },
    slots: {
      inject(_slot, register) { register() },
      register(options) { slots.set(options.name, options) },
    },
  })
  for (const name of ['plugins.tab', 'settings.section', 'plugins.row.config']) {
    const copy = dictionaries.get(slots.get(name).locale)
    assert.equal(copy.zh.silentReviewTitle, '静默整理（实验）')
    assert.equal(copy.en.silentReviewTitle, 'Silent review (experimental)')
    assert.match(copy.zh.silentReviewHint, /音频转写.*已送达.*不上传截图或音频/)
    assert.match(copy.en.silentReviewHint, /audio transcripts.*delivered.*does not upload screenshots or audio/)
  }
  dispose()
  assert.equal(disposed, true)
})
