import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SILENT_REVIEW_LIMITS as limits, buildSilentReviewSnapshot, buildSilentReviewMessages,
  createSilentReview, parseSilentReviewResult, renderSilentReviewNote,
} from '../lib/silent-review.js'

const settled = { clues: [], review: [] }
const answer = (value = settled) => ({ finishReason: 'stop', text: JSON.stringify(value) })
const fact = (text, refs) => ({ kind: '事实', text, refs })
const defer = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture(run = () => answer(), callbacks = {}) {
  let time = 0
  let id = 0
  const timers = new Map()
  const calls = [], decisions = []
  const context = { enabled: true, sourceKey: 'scene-1', busy: false }
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const review = createSilentReview({
    now: () => time,
    setTimer(fn, ms) { timers.set(++id, { fn, at: time + ms }); return id },
    clearTimer(key) { timers.delete(key) },
    getContext: () => context,
    run(call) { calls.push(call); return run(call, calls.length) },
    onDecision(entry) { decisions.push(entry) },
    ...callbacks,
  })
  async function tick(ms) {
    const until = time + ms
    let iterations = 0
    while (true) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > until) break
      assert.ok(++iterations < 200, 'scheduler must not spin')
      const [key, timer] = next
      timers.delete(key)
      time = timer.at
      timer.fn()
      await flush()
    }
    time = until
    await flush()
  }
  const line = (text, score = 0, extra = {}) => review.addEvidence({ text, score, source: 'ocr', ...extra })
  const reply = (id, delivery = 'bubbleShown', text = `一句回复${id}`) => review.addReply({ id, text, delivery })
  return { review, context, calls, decisions, tick, line, reply, flush, timers }
}

const olderCandidate = { id: 'c_003', kind: 'clue', text: '镜子里有钥匙', evidenceIds: ['ev_000012'] }
const correction = { id: olderCandidate.id, action: 'correct', text: '钥匙在抽屉里', reason: '新台词明确说明位置', refs: ['e1'] }

test('proposals use one normal review and deliver the exact evidence context once', async () => {
  const deliveries = []
  const f = fixture(() => answer({ ...settled, corrections: [correction] }), {
    getReviewCandidates(snapshot) {
      assert.equal(snapshot.evidence[0].id, 'e1')
      return [olderCandidate, ...Array.from({ length: 20 }, (_, i) => ({ id: `extra-${i}`, kind: 'story', text: '新'.repeat(2000), extra: 'unbounded' }))]
    },
    onProposals(...args) {
      deliveries.push(args)
      return Promise.reject(new Error('delivery error'))
    },
  })
  f.line('钥匙在抽屉里', 60)
  await f.tick(2000)
  const [call] = f.calls
  assert.equal(f.calls.length, 1)
  assert.equal(f.decisions.at(-1).status, 'completed')
  assert.match(call.messages[0].content, /corrections/u)
  assert.ok(call.messages.reduce((bytes, { content }) => bytes + Buffer.byteLength(content), 0) <= limits.maxInputBytes)
  assert.equal(call.maxOutputTokens, limits.maxOutputTokens)
  assert.equal(call.snapshot.candidates.length, limits.maxReviewCandidates)
  assert.equal(call.snapshot.candidates[1].text.length, 80)
  assert.equal(call.snapshot.candidates[1].extra, undefined)
  assert.deepEqual(deliveries, [[[correction], call.snapshot.candidates, call.snapshot]])
})

