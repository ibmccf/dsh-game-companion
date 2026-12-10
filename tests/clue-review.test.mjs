import test from 'node:test'
import assert from 'node:assert/strict'
import { clueEligibility } from '../lib/clue-eligibility.js'
import { clueSourceNoise, selectClueReviewCandidates, validateClueReviewChanges } from '../lib/clue-review.js'

const original = { clueId: 'c_001', kind: 'number', value: '2418', layer: 'observation', evidence: ['ev_001'] }
const ocr = (evId, text, overrides = {}) => ({ evId, text, source: 'ocr', region: 'clue', t: 20_000,
  frame: `${evId}.png`, ...overrides })

function review(clues, evidence, changes, puzzles = []) {
  const candidates = selectClueReviewCandidates({ clues, puzzles, evidence })
  return validateClueReviewChanges({ changes, candidates, clues, puzzles, evidence })
}

const quarantine = { action: 'quarantine', clueId: 'c_001', evidenceIds: ['ev_001'] }
const correct = { action: 'correct', clueId: 'c_001', evidenceIds: ['ev_002', 'ev_003'], value: '2413' }

test('source classification distinguishes external UI from potential in-game text', () => {
  assert.equal(clueSourceNoise(ocr('ev_001', 'https://www.bilibili.com/video/BV1TESTTEST1')), 'video-url')
  assert.equal(clueSourceNoise(ocr('ev_001', 'BV1TESTTEST1', { processName: 'chrome.exe' })), 'video-id')
  assert.equal(clueSourceNoise(ocr('ev_001', 'Search or type a URL', { processName: 'msedge.exe' })), 'browser-chrome')
  assert.equal(clueSourceNoise(ocr('ev_001', 'Door 2418', { region: 'address-bar' })), 'address-bar')
  assert.equal(clueSourceNoise(ocr('ev_001', 'Door 2418', { provenance: { insideVideo: false } })), 'outside-video')
  assert.equal(clueSourceNoise(ocr('ev_001', 'Door 2418', { region: 'full', processName: 'chrome.exe' })), '')
  assert.equal(clueSourceNoise(ocr('ev_001', 'BV1TESTTEST1')), '')
  assert.equal(clueSourceNoise(ocr('ev_001', 'BV1TESTTEST1', { processName: 'chrome.exe', insideVideo: true })), '')
  assert.equal(clueSourceNoise(ocr('ev_001', 'Door 2418', { source: 'asr', region: 'address-bar' })), '')
  assert.equal(clueEligibility('https://www.bilibili.com/video/BV1TESTTEST1').reason, 'video-url')
})

test('quarantine requires every original source and protects puzzle links', () => {
  const external = ocr('ev_001', '2418', { region: 'address-bar' })
  const other = ocr('ev_002', '2418')
  assert.equal(review([original], [external], [quarantine])[0].status, 'apply')
  const clue = { ...original, evidence: ['ev_001', 'ev_002'] }
  assert.equal(review([clue], [external, other], [quarantine])[0].reason, 'ambiguous-source')
  assert.equal(review([clue], [external], [quarantine])[0].reason, 'ambiguous-source')
  assert.equal(review([original], [external], [quarantine], [{ clues: ['c_001'] }])[0].reason, 'linked-clue')
})

test('review candidates and changes reject stale clues, fabricated references, and duplicate changes', () => {
  const evidence = [ocr('ev_001', '2418', { region: 'address-bar' })]
  const candidates = selectClueReviewCandidates({ clues: [original], evidence })
  const validate = (changes, clues = [original]) => validateClueReviewChanges({ changes, candidates, clues, evidence })
  assert.deepEqual(validate([{ ...quarantine, evidenceIds: ['ev_999'] }]), [])
  assert.deepEqual(validate([quarantine, quarantine]), [])
  assert.deepEqual(validate([quarantine], [{ ...original, evidence: ['ev_001', 'ev_002'] }]), [])
  assert.deepEqual(validate([quarantine], [{ ...original, status: 'quarantined' }]), [])
  assert.deepEqual(review([original], [...evidence, ...evidence], [quarantine]), [])
})

test('correction requires independent corroboration in a verified shared scene and token slot', () => {
  const context = { contextId: 'capture-1', sceneId: 'door-2', insideVideo: true }
  const bad = ocr('ev_001', 'Door code 2418', { ...context, score: 0.64 })
  const good1 = ocr('ev_002', 'Door code 2413', { ...context, score: 0.9, t: 21_000 })
  const good2 = ocr('ev_003', 'Door code 2413', { ...context, score: 0.91, t: 22_000 })
  assert.equal(review([original], [bad, good1, good2], [correct])[0].status, 'apply')
  assert.equal(review([original], [bad, good1, { ...good2, frame: good1.frame }], [correct])[0].reason, 'ambiguous-ocr')
  assert.equal(review([original], [bad, good1, { ...good2, text: 'Room code 2413' }], [correct])[0].reason, 'ambiguous-ocr')
  assert.equal(review([original], [bad, good1, { ...good2, sceneId: undefined }], [correct])[0].reason, 'ambiguous-ocr')
  assert.equal(review([original], [bad, good1, good2], [correct], [{ clues: ['c_001'] }])[0].reason, 'linked-clue')
  assert.equal(review([original, { ...original, clueId: 'c_002', value: '2413' }], [bad, good1, good2], [correct])[0].reason, 'duplicate-value')
  const disagree = ocr('ev_004', 'Door code 2418', { ...context, score: 0.9, t: 23_000 })
  assert.equal(review([original], [bad, good1, good2, disagree], [correct])[0].reason, 'ambiguous-ocr')
})
