/**
 * Action caption branch: observation-only descriptions behind injectable
 * transports. No Python, no Ollama, no network in this file.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildCaptionText,
  captionSettings,
  createActionCaption,
  parseCaptionContent,
} from '../lib/action-caption.js'
import { formatActionBlock } from '../lib/wake-input.js'

const OK_JSON = JSON.stringify({ person: true, who: '金发女孩', verb: '涂鸦', object: '墙', place: '走廊', confidence: 0.7 })

function harness(overrides = {}) {
  const calls = { strip: 0, local: 0, cloud: 0, copies: [], removed: [], mkdirs: [] }
  const logs = []
  let clock = 1000000
  const caption = createActionCaption({
    settings: { actionCaption: 'shadow', actionCaptionModel: 'qwen3-vl:2b-instruct', ...(overrides.settings ?? {}) },
    strip: overrides.strip ?? (async (req) => {
      calls.strip += 1
      return { ok: true, path: req.out, picked: req.frames.map((f) => f.seq), width: 1280, height: 396 }
    }),
    localDescribe: overrides.localDescribe ?? (async () => {
      calls.local += 1
      return { ok: true, content: overrides.localContent ?? OK_JSON }
    }),
    cloudDescribe: overrides.cloudDescribe ?? (async () => {
      calls.cloud += 1
      return { ok: true, content: OK_JSON, bytes: 1234 }
    }),
    logger: (record) => logs.push(record),
    now: () => clock,
    mkdir: overrides.mkdir ?? (async (path) => { calls.mkdirs?.push(path) }),
    copyFile: overrides.copyFile ?? (async (src, dst) => { calls.copies.push([src, dst]) }),
    readStrip: async () => ({ base64: 'AAAA', bytes: 3 }),
    removeFile: async (path) => { calls.removed.push(path) },
    captionDir: 'cap',
  })
  return { caption, calls, logs, advance(ms) { clock += ms } }
}

function candidate(id, startMs = 10000, extra = {}) {
  return { candidateId: id, startMs, endMs: startMs + 3000, epoch: 1, ...extra }
}
function frames() {
  return [1, 2, 3].map((seq) => ({ seq, ms: 10000 + seq * 1000, path: 'raw/f' + seq + '.jpg' }))
}

test('settings default to off and clamp ranges', () => {
  const d = captionSettings({})
  assert.equal(d.actionCaption, 'off')
  assert.equal(d.actionCaptionBackend, 'local')
  assert.equal(d.actionCaptionStripFrames, 8)
  const c = captionSettings({ actionCaption: 'on', actionCaptionMaxPer10Min: 999, actionCaptionTimeoutMs: 1, actionCaptionStripFrames: 2 })
  assert.equal(c.actionCaptionMaxPer10Min, 60)
  assert.equal(c.actionCaptionTimeoutMs, 1000)
  assert.equal(c.actionCaptionStripFrames, 4)
})

test('off makes zero strip/describe calls', async () => {
  const { caption, calls } = harness({ settings: { actionCaption: 'off' } })
  const result = await caption.submit(candidate('a-1'), { frames: frames(), epoch: 1 })
  assert.equal(result.status, 'skipped:off')
  assert.equal(calls.strip, 0)
  assert.equal(calls.local, 0)
})

test('ok path assembles text, frame refs, and logs never carry the text', async () => {
  const { caption, calls, logs } = harness({ localContent: '```json\n' + OK_JSON + '\n```' })
  const result = await caption.submit(candidate('a-17'), { frames: frames(), epoch: 1 })
  assert.equal(result.status, 'ok')
  assert.equal(result.text, '金发女孩在走廊的墙涂鸦')
  assert.ok(result.text.length <= 30)
  assert.deepEqual(result.frameRefs, [1, 2, 3])
  assert.equal(result.confidence, 0.7)
  assert.equal(calls.strip, 1)
  assert.equal(calls.local, 1)
  assert.equal(calls.copies.length, 3, 'frames are copied out of the ring before strip')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls.removed.length, 4, 'copies and strip are deleted by default')
  assert.equal(JSON.stringify(logs).includes('金发女孩'), false, 'description text must not reach logs')
  assert.equal(JSON.stringify(logs).includes('涂鸦'), false)
  assert.equal(logs.at(-1).captionLen, result.text.length)
})

test('person=false and unparseable replies become explicit skips, not injections', async () => {
  const noPerson = harness({ localContent: JSON.stringify({ person: false }) })
  const r1 = await noPerson.caption.submit(candidate('a-1'), { frames: frames(), epoch: 1 })
  assert.equal(r1.status, 'skipped:no-person')
  assert.equal(r1.text, undefined)
  const garbage = harness({ localContent: 'I see a nice corridor.' })
  const r2 = await garbage.caption.submit(candidate('a-2'), { frames: frames(), epoch: 1 })
  assert.equal(r2.status, 'skipped:parse')
})

test('same who+verb+object within 120s is a duplicate; later is allowed', async () => {
  const { caption } = harness()
  const first = await caption.submit(candidate('a-1', 10000), { frames: frames(), epoch: 1 })
  assert.equal(first.status, 'ok')
  const dup = await caption.submit(candidate('a-2', 60000), { frames: frames(), epoch: 1 })
  assert.equal(dup.status, 'skipped:duplicate')
  const later = await caption.submit(candidate('a-3', 200000), { frames: frames(), epoch: 1 })
  assert.equal(later.status, 'ok')
})

test('quota caps describe calls per backend window', async () => {
  const { caption, calls } = harness({ settings: { actionCaptionMaxPer10Min: 1 } })
  const first = await caption.submit(candidate('a-1', 10000), { frames: frames(), epoch: 1 })
  assert.equal(first.status, 'ok')
  const second = await caption.submit(candidate('a-2', 200000), { frames: frames(), epoch: 1 })
  assert.equal(second.status, 'skipped:quota')
  assert.equal(calls.local, 1)
})

test('strip failure degrades to skipped:strip; failed copies fall back to the original frames', async () => {
  const stripFail = harness({ strip: async () => ({ ok: false, error: 'no frames' }) })
  const r1 = await stripFail.caption.submit(candidate('a-1'), { frames: frames(), epoch: 1 })
  assert.equal(r1.status, 'skipped:strip')
  assert.equal(typeof r1.detail, 'string')
  assert.equal(stripFail.calls.local, 0)
  // 拿不到副本不等于看不见帧：环上的原图还在，就照常合成。
  const copyFail = harness({ copyFile: async () => { throw new Error('ring gone') } })
  const r2 = await copyFail.caption.submit(candidate('a-2'), { frames: frames(), epoch: 1 })
  assert.equal(r2.status, 'ok')
  assert.equal(copyFail.calls.local, 1)
  // 真的一个可用路径都没有时才放弃。
  const noPaths = harness()
  const r3 = await noPaths.caption.submit(candidate('a-3'), {
    frames: [{ seq: 1, ms: 1000, path: '' }, { seq: 2, ms: 2000 }], epoch: 1,
  })
  assert.equal(r3.status, 'skipped:strip')
  assert.equal(noPaths.calls.strip, 0)
})

test('a hanging describe is abandoned as skipped:timeout, never retried', async () => {
  let localCalls = 0
  const { caption } = harness({
    settings: { actionCaptionTimeoutMs: 1000 },
    localDescribe: () => { localCalls += 1; return new Promise(() => {}) },
  })
  const result = await caption.submit(candidate('a-1'), { frames: frames(), epoch: 1 })
  assert.equal(result.status, 'skipped:timeout')
  assert.equal(localCalls, 1)
})

test('concurrency is one: a third submit disowns the oldest waiting job as busy', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let localCalls = 0
  const { caption } = harness({
    localDescribe: async () => { localCalls += 1; await gate; return { ok: true, content: OK_JSON } },
  })
  const p1 = caption.submit(candidate('a-1', 10000), { frames: frames(), epoch: 1 })
  const p2 = caption.submit(candidate('a-2', 200000), { frames: frames(), epoch: 1 })
  const p3 = caption.submit(candidate('a-3', 400000), { frames: frames(), epoch: 1 })
  const r2 = await p2
  assert.equal(r2.status, 'skipped:busy')
  release()
  assert.equal((await p1).status, 'ok')
  assert.equal((await p3).status, 'ok')
  assert.equal(localCalls, 2)
})

test('epoch change aborts in-flight work and late results are discarded', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { caption } = harness({
    localDescribe: async () => { await gate; return { ok: true, content: OK_JSON } },
  })
  const pending = caption.submit(candidate('a-1'), { frames: frames(), epoch: 1 })
  caption.setEpoch(2)
  release()
  const result = await pending
  assert.equal(result.status, 'skipped:stale-epoch')
  assert.equal(result.text, undefined)
})

test('cloud backend routes through cloudDescribe with only strip bytes', async () => {
  let seen = null
  const { caption, calls } = harness({
    settings: { actionCaptionBackend: 'cloud' },
    cloudDescribe: async (input) => { seen = input; return { ok: true, content: OK_JSON, bytes: 3 } },
  })
  const result = await caption.submit(candidate('a-9'), { frames: frames(), epoch: 1, capture: { captureMode: 'window', hasCaptureRect: false } })
  assert.equal(result.status, 'ok')
  assert.equal(result.backend, 'cloud')
  assert.equal(seen.imageBase64, 'AAAA')
  assert.equal(calls.local, 0)
})

test('parse helpers: repair pass and text budget', () => {
  const parsed = parseCaptionContent('noise ```json ' + OK_JSON + ' tail')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.fields.who, '金发女孩')
  const long = buildCaptionText({ who: 'a'.repeat(24), verb: '做事', object: 'b'.repeat(24), place: 'c'.repeat(24) })
  assert.ok(long.length <= 30)
})

test('wake action block renders at most 2 lines and empty input renders empty', () => {
  assert.equal(formatActionBlock([]), '')
  assert.equal(formatActionBlock([{ status: 'skipped:quota', startMs: 1, endMs: 2, text: '不应出现' }]), '')
  const block = formatActionBlock([
    { status: 'ok', startMs: 18400, endMs: 19200, text: '金发女孩在走廊的墙涂鸦' },
    { status: 'ok', startMs: 22100, endMs: 23500, text: '她推门走进走廊' },
    { status: 'ok', startMs: 30000, endMs: 31000, text: '第三条不应出现' },
  ])
  assert.match(block, /【动作（视觉支路描述，模型输出，非事实）】/)
  assert.match(block, /- 22\.1–23\.5s 她推门走进走廊/)
  assert.match(block, /- 30\.0–31\.0s 第三条不应出现/, 'newest two win')
  assert.equal(block.includes('金发女孩在走廊的墙涂鸦'), false, 'oldest caption falls out of the 2-item window')
})
