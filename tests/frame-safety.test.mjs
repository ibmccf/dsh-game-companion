/**
 * Frame-path safety: a throw inside the sampler must never kill the Host.
 *
 * 2026-12-05 19:00 local the desktop app exited with
 * `dsh: fatal load failure: ReferenceError: Cannot access 'now' before initialization`
 * at `onAgentFrame` — `noteScareNow(now, 'flash')` sat above `const now`. The
 * throw escaped as an unhandled rejection, and the Host treats that as fatal.
 *
 * The source is read here because both properties are structural:
 *  1. declarations used by the flash branch precede it (no TDZ on a white flash);
 *  2. every fire-and-forget async helper on the frame path is wrapped in detach(),
 *     so a future throw degrades to a log line instead of an app exit.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** Body of one named function, by brace matching from its declaration. */
function bodyOf(name) {
  const start = source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, 'missing function ' + name)
  const brace = source.indexOf('{', start)
  let depth = 0
  for (let i = brace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(brace, i + 1)
    }
  }
  throw new Error('unterminated function ' + name)
}

test('the flash branch declares `now` before it uses it', () => {
  const body = bodyOf('onAgentFrame')
  const decl = body.indexOf('const now = Date.now()')
  const use = body.indexOf("noteScareSignal(now, 'flash')")
  assert.notEqual(decl, -1, 'onAgentFrame lost its `const now`')
  assert.notEqual(use, -1, 'flash branch lost its scare candidate call')
  assert.ok(decl < use, '`now` is used before its declaration — TDZ crash on white flash')
})

test('the frame callback catches its own rejection', () => {
  const start = source.indexOf('agent.onFrame(')
  assert.notEqual(start, -1)
  const window = source.slice(start, start + 700)
  assert.match(window, /onAgentFrame\(frame\)\.catch\(/)
})

test('background helpers are detached, not voided', () => {
  const risky = [
    'void maybeNotify(',
    'void maybeBanter(',
    'void flushNotices(',
    'void petSay(',
    'void deliverPetLine(',
    'void deliverScareReaction(',
    'void pollAudioEvents(',
  ]
  for (const pattern of risky) {
    assert.equal(source.includes(pattern), false, 'uncaught background call: ' + pattern)
  }
  assert.match(source, /function detach\(task, label\) \{/)
  assert.match(source, /detach\(maybeNotify\(/)
  assert.match(source, /detach\(maybeBanter\(\)/)
  assert.match(source, /detach\(petSay\(value, receipt/)
  assert.match(source, /detach\(deliverScareReaction\(/)
})
