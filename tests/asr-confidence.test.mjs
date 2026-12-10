/** Per-video hotwords and low-confidence ASR policy. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const source = readFileSync(join(root, 'index.js'), 'utf8')
const client = readFileSync(join(root, 'client', 'client.js'), 'utf8')
const asr = readFileSync(join(root, 'audio', 'asr.py'), 'utf8')
const runtime = readFileSync(join(root, 'audio', 'asr_runtime.py'), 'utf8')

test('per-video hotwords are opt-in and exposed in the settings page', () => {
  assert.match(source, /asrHotwordsByVideo: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /action: 'hotwords'/)
  assert.match(source, /saveVideoHotwords\(/)
  assert.match(client, /当前视频独立热词/)
})

test('ASR confidence is produced by the sidecar and carried into events', () => {
  assert.match(asr, /"confidence": round/)
  assert.match(runtime, /event\["confidence"\] = float\(result\.get\("confidence"/)
  assert.match(source, /heard\.lowConfidence = true/)
  assert.match(source, /if \(!heard\.lowConfidence\) maybeRecordNarrativeClue/)
})

test('low-confidence lines are marked in prompts and skipped for auto-memory', () => {
  assert.match(source, /speechPolicy\(route, \{ trusted: observedAudioTrusted\(\), confidence, floor: asrMinConfidence\(\), selfEcho \}\)/)
  assert.match(source, /if \(storyEligible\) \{\s*\/\/ The source matters:[\s\S]*?noteCandidateText\(text, 'asr'\)/)
  assert.match(source, /!line\.lowConfidence && !isEchoOfSelf/)
})
