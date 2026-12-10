import test from 'node:test'
import assert from 'node:assert/strict'
import { createFlashOcr, FLASH_OCR_MAX_AGE_MS, FLASH_OCR_MAX_BYTES, FLASH_OCR_MIN_GAP_MS, isFlashSubtitleCrop, flashSubtitleCrop, matchesFlashSubtitleCrop } from '../lib/deepseek-flash-ocr.js'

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
