/** B1 expression/motion wiring: Host -> backend body -> protocol. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')

test('the Host sends an expression with the reply', () => {
  const host = read('index.js')
  assert.match(host, /const expression = animation === null \? null : \(mood\?\.expression \|\| null\)/)
  assert.match(host, /\.\.\.\(entry\.expression \? \{ expression: entry\.expression \} : \{\}\)/)
})

test('the standalone backend forwards expression and motion when present', () => {
  const backend = read('lib/pet-backend.js')
  assert.match(backend, /if \(expression !== ''\) body\.expression = expression/)
  assert.match(backend, /if \(motion !== ''\) body\.motion = motion/)
})

test('old clients keep working: nothing became required', () => {
  const protocol = read('pet-app/src/Protocol.cs')
  assert.match(protocol, /string expression = "";/)
  assert.match(protocol, /string motion = "";/)
})
