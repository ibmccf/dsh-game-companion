/** global_memory tool: opt-in gate, remember/search/stats/forget through the real plugin. */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

// ---- game_memory action=consolidate -----------------------------------------

async function loadStore(root) {
  const module = await import('../lib/global-memory.js')
  return module.loadGlobalStore(root)
}

async function writeSpace(root, space, state) {
  const dir = join(root, space)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'summary.json'), JSON.stringify(state.summary ?? null), 'utf8')
  await writeFile(join(dir, 'events.json'), JSON.stringify(state.events ?? []), 'utf8')
  await writeFile(join(dir, 'threads.json'), JSON.stringify(state.threads ?? []), 'utf8')
  await writeFile(join(dir, 'characters.json'), JSON.stringify(state.characters ?? []), 'utf8')
}

test('card mode mirrors a recap as one card carrying the cast', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-card-mirror-'))
  await writeSpace(root, 'space-m', {
    events: [{ summary: '松岚把铜铃挂回门口', at: 100 }],
    characters: [{ name: '松岚', role: '修表员', known: true }],
    threads: [{ question: '船什么时候靠岸', status: 'open' }],
  })
  const host = harness(t, {
    captureMode: 'window',
    processName: 'msedge',
    memorySpace: 'space-m',
    globalMemoryEnabled: true,
    globalMemoryMirrorMode: 'card',
    outDir: root,
  })
  try {
    const written = await host.memory.execute({ action: 'remember', kind: 'summary', text: '《纸风车档案》：松岚守着北岸的修表铺，云禾在港口等一艘不靠岸的船。' })
    assert.equal(written.ok, true, written.reason)
    // The mirror is detached from the reply: give it a moment, then look.
    let store = await loadStore(root)
    for (let attempt = 0; attempt < 20 && store.facts.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      store = await loadStore(root)
    }
    assert.equal(store.facts.length, 1, 'one recap becomes one card, not a pile of facts')
    const card = store.facts[0]
    assert.equal(card.key, 'space-m|card')
    assert.ok(card.text.includes('《纸风车档案》'), card.text)
    assert.deepEqual(card.meta.cast, ['松岚'])
    assert.deepEqual(card.meta.open, ['船什么时候靠岸'])
    // An ordinary event must not add a second record in card mode.
    await host.memory.execute({ action: 'remember', kind: 'event', summary: '云禾收起铜铃' })
    await new Promise((resolve) => setTimeout(resolve, 80))
    const after = await loadStore(root)
    assert.equal(after.facts.length, 1)
  } finally {
    host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('consolidate writes exactly one card per space and rewrites it in place', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-consolidate-'))
  await writeSpace(root, 'paper-windmill', {
    summary: { chapter: 1, text: '《纸风车档案》：松岚守着北岸的修表铺，云禾在港口等一艘不靠岸的船。', at: 5000, coversAt: 4000 },
    events: [{ summary: '松岚把铜铃挂回门口', at: 4100 }],
    threads: [{ question: '船什么时候靠岸', status: 'open' }],
    characters: [{ name: '松岚', role: '修表员', known: true }],
  })
  const host = harness(t, {
    captureMode: 'window',
    processName: 'msedge',
    memorySpace: 'paper-windmill',
    globalMemoryEnabled: true,
    outDir: root,
  })
  try {
    const first = await host.memory.execute({ action: 'consolidate' })
    assert.equal(first.ok, true, first.reason)
    assert.equal(first.card.key, 'paper-windmill|card')
    assert.ok(first.card.text.includes('《纸风车档案》'))
    assert.equal(first.card.meta.quality, 'model')

    const store = await import('../lib/global-memory.js').then((module) => module.loadGlobalStore(root))
    assert.equal(store.facts.length, 1)
    assert.equal(store.facts[0].key, 'paper-windmill|card')

    const second = await host.memory.execute({ action: 'consolidate' })
    assert.equal(second.ok, true)
    assert.equal(second.card.text, first.card.text)
    const after = await import('../lib/global-memory.js').then((module) => module.loadGlobalStore(root))
    assert.equal(after.facts.length, 1, 'a rerun updates instead of duplicating')
  } finally {
    host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})

test('consolidate refuses to write when global memory is off', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-consolidate-off-'))
  await writeSpace(root, 'space-a', { events: [{ summary: '一句话', at: 1 }] })
  const host = harness(t, {
    captureMode: 'window',
    processName: 'msedge',
    memorySpace: 'space-a',
    outDir: root,
  })
  try {
    const result = await host.memory.execute({ action: 'consolidate' })
    assert.equal(result.ok, false)
    assert.match(result.reason, /全局记忆/)
  } finally {
    host.cleanup()
    await rm(root, { recursive: true, force: true })
  }
})
