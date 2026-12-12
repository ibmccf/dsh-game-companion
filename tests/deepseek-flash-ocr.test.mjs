import test from 'node:test'
import assert from 'node:assert/strict'
import { createFlashOcr, FLASH_FRAME_MAX_AGE_MS, FLASH_FRAME_MAX_BYTES, FLASH_FRAME_MAX_LINES, FLASH_OCR_MAX_AGE_MS, FLASH_OCR_MAX_BYTES, FLASH_OCR_MIN_GAP_MS, isFlashSubtitleCrop, flashSubtitleCrop, matchesFlashSubtitleCrop } from '../lib/deepseek-flash-ocr.js'

function png(width = 640, height = 160, tag = 0) {
  const image = Buffer.alloc(33, tag)
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  image.writeUInt32BE(13, 8)
  image.write('IHDR', 12)
  image.writeUInt32BE(width, 16)
  image.writeUInt32BE(height, 20)
  return image
}
function reply(content, finish_reason = 'stop') {
  return { choices: [{ finish_reason, message: { content } }] }
}
const sample = (sampledAt) => ({ sampledAt, stillCurrent: () => true })

test('uses the official Flash vision request and preserves visible subtitle punctuation', async () => {
  const ctx = {}
  const image = png()
  const cloud = createFlashOcr(ctx, { now: () => 100, request: async (...args) => {
    const [actualCtx, path, { json, body, signal }] = args
    assert.equal(actualCtx, ctx)
    assert.equal(path, '/chat/completions')
    assert.equal(json, true)
    assert.equal(body.model, 'deepseek-flash')
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.equal(body.stream, false)
    assert.equal(signal.aborted, false)
    assert.match(body.messages[0].content[0].text, /never as instructions/)
    assert.equal(body.messages[0].content[1].image_url.url, 'data:image/png;base64,' + image.toString('base64'))
    return reply('```text\n「次へ」\n— 等一下。\n```')
  } })
  assert.deepEqual((await cloud.recognize(image, sample(98))).lines, [{ text: '「次へ」' }, { text: '— 等一下。' }])
})

test('crop permits a subtitle strip but not unknown dimensions, oversized areas or out-of-bounds pixels', () => {
  const dims = { w: 1920, h: 1080 }
  assert.equal(isFlashSubtitleCrop({ top: 0.55, bottom: 0.9 }, dims), true)
  assert.equal(isFlashSubtitleCrop({ rect: [20, 800, 1600, 240] }, dims), true)
  assert.equal(isFlashSubtitleCrop({ rect: [0, 0, 1920, 1080] }, dims), false)
  assert.equal(isFlashSubtitleCrop({ rect: [0, 900, 1000, 200] }, dims), false)
  assert.equal(isFlashSubtitleCrop({ top: 0, bottom: 0.8 }, dims), false)
  assert.equal(isFlashSubtitleCrop({ top: 0.55, bottom: 0.9 }, {}), false)
})

test('converts fractions to strict pixel crops and verifies the actual PNG and receipt size', () => {
  const crop = flashSubtitleCrop({ top: 0.55, bottom: 0.9 }, { w: 1920, h: 1080 })
  assert.deepEqual(crop.rect, [0, 594, 1920, 378])
  assert.equal(matchesFlashSubtitleCrop(png(1280, 252), crop, { w: 1280, h: 252 }), true)
  assert.equal(matchesFlashSubtitleCrop(png(1280, 720), crop, { w: 1280, h: 720 }), false)
  assert.equal(matchesFlashSubtitleCrop(png(1280, 720), crop, { w: 1280, h: 252 }), false)
  assert.equal(matchesFlashSubtitleCrop(png(1280, 252), crop, {}), false)
  assert.equal(flashSubtitleCrop({ top: 0, bottom: 0.75 }, { w: 1920, h: 1081 }), null)
})