test('proposal refs are restricted to current evidence or the targeted candidate’s old provenance for invalidation', () => {
  const snapshot = { evidence: [{ id: 'e1', source: 'ocr' }, { id: 'e2', source: 'cut' }], recentReplies: [],
    candidates: [olderCandidate, { id: 'other', evidenceIds: ['ev_000013'] }] }
  const parse = (...corrections) => parseSilentReviewResult(answer({ ...settled, corrections }), snapshot)
  assert.deepEqual(parse(correction).corrections, [correction])
  const invalidate = { ...correction, action: 'invalidate', text: '', refs: ['ev_000012'] }
  assert.deepEqual(parse(invalidate).corrections, [invalidate])
  assert.equal(parse({ ...invalidate, refs: ['ev_000013'] }), null)
  assert.equal(parse({ ...correction, refs: ['ev_000012'] }), null)
  assert.equal(parse({ ...correction, refs: ['e2'] }), null)
  assert.equal(parse({ ...correction, refs: ['e1', 'e1'] }), null)
  assert.equal(parse({ ...correction, id: 'unknown' }), null)
  assert.equal(parse({ ...correction, reason: '过'.repeat(41) }), null)
  assert.equal(parse(correction, invalidate), null)
})

test('busy or changed foreground suppresses late proposals and candidate errors preserve normal review', async () => {
  for (const change of [{ busy: true }, { sourceKey: 'new-source' }]) {
    const request = defer()
    const received = []
    const f = fixture(() => request.promise, { getReviewCandidates: () => [olderCandidate], onProposals: (...args) => received.push(args) })
    f.line('钥匙在抽屉里', 60)
    await f.tick(2000)
    Object.assign(f.context, change)
    request.resolve(answer({ ...settled, corrections: [correction] }))
    await f.flush()
    assert.deepEqual(received, [])
    assert.equal(f.decisions.at(-1).status, 'cancelled')
  }
  const f = fixture(() => answer(), { getReviewCandidates() { throw new Error('candidate error') } })
  f.line('钥匙在抽屉里', 60)
  await f.tick(2000)
  assert.equal(f.calls[0].snapshot.candidates, undefined)
  assert.equal(f.decisions.at(-1).status, 'completed')
})

test('strong/structured beats wait 2s, merge follow-up text and collapse cross-source duplicates', async () => {
  const f = fixture()
  f.line('钥匙藏在镜子里。', 60, { evidenceIds: ['ocr-123'] })
  await f.tick(500)
  assert.equal(f.line('钥匙藏在镜子里', 56, { source: 'asr', evidenceIds: ['asr-456'] }), false)
  f.line('它还是打不开', 25)
  await f.tick(1499)
  assert.equal(f.calls.length, 0)
  await f.tick(1)
  assert.equal(f.calls[0].snapshot.reason, 'clue')
  assert.equal(f.calls[0].snapshot.evidence.length, 2)
  assert.deepEqual(f.calls[0].snapshot.evidence[0].evidenceIds, ['ocr-123', 'asr-456'])
  await f.tick(30_000)
  f.line('甲乙丙', 0, { source: 'clue', structured: true, filterReason: 'too-short' })
  await f.tick(2000)
  assert.equal(f.calls[1].snapshot.reason, 'clue')
  await f.tick(45_000)
  f.line('甲乙丙', 0, { source: 'clue', structured: true, filterReason: 'too-short' })
  await f.tick(2000)
  assert.equal(f.calls.length, 2)
})

test('dialogue requires three distinct valid lines and one scoring 25; new dialogue postpones review', async () => {
  const f = fixture()
  f.line('第一条有效字幕', 25)
  f.line('第一条有效字幕！', 26, { source: 'asr' })
  f.line('第二条有效字幕')
  f.line('玩家麦克风不应出现', 99, { lowConfidence: true })
  f.line('播放器以外不应出现', 99, { insideVideo: false })
  await f.tick(4000)
  assert.equal(f.calls.length, 0)
  f.line('第三条有效字幕')
  await f.tick(2000)
  f.line('第四条有效字幕')
  await f.tick(3999)
  assert.equal(f.calls.length, 0)
  await f.tick(1)
  assert.equal(f.calls[0].snapshot.reason, 'dialogue')
  assert.equal(f.calls[0].snapshot.evidence.length, 4)
})

