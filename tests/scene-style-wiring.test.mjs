/** Scene policy is wired into OCR/ASR, wake and banter paths. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('OCR and ASR update the current scene', () => {
  assert.match(source, /noteSceneText\(text, at\)[\s\S]*noteCandidateText\(text, 'ocr'\)/)
  assert.match(source, /noteSceneText\(text, at\)[\s\S]*noteCandidateText\(text, 'asr'\)/)
  assert.match(source, /currentScene\(/)
})

test('credits and menus suppress wake and banter', () => {
  assert.match(source, /sceneKind === 'scare' \|\| sceneKind === 'credits' \|\| sceneKind === 'menu'/)
  assert.match(source, /noteSuppress\('wake', 'scene:' \+ sceneKind\)/)
  assert.match(source, /noteSuppress\('banter', 'scene:' \+ sceneKind\)/)
})

test('revelation style is appended to the wake instruction', () => {
  assert.match(source, /sceneKind === 'revelation'/)
  assert.match(source, /const sceneStyle = classifyScene\(/)
  assert.match(source, /const instruction = \(selectedInstruction !== '' \? selectedInstruction : defaultInstruction\) \+ ' ' \+ sceneStyle/)
})