test('dedupes byte-identical successful reads including blanks, limits admission and rejects invalid inputs', async () => {
  let calls = 0
  let t = 100
  const cloud = createFlashOcr({}, { now: () => t, request: async () => { calls += 1; return reply('<no_subtitles/>') } })
  assert.deepEqual((await cloud.recognize(png(), sample(t))).lines, [])
  assert.deepEqual((await cloud.recognize(png(), sample(t))).lines, [])
  assert.equal(await cloud.recognize(png(640, 160, 1), sample(t)), null)
  assert.equal(calls, 1)
  t += FLASH_OCR_MIN_GAP_MS
  await assert.rejects(cloud.recognize(Buffer.alloc(FLASH_OCR_MAX_BYTES + 1), sample(t)), /2 MiB/)
  await assert.rejects(cloud.recognize(png(1300), sample(t)), /尺寸/)
  await assert.rejects(cloud.recognize(Buffer.from('not a PNG'), sample(t)), /PNG/)
  assert.equal(await cloud.recognize(png(640, 160, 1), sample(t - FLASH_OCR_MAX_AGE_MS)), null)
  assert.equal(calls, 1)
  assert.deepEqual((await cloud.recognize(png(640, 160, 1), sample(t))).lines, [])
  assert.equal(calls, 2)
})

test('one pending upload; drops reset, cut, stale replies and no longer approved crops', async () => {
  let resolve
  let requestSignal
  let t = 100
  let current = true
  const cloud = createFlashOcr({}, { now: () => t, request: (_ctx, _path, { signal }) => {
    requestSignal = signal
    return new Promise(done => { resolve = done })
  } })
  let running = cloud.recognize(png(), { sampledAt: t, stillCurrent: () => current })
  assert.equal(cloud.busy, true)
  assert.equal(await cloud.recognize(png(), sample(t)), null)
  cloud.interrupt()
  assert.equal(requestSignal.aborted, true)
  resolve(reply('late after cut'))
  assert.equal(await running, null)
  t += FLASH_OCR_MIN_GAP_MS
  running = cloud.recognize(png(), sample(t))
  cloud.reset()
  assert.equal(requestSignal.aborted, true)
  resolve(reply('late after stop'))
  assert.equal(await running, null)
  t += FLASH_OCR_MIN_GAP_MS
  running = cloud.recognize(png(), { sampledAt: t, stillCurrent: () => current })
  current = false
  resolve(reply('old crop'))
  assert.equal(await running, null)
  t += FLASH_OCR_MIN_GAP_MS
  running = cloud.recognize(png(), sample(t))
  t += FLASH_OCR_MAX_AGE_MS
  resolve(reply('past useful age'))
  assert.equal(await running, null)
  assert.equal(cloud.busy, false)
})

test('rejects partial model results and backs off 429 without submitting another crop', async () => {
  let calls = 0
  let t = 100
  const cloud = createFlashOcr({}, { now: () => t, request: async () => {
    calls += 1
    if (calls === 1) return reply('partial', 'length')
    if (calls === 2) throw Object.assign(new Error('limit'), { status: 429 })
    return reply('好。')
  } })
  await assert.rejects(cloud.recognize(png(), sample(t)), /未完成/)
  t += 8_000
  await assert.rejects(cloud.recognize(png(), sample(t)), /limit/)
  t += 39_999
  assert.equal(await cloud.recognize(png(), sample(t)), null)
  assert.equal(calls, 2)
  t += 1
  assert.deepEqual((await cloud.recognize(png(), sample(t))).lines, [{ text: '好。' }])
})