test('rapid cuts alone do nothing; cuts with an unprocessed segment settle from the latest cut', async () => {
  const f = fixture()
  f.review.addVisual({ kind: 'cut', text: 'discard untrusted cut text' })
  await f.tick(3000)
  assert.equal(f.calls.length, 0)
  f.line('留在上一段的第一条')
  f.line('留在上一段的第二条')
  f.review.addVisual({ kind: 'cut' })
  await f.tick(2500)
  f.review.addVisual({ kind: 'cut' })
  await f.tick(2999)
  assert.equal(f.calls.length, 0)
  await f.tick(1)
  assert.equal(f.calls[0].snapshot.reason, 'cut')
  assert.equal(f.calls[0].snapshot.evidence.filter((item) => item.source === 'cut').length, 2)
  assert.equal(f.calls[0].snapshot.evidence.filter((item) => item.source === 'ocr').length, 2)
})

test('a ready clue outranks settled dialogue and cut, and can proceed during continuous cuts', async () => {
  const f = fixture()
  f.context.busy = true
  f.line('第一条台词')
  f.line('第二条台词', 25)
  f.line('第三条台词')
  await f.tick(1000)
  f.review.addVisual({ kind: 'cut' })
  f.line('重要剧情线索', 60)
  await f.tick(4500)
  f.review.addVisual({ kind: 'cut' })
  f.context.busy = false
  f.review.wake()
  await f.flush()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].snapshot.reason, 'clue')
})

test('reply fallback only counts distinct actual deliveries, then waits five seconds and foreground idle', async () => {
  const f = fixture()
  assert.equal(f.reply('queued', 'queued'), false)
  f.reply('skip', 'bubbleShown', '无')
  f.reply('one', 'backendAccepted', '第一段')
  f.reply('one', 'speechStarted', '第二段')
  f.reply('two')
  await f.tick(5000)
  assert.equal(f.calls.length, 0)
  f.context.busy = true
  f.reply('three')
  await f.tick(5000)
  assert.equal(f.calls.length, 0)
  f.context.busy = false
  f.review.wake()
  await f.flush()
  assert.equal(f.calls[0].snapshot.reason, 'reply')
  assert.deepEqual(f.calls[0].snapshot.evidence, [])
  assert.deepEqual(f.calls[0].snapshot.recentReplies.map((row) => row.delivery), ['speechStarted', 'bubbleShown', 'bubbleShown'])
  assert.equal(f.calls[0].snapshot.recentReplies[0].text, '第一段 第二段')
})

test('player voice deferral rechecks once at the latest deadline without an idle event', async () => {
  const f = fixture()
  f.line('语音期间不能整理的线索', 60)
  f.review.deferUntil(6000)
  await f.tick(4000)
  f.review.deferUntil(7000)
  await f.tick(2999)
  assert.equal(f.calls.length, 0)
  await f.tick(1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.timers.size, 0)
})

test('one candidate expires twenty seconds after qualification; later additions do not renew it', async () => {
  const f = fixture()
  f.context.busy = true
  f.line('第一条强线索', 60)
  await f.tick(19_000)
  f.line('合并进来的强线索', 60)
  await f.tick(1000)
  f.context.busy = false
  f.review.wake()
  await f.tick(100)
  assert.equal(f.calls.length, 0)
  assert.equal(f.decisions[0].detail, 'expired')
  f.line('过期后新来的强线索', 60)
  await f.tick(2000)
  assert.equal(f.calls[0].snapshot.evidence.length, 1)
})

test('30s cooldown merges a fresh candidate, and six attempts per ten minutes include failures', async () => {
  const f = fixture((_call, n) => n === 1 ? Promise.reject(new Error('fake failure')) : answer())
  f.line('线索一', 60)
  await f.tick(2000)
  await f.tick(20_000)
  f.line('线索二', 60)
  await f.tick(9999)
  assert.equal(f.calls.length, 1)
  await f.tick(1)
  assert.equal(f.calls.length, 2)
  for (let n = 3; n <= 6; n++) {
    await f.tick(28_000)
    f.line(`结构化剧本线索${n}`, 60)
    await f.tick(2000)
  }
  assert.equal(f.calls.length, 6)
  await f.tick(28_000)
  f.line('中途被限额丢弃', 60)
  await f.tick(20_000)
  assert.equal(f.calls.length, 6)
  await f.tick(400_000)
  f.line('恢复窗口后的新线索', 60)
  await f.tick(1999)
  assert.equal(f.calls.length, 6)
  await f.tick(1)
  assert.equal(f.calls.length, 7)
  assert.deepEqual(f.calls.at(-1).snapshot.evidence.map((row) => row.text), ['恢复窗口后的新线索'])
})

