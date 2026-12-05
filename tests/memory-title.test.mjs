/** Structural wiring for optional per-video title memory. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const source = readFileSync(join(root, 'index.js'), 'utf8')
const client = readFileSync(join(root, 'client', 'client.js'), 'utf8')
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
const agent = readFileSync(join(root, 'lib', 'capture-agent.ps1'), 'utf8')

test('title partitioning is opt-in in schema, tool config and patch defaults', () => {
  assert.match(source, /memoryByVideoTitle: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /memoryByVideoTitle: \{ type: 'boolean'/)
  assert.match(source, /const memoryByVideoTitle = \(\) => readOption\(config, 'memoryByVideoTitle', false\) === true/)
  assert.match(patch, /memoryByVideoTitle: false/)
})

test('the settings page exposes the video-title memory toggle', () => {
  assert.match(client, /label: '看视频时按标题隔离记忆'/)
  assert.match(client, /checked: draft\.values\.memoryByVideoTitle === true/)
  assert.match(client, /update\('memoryByVideoTitle', on\)/)
})

test('the capture agent reports the real window title at start and on status', () => {
  assert.match(agent, /public static string WindowText/)
  assert.match(agent, /ev = 'started'[\s\S]*title = \[Grabber\]::WindowText/)
  assert.match(agent, /ev = 'status'[\s\S]*title = \[Grabber\]::WindowText/)
})

test('memory space uses the real title only in window mode and resets on change', () => {
  assert.match(source, /memoryByVideoTitle\(\) && watcher\.settings !== null && watcher\.settings\.mode === 'window'/)
  assert.match(source, /memorySpaceFromVideoTitle\(agentState\.title\)/)
  assert.match(source, /detach\(refreshWindowTitle\(\)\.finally\(\(\) => armTitlePoll\(\)\), 'title-poll'\)/)
  assert.match(source, /kind: 'memory-switch'/)
  assert.match(source, /resetMemoryScopedState\(previous, next, source\)/)
})

test('the memory library lists spaces and can open the root folder', () => {
  assert.match(source, /action: 'spaces'/)
  assert.match(source, /listMemorySpaces\(/)
  assert.match(source, /memoryRootDir\(/)
  assert.match(source, /root=1/)
  assert.match(client, /打开记忆库/)
})