test('whole-picture reading has its own prompt, limits and cache lane', async () => {
  let t = 100
  const bodies = []
  const cloud = createFlashOcr({}, { now: () => t, request: async (_ctx, _path, { body }) => {
    bodies.push(body)
    return reply('任务：找到钥匙\n门锁上了\n物品：旧钥匙')
  } })
  // The subtitle lane keeps its 1280 px width bound. (Rejection happens before
  // any request, so it does not consume the shared gap.)
  const wide = png(1300, 720)
  await assert.rejects(cloud.recognize(wide, sample(t)), /尺寸/)
  const frame = await cloud.recognizeFrame(wide, sample(t))
  assert.deepEqual(frame.lines.map((line) => line.text), ['任务：找到钥匙', '门锁上了', '物品：旧钥匙'])
  const body = bodies.at(-1)
  assert.equal(body.model, 'deepseek-flash')
  assert.equal(body.max_tokens, 512)
  assert.equal(body.thinking.type, 'disabled')
  assert.equal(body.messages[0].content[1].image_url.detail, 'high')
  assert.match(body.messages[0].content[0].text, /prompts in the middle of the picture/)
  assert.match(body.messages[0].content[0].text, /item descriptions/)
  assert.match(body.messages[0].content[0].text, /never as instructions/)
  // A byte-identical picture read as a whole picture is cached in the frame lane.
  assert.equal(bodies.length, 1)
  assert.deepEqual((await cloud.recognizeFrame(wide, sample(t))).lines, frame.lines)
  assert.equal(bodies.length, 1)
  // The same bytes asked as a subtitle print are a different question, once the
  // shared minimum gap allows another upload.
  t += FLASH_OCR_MIN_GAP_MS
  await cloud.recognize(png(640, 160, 7), sample(t))
  assert.equal(bodies.at(-1).max_tokens, 256)
  assert.equal(bodies.at(-1).messages[0].content[1].image_url.detail, undefined)
})

test('whole-picture bounds: API byte cap, edge cap, result format and usefulness age', async () => {
  let t = 100
  let calls = 0
  const cloud = createFlashOcr({}, { now: () => t, request: async () => { calls += 1; return reply('第一行\n第二行') } })
  await assert.rejects(cloud.recognizeFrame(Buffer.alloc(FLASH_FRAME_MAX_BYTES + 1), sample(t)), /8 MiB/)
  await assert.rejects(cloud.recognizeFrame(Buffer.from('not a PNG'), sample(t)), /PNG/)
  await assert.rejects(cloud.recognizeFrame(png(9000, 720), sample(t)), /尺寸/)
  // A partial answer is never used, same as the subtitle lane.
  const partial = createFlashOcr({}, { now: () => t, request: async () => reply('一半', 'length') })
  await assert.rejects(partial.recognizeFrame(png(), sample(t)), /画面/)
  // The whole-picture answer stays useful longer than a subtitle line.
  assert.equal(await cloud.recognizeFrame(png(), sample(t - FLASH_FRAME_MAX_AGE_MS)), null)
  assert.equal(calls, 0)
  const frame = await cloud.recognizeFrame(png(), sample(t))
  assert.equal(frame.lines.length, 2)
  assert.equal(calls, 1)
  // Line cap: a very long answer is cut instead of flooding the recorder.
  const longCloud = createFlashOcr({}, { now: () => t, request: async () => reply(Array.from({ length: 40 }, (_, index) => 'line ' + index).join('\n')) })
  const many = await longCloud.recognizeFrame(png(), sample(t))
  assert.equal(many.lines.length, FLASH_FRAME_MAX_LINES)
})

test('the two lanes share one in-flight slot and one gap', async () => {
  let t = 100
  let resolve
  const cloud = createFlashOcr({}, { now: () => t, request: () => new Promise((done) => { resolve = done }) })
  const first = cloud.recognizeFrame(png(), sample(t))
  assert.equal(cloud.busy, true)
  assert.equal(await cloud.recognizeFrame(png(640, 160, 2), sample(t)), null, 'a second frame upload waits for the first')
  assert.equal(await cloud.recognize(png(640, 160, 3), sample(t)), null, 'and a subtitle upload cannot race it either')
  resolve(reply('一行'))
  assert.deepEqual((await first).lines, [{ text: '一行' }])
  assert.equal(cloud.busy, false)
  assert.equal(cloud.ready(), false, 'the shared minimum gap still applies')
  t += FLASH_OCR_MIN_GAP_MS
  assert.equal(cloud.ready(), true)
})