test('429 adds a silent-only 120s backoff without retrying the same evidence', async () => {
  const f = fixture((_call, n) => n === 1 ? Promise.reject({ response: { status: 429 } }) : answer())
  f.line('供应商拒绝的线索', 60)
  await f.tick(2000)
  assert.equal(f.decisions[0].detail, 'rate-limit')
  await f.tick(110_000)
  f.line('过十秒才能处理的线索', 60)
  await f.tick(9999)
  assert.equal(f.calls.length, 1)
  await f.tick(1)
  assert.deepEqual(f.calls[1].snapshot.evidence.map((row) => row.text), ['过十秒才能处理的线索'])
})

test('pending model never blocks foreground, cancellation and source change fence late writes, and adapters do not overlap', async () => {
  const late = defer()
  const f = fixture((_call, n) => n === 1 ? late.promise : answer())
  f.line('属于旧场景的强线索', 60)
  await f.tick(2000)
  const [first] = f.calls
  f.context.busy = true
  f.review.interrupt()
  assert.equal(first.signal.aborted, true)
  assert.equal(f.decisions[0].status, 'cancelled')
  f.context.busy = false
  f.context.sourceKey = 'scene-2'
  assert.equal(f.review.renderNote(), '')
  await f.tick(29_000)
  f.line('属于新场景的强线索', 60)
  await f.tick(3000)
  assert.equal(f.calls.length, 1)
  late.resolve(answer({ clues: [fact('旧场景', ['e1'])], review: [] }))
  await f.flush()
  assert.equal(f.review.renderNote(), '')
  await f.tick(0)
  assert.equal(f.calls.length, 2)
  assert.deepEqual(f.calls[1].snapshot.evidence.map((row) => row.text), ['属于新场景的强线索'])
})

test('timeout / malformed JSON keep old note, explicit empty clears it, and disable clears synchronously', async () => {
  const late = defer()
  const f = fixture((_call, n) => [answer({ clues: [fact('第一条线索', ['e1'])], review: [] }), late.promise,
    { finishReason: 'stop', text: 'not JSON' }, answer()][n - 1])
  f.line('第一条线索', 60)
  assert.equal(f.review.renderNote(), '')
  await f.tick(2000)
  assert.match(f.review.renderNote(), /事实：第一条线索/)
  await f.tick(28_000)
  f.line('第二条线索', 60)
  await f.tick(7000)
  assert.equal(f.decisions[1].status, 'timeout')
  assert.equal(f.calls[1].signal.aborted, true)
  late.resolve(answer())
  await f.flush()
  assert.match(f.review.renderNote(), /第一条线索/)
  await f.tick(23_000)
  f.line('第三条线索', 60)
  await f.tick(2000)
  assert.equal(f.decisions[2].status, 'invalid')
  assert.match(f.review.renderNote(), /第一条线索/)
  await f.tick(28_000)
  f.line('第四条线索', 60)
  await f.tick(2000)
  assert.equal(f.review.renderNote(), '')
  f.context.enabled = false
  f.line('关闭期间不收录', 99)
  await f.tick(40_000)
  assert.equal(f.calls.length, 4)
  assert.equal(f.review.renderNote(), '')
})

