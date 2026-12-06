/** One watermark line is not an end-credits sequence. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createSceneEvidence } from '../lib/scene-evidence.js'

test('a single caption watermark is not credits', () => {
  const evidence = createSceneEvidence()
  assert.equal(evidence.observe('字幕志愿者 杨茜茜', 10_000).confirmed, false)
  assert.equal(evidence.observe('字幕志愿者 杨茜茜', 12_000).confirmed, false)
})

test('two readings of the same caption are still one piece of evidence', () => {
  const evidence = createSceneEvidence()
  evidence.observe('字幕志愿者 杨茜茜', 10_000)
  const second = evidence.observe('中文字幕志愿者 杨茜茜', 11_000)
  assert.equal(second.confirmed, false)
  assert.equal(second.distinct, 1)
})

test('an audio transcript never confirms a scene on its own', () => {
  // 22:47:53.333: ASR "字幕志愿者 杨茜茜" at confidence 0.5992 set the scene to
  // credits and suppressed the wake for the face cut in the same second. A
  // watermark is exactly what a transcriber invents out of music, so audio must
  // not be able to suppress a wake without an on-screen reading.
  const evidence = createSceneEvidence()
  for (const at of [10_000, 10_500, 11_000]) {
    const result = evidence.observe('字幕志愿者 杨茜茜', at, { source: 'asr' })
    assert.equal(result.confirmed, false, 'audio alone at ' + at)
  }
})

test('a staff line heard only in audio does not confirm credits', () => {
  const evidence = createSceneEvidence()
  evidence.observe('制作者：栾婶', 10_000, { source: 'asr' })
  const result = evidence.observe('立绘|插图|封面：C。', 11_000, { source: 'asr' })
  assert.equal(result.confirmed, false)
})

test('an audio reading joins an on-screen one as the same line', () => {
  const evidence = createSceneEvidence()
  evidence.observe('制作者：栾婶', 10_000)
  const same = evidence.observe('制作者：栾婶', 10_500, { source: 'asr' })
  assert.equal(same.distinct, 1, 'the audio copy must not count twice')
  assert.equal(same.confirmed, false, 'one staff line is not two')
})

test('a staff list confirms credits', () => {
  const evidence = createSceneEvidence()
  assert.equal(evidence.observe('制作者：栾婶', 10_000).confirmed, false)
  const confirmed = evidence.observe('立绘|插图|封面：C。', 11_000)
  assert.equal(confirmed.confirmed, true)
  assert.equal(confirmed.kind, 'credits')
})

test('two weak ending-card lines do not confirm without a staff line', () => {
  const evidence = createSceneEvidence()
  evidence.observe('谢谢观看', 10_000)
  assert.equal(evidence.observe('谢谢大家', 10_500).confirmed, false)
})

test('evidence older than the window does not corroborate a new line', () => {
  const evidence = createSceneEvidence({ windowMs: 3000 })
  evidence.observe('制作者：栾婶', 10_000)
  assert.equal(evidence.observe('素材：系统自带', 20_000).confirmed, false)
})

test('save slots confirm a menu, and a normal question does not', () => {
  const evidence = createSceneEvidence()
  assert.equal(evidence.observe('存档 09', 10_000).confirmed, false)
  assert.equal(evidence.observe('无存档', 10_300).confirmed, true)
  evidence.reset()
  assert.equal(evidence.observe('在哪个位置保存存档？', 20_000).confirmed, false)
})

test('a title screen with start and continue confirms a menu', () => {
  const evidence = createSceneEvidence()
  evidence.observe('开始游戏', 10_000)
  assert.equal(evidence.observe('继续', 10_400).confirmed, true)
})
