/** global_memory tool: opt-in gate, remember/search/stats/forget through the real plugin. */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'

function harness(t, initial) {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const tools = new Map()
  const unload = []
  const store = { decisionLog: false, ...initial }
  const editor = {
    async edit(entry, update) {
      const before = { ...store }
      Object.assign(store, update(before))
    },
  }
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    systemPrompt: { section() {} },
    on() {},
    effect(register) { unload.push(register()) },
    inject(dependencies, register) {
      if (!dependencies.includes('webServer')) return
      register({ effect(fn) { fn() }, webServer: { register() {} } })
    },
    get(name) { return name === 'configEditor' ? editor : undefined },
    fiber: { entry: { id: 'game-companion' } },
  }, store)
  return {
    store,
    global: tools.get('global_memory'),
    memory: tools.get('game_memory'),
    cleanup() { for (const off of unload) if (typeof off === 'function') off() },
  }
}

test('global memory is opt-in and the tool explains the switch', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    assert.ok(host.global, 'the tool is registered even when the feature is off')
    const result = await host.global.execute({ action: 'search', query: '云禾' })
    assert.equal(result.ok, false)
    assert.match(result.reason, /启用/)
  } finally {
    host.cleanup()
  }
})

test('remember, search, stats and forget round-trip through the store', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-global-tool-'))
  const host = harness(t, {
    captureMode: 'window',
    processName: 'msedge',
    globalMemoryEnabled: true,
    outDir: root,
  })
  try {
    const written = await host.global.execute({
      action: 'remember', scope: '纸风车档案', kind: 'character', text: '松岚：守灯人，手里拿着铜铃',
    })
    assert.equal(written.ok, true)
    assert.equal(written.scope, '纸风车档案')

    const found = await host.global.execute({ action: 'search', query: '铜铃' })
    assert.equal(found.ok, true)
    assert.equal(found.results.length, 1)
    assert.ok(found.results[0].text.includes('松岚'))

    const stats = await host.global.execute({ action: 'stats' })
    assert.equal(stats.stats.facts, 1)
    assert.equal(stats.stats.scopes[0].scope, '纸风车档案')

    const onDisk = JSON.parse(await readFile(join(root, '_global', 'global-memory.json'), 'utf8'))
    assert.equal(onDisk.facts.length, 1)

    const removed = await host.global.execute({ action: 'forget', id: written.id || found.results[0].id })
    assert.equal(removed.ok, true)
    assert.equal(removed.removed, true)
    const empty = await host.global.execute({ action: 'search', query: '铜铃' })
    assert.equal(empty.results.length, 0)
  } finally {
    host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('scope filter keeps games apart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-global-tool-'))
  const host = harness(t, {
    captureMode: 'window',
    processName: 'msedge',
    globalMemoryEnabled: true,
    outDir: root,
  })
  try {
    await host.global.execute({ action: 'remember', scope: 'game-a', kind: 'event', text: '云禾收起铜铃' })
    await host.global.execute({ action: 'remember', scope: 'game-b', kind: 'event', text: '守门人扫完走廊' })
    const onlyA = await host.global.execute({ action: 'search', query: '铃', scope: 'game-a' })
    assert.equal(onlyA.results.length, 1)
    const onlyB = await host.global.execute({ action: 'search', query: '铃', scope: 'game-b' })
    assert.equal(onlyB.results.length, 0)
  } finally {
    host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})