test('snapshot enforces UTF-8 byte allowance, capped counts, chronology and trigger retention', () => {
  const now = 50_000
  const evidence = Array.from({ length: 15 }, (_, i) => ({ at: now - 10_000 + i, source: 'ocr', text: `${i}` + '汉'.repeat(400), trigger: i === 0, evidenceIds: ['证'.repeat(100)] }))
  const visual = Array.from({ length: 10 }, (_, i) => ({ at: now - i, kind: 'summary', text: '画'.repeat(180) }))
  const recentReplies = Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, at: now - i, text: '回'.repeat(130), delivery: 'speechStarted' }))
  const snapshot = buildSilentReviewSnapshot({ now, reason: 'clue', evidence, visual, recentReplies })
  const messages = buildSilentReviewMessages(snapshot)
  assert.deepEqual(Object.keys(JSON.parse(messages[1].content)), ['reason', 'previousNote', 'evidence', 'recentReplies'])
  assert.ok(messages.reduce((sum, row) => sum + Buffer.byteLength(row.content), 0) <= limits.maxInputBytes)
  assert.ok(snapshot.evidence.filter((row) => row.source === 'ocr').length <= 8)
  assert.ok(snapshot.evidence.filter((row) => row.source === 'visual').length <= 2)
  assert.ok(snapshot.evidence[0].text.startsWith('0'))
  assert.ok(snapshot.evidence.every((row, i) => !i || row.at >= snapshot.evidence[i - 1].at))
  assert.equal(snapshot.recentReplies.length, 3)
  assert.ok(snapshot.recentReplies.every((row) => [...row.text].length <= 100))
})

test('strict normal completion, reference domains, note evidence age and spoiler filtering', () => {
  const now = 1000
  const snapshot = buildSilentReviewSnapshot({ now, reason: 'cut', evidence: [{ at: 50, source: 'ocr', text: '实际台词' }],
    visual: [{ at: 100, kind: 'cut' }, { at: 150, kind: 'summary', text: '疑似重影' }],
    recentReplies: [{ id: 'real', at: 200, text: '真正回复', delivery: 'backendAccepted' }] })
  const result = answer({ clues: [fact('实际台词', ['e1', 'e2', 'e3'])], review: [{ text: '回应过这段', refs: ['r1'] }] })
  const note = parseSilentReviewResult(result, snapshot)
  assert.equal(note.clues[0].at, 50)
  assert.equal(note.review[0].at, 200)
  assert.match(renderSilentReviewNote(note, { now }), /^【场内短笔记】/)
  assert.doesNotMatch(renderSilentReviewNote(note, { now, rejectItem: (item) => item.text === '实际台词' }), /实际台词/)
  assert.equal(renderSilentReviewNote(note, { now: 180_200 }), '')
  const retained = buildSilentReviewSnapshot({ now: 180_049, reason: 'clue', previousNote: note })
  assert.equal(retained.previousNote.clues[0].at, 50)
  const kept = parseSilentReviewResult(answer({ clues: [fact('实际台词', ['n1'])], review: [] }), retained)
  assert.equal(renderSilentReviewNote(kept, { now: 180_050 }), '')
  const hypothetical = parseSilentReviewResult(answer({ clues: [{ kind: '待确认', text: '疑似重影', refs: ['e3'] }], review: [] }), snapshot)
  const carriedVisual = buildSilentReviewSnapshot({ now: 1001, reason: 'clue', previousNote: hypothetical })
  assert.equal(parseSilentReviewResult(answer({ clues: [fact('疑似重影', ['n1'])], review: [] }), carriedVisual), null)
  for (const invalid of [
    { ...result, finishReason: 'length' }, { ...result, toolCalls: [{}] }, { ...result, text: '```json\n{}\n```' },
    answer({ ...settled, extra: [] }), answer({ ...settled, clues: [fact('不知道', ['missing'])] }),
    answer({ ...settled, clues: [fact('不能拿回复当线索', ['r1'])] }),
    answer({ ...settled, clues: [fact('换镜不能说明剧情', ['e2'])] }),
    answer({ ...settled, clues: [fact('不能把画面摘要当事实', ['e3'])] }),
    answer({ ...settled, clues: [fact('界'.repeat(41), ['e1'])] }),
    answer({ ...settled, clues: [fact('多行\n内容', ['e1'])] }),
    answer({ ...settled, review: [{ text: '不能拿字幕当回复', refs: ['e1'] }] }),
  ]) assert.equal(parseSilentReviewResult(invalid, snapshot), null, invalid.text)
})
