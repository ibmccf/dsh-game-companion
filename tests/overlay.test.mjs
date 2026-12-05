/**
 * Overlay policies: the puzzle layer may add and suppress, never rewrite.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  banterAllowed,
  chooseNotice,
  composePrompt,
  noticePriority,
  ocrLockDecision,
  pickLookWidth,
  resolveBanterPolicy,
  resolveOcrPriority,
  resolveWakePolicy,
  wakeAllowed,
} from '../lib/overlay.js'

test('unknown policy values fall back to the overlay defaults', () => {
  assert.equal(resolveWakePolicy(undefined), 'coexist')
  assert.equal(resolveWakePolicy('shout'), 'coexist')
  assert.equal(resolveBanterPolicy(''), 'defer')
  assert.equal(resolveOcrPriority('both'), 'subtitle')
})

test('the priority ladder is player > puzzle > wake > banter', () => {
  assert.ok(noticePriority('player') > noticePriority('puzzle'))
  assert.ok(noticePriority('puzzle') > noticePriority('wake'))
  assert.ok(noticePriority('wake') > noticePriority('banter'))
  assert.equal(noticePriority('unknown'), 0)
})

test('only the highest-priority candidate is sent, the rest are dropped with a reason', () => {
  const { winner, dropped } = chooseNotice([
    { kind: 'banter', at: 3, text: 'joke' },
    { kind: 'wake', at: 2, text: 'look' },
    { kind: 'puzzle', at: 3, text: 'clue' },
  ])
  assert.equal(winner.kind, 'puzzle')
  assert.deepEqual(dropped.map((item) => item.kind).sort(), ['banter', 'wake'])
  for (const item of dropped) assert.match(item.reason, /^priority:/)
})

test('ties inside one priority go to the older candidate', () => {
  const { winner } = chooseNotice([
    { kind: 'wake', at: 30, text: 'late' },
    { kind: 'wake', at: 10, text: 'early' },
  ])
  assert.equal(winner.text, 'early')
})

test('an empty candidate list sends nothing', () => {
  assert.deepEqual(chooseNotice([]), { winner: null, dropped: [] })
  assert.deepEqual(chooseNotice(null), { winner: null, dropped: [] })
})

test('coexist always allows a wake; passive always suppresses it', () => {
  assert.equal(wakeAllowed({ policy: 'coexist', kind: 'overlay', now: 1000, minGapMs: 20_000 }).allowed, true)
  const passive = wakeAllowed({ policy: 'passive', kind: 'cut', now: 1000 })
  assert.equal(passive.allowed, false)
  assert.equal(passive.reason, 'policy:passive')
})

test('quiet only allows real scene changes and doubles the gap', () => {
  assert.equal(wakeAllowed({ policy: 'quiet', kind: 'overlay', now: 1000 }).allowed, false)
  assert.equal(wakeAllowed({ policy: 'quiet', kind: 'cut', now: 1000, lastSentAt: 900, minGapMs: 20_000 }).allowed, false)
  assert.equal(wakeAllowed({ policy: 'quiet', kind: 'cut', now: 50_000, lastSentAt: 1000, minGapMs: 20_000 }).allowed, true)
  assert.equal(wakeAllowed({ policy: 'quiet', kind: 'cut', now: 1000, minGapMs: 20_000 }).gapMs, 40_000)
  // Doubling also applies when the caller already decided the mix is tense.
  assert.equal(wakeAllowed({ policy: 'coexist', kind: 'cut', now: 1000, minGapMs: 20_000, doubled: true }).gapMs, 40_000)
})

test('banter keep never yields; off always does', () => {
  assert.equal(banterAllowed({ policy: 'keep', now: 100, lastPuzzleChangeAt: 99 }).allowed, true)
  assert.equal(banterAllowed({ policy: 'off', now: 100 }).allowed, false)
})

test('banter defer yields to a fresh puzzle event or a fresh player ask', () => {
  const now = 1_000_000
  assert.equal(banterAllowed({ policy: 'defer', now, lastPuzzleChangeAt: now - 10_000 }).allowed, false)
  assert.equal(banterAllowed({ policy: 'defer', now, lastPlayerAskAt: now - 10_000 }).allowed, false)
  assert.equal(banterAllowed({ policy: 'defer', now, lastPuzzleChangeAt: now - 200_000 }).allowed, true)
})

test('prompt composition keeps the base byte-for-byte', () => {
  const base = '你是陪看搭子。只说当下这一下。'
  const composed = composePrompt({ base, appendix: '【解谜附录】', budget: 100 })
  assert.ok(composed.text.startsWith(base))
  assert.ok(composed.text.includes('【解谜附录】'))
  assert.equal(composed.trimmed, false)
})

test('prompt composition trims the appendix, never the base', () => {
  const base = 'BASE-CONTRACT'
  const appendix = '附录'.repeat(100)
  const composed = composePrompt({ base, appendix, budget: 20 })
  assert.ok(composed.text.startsWith(base))
  assert.ok(composed.appendixChars <= 20)
  assert.equal(composed.trimmed, true)
})

test('budget 0 drops the appendix entirely', () => {
  const composed = composePrompt({ base: 'B', appendix: 'A', budget: 0 })
  assert.equal(composed.text, 'B')
  assert.equal(composed.appendixChars, 0)
})

test('look width keeps the watch default at 640 and raises it only on request', () => {
  assert.equal(pickLookWidth({ configuredWidth: 1280 }), 640)
  assert.equal(pickLookWidth({ hd: true, configuredWidth: 1280 }), 1280)
  assert.equal(pickLookWidth({ forClue: true, configuredWidth: 1280 }), 1280)
  assert.equal(pickLookWidth({ maxWidth: 900, configuredWidth: 1280 }), 900)
  assert.equal(pickLookWidth({ configuredWidth: 400 }), 400)
})

test('a scan never preempts a subtitle pass; a subtitle yields only under clue priority', () => {
  assert.deepEqual(ocrLockDecision({ owner: 'clue', holder: null }), { acquire: true, reason: '' })
  assert.equal(ocrLockDecision({ owner: 'clue', holder: 'subtitle' }).reason, 'scan-skip')
  assert.equal(ocrLockDecision({ owner: 'subtitle', holder: 'clue', priority: 'subtitle' }).reason, 'subtitle-busy')
  assert.equal(ocrLockDecision({ owner: 'subtitle', holder: 'clue', priority: 'clue' }).reason, 'subtitle-yield')
  assert.equal(ocrLockDecision({ owner: 'subtitle', holder: 'subtitle' }).acquire, false)
})
