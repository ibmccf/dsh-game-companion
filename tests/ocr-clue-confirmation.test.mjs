import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOcrClueConfirmation as create } from '../lib/ocr-clue-confirmation.js'

const base = { contextId: 'video-a', sceneId: '1', region: 'band', text: '2413', frame: 'a.png', at: 1000, score: 0.8, insideVideo: true }
const next = { ...base, at: 2000, frame: 'b.png' }

test('two eligible distinct frames within the same region, scene and source', () => {
  const observe = create()
  assert.equal(observe(base), false)
  assert.equal(observe(base), false)
  assert.equal(observe({ ...next, frame: base.frame }), false)
  assert.equal(observe({ ...next, region: 'band-single' }), true)
  assert.equal(observe(next), false)
})

test('low confidence, stale samples and unrelated scenes or regions do not confirm', () => {
  for (const mismatch of [{ contextId: 'video-b' }, { sceneId: '2' }, { region: 'clue' }, { at: 60_000 }, { score: 0.79 }, { text: '2414' }]) {
    const observe = create()
    assert.equal(observe(base), false)
    assert.equal(observe({ ...next, ...mismatch }), false)
  }
  const observe = create()
  assert.equal(observe({ ...base, score: 0.79 }), false)
  assert.equal(observe(next), false)
})

test('shape-risk and unverified bare numerals remain candidates; labeled values can pass', () => {
  for (const [text, insideVideo] of [['1111', true], ['0100', true], ['1080', true], ['2413', false], ['AAAA', true]]) {
    const observe = create()
    assert.equal(observe({ ...base, text, insideVideo }), false)
    assert.equal(observe({ ...next, text, insideVideo }), false)
  }
  const observe = create()
  assert.equal(observe({ ...base, text: '门牌 1111', insideVideo: false }), false)
  assert.equal(observe({ ...next, text: '门牌 1111', insideVideo: false }), true)
})

test('both OCR paths use the common gate before digest or wake; manual entry is separate', () => {
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(host, /recordClueLine\(text, at, label,/)
  assert.match(host, /recordClueLine\(line\.text, scanned\.capture\.sampledAt, 'clue'/)
  const body = host.slice(host.indexOf('function recordClueLine'), host.indexOf('const NARRATIVE_CLUE_GAP_MS'))
  assert.match(body, /appendEvidenceLog\(evidenceEntry\)[\s\S]*?!confirmOcrClue\([\s\S]*?return[\s\S]*?watcher\.puzzle\.clues\.push/)
  const manual = host.slice(host.indexOf("name: 'game_clues'"), host.indexOf("name: 'game_puzzle'"))
  assert.match(manual, /const result = upsertClue\(/)
  assert.doesNotMatch(manual, /confirmOcrClue/)
})
