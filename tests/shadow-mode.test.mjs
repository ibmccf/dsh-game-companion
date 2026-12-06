/** Shadow run: compose and log, never deliver. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')

test('shadow mode is a live config option, off by default', () => {
  assert.match(source, /shadowMode: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /const shadowMode = \(\) => readOption\(config, 'shadowMode', false\) === true/)
  assert.match(source, /shadowMode: \{ type: 'boolean'/)
  assert.match(source, /args\.shadowMode/)
})

test('wakes and banter are logged as shadow instead of being sent', () => {
  assert.match(source, /if \(shadowMode\(\)\) \{[\s\S]*kind: 'wake-shadow'[\s\S]*return/)
  assert.match(source, /kind: 'banter-shadow'[\s\S]*preview: text\.slice\(0, 160\)/)
  assert.match(source, /banterShadow\(\) \|\| shadowMode\(\)/)
  assert.match(source, /kind: 'scare-shadow'/)
  assert.match(source, /function maybeIdleAnim\(\) \{\s*if \(shadowMode\(\)\) return/)
})

test('the settings page exposes the global shadow toggle', () => {
  assert.match(client, /'banterShadow', 'shadowMode'/)
  assert.match(client, /draft\.values\.shadowMode === true/)
  assert.match(client, /update\('shadowMode', on\)/)
})
