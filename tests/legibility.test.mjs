/**
 * Legibility as arithmetic: "can the model read this cell, or should it zoom?"
 *
 * The numbers here are the ones printed to the model, so they are pinned: a
 * 1280-wide frame in a 3-column sheet keeps subtitles readable, the same frame in
 * a 4-column sheet does not. If a future change makes the sheet denser, this test
 * is supposed to fail before the model starts guessing at glyphs.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MIN_GLYPH_PX,
  pngSize,
  sheetLegibility,
  zoomLegibility,
} from '../lib/legibility.js'

/** A PNG-shaped buffer: signature, IHDR, width and height. */
function fakePng(width, height) {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.write('IHDR', 12, 'latin1')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

test('PNG headers are read without decoding anything', () => {
  assert.deepEqual(pngSize(fakePng(1500, 562)), { width: 1500, height: 562 })
})

test('anything that is not a PNG is reported as unknown, not guessed', () => {
  assert.equal(pngSize(Buffer.from('not a png at all, but long enough')), null)
  assert.equal(pngSize(Buffer.alloc(0)), null)
  assert.equal(pngSize(null), null)
  // JPEG magic is not PNG magic.
  const jpeg = Buffer.alloc(33)
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(jpeg, 0)
  assert.equal(pngSize(jpeg), null)
})

test('three columns keep a 720p subtitle readable, four do not', () => {
  const three = sheetLegibility({ frameWidth: 1280, frameHeight: 720, cols: 3, maxEdge: 1500, bandTop: 0.55, bandBottom: 0.86 })
  assert.equal(three.cellWidth, 500)
  assert.equal(three.readable, true)
  assert.ok(three.glyphPx >= MIN_GLYPH_PX)

  const four = sheetLegibility({ frameWidth: 1280, frameHeight: 720, cols: 4, maxEdge: 1500, bandTop: 0.55, bandBottom: 0.86 })
  assert.equal(four.cellWidth, 375)
  assert.equal(four.readable, false)
})

test('a frame narrower than one cell is never upscaled by the cap', () => {
  const look = sheetLegibility({ frameWidth: 400, frameHeight: 300, cols: 3, maxEdge: 1500, bandTop: 0.55, bandBottom: 0.9 })
  assert.equal(look.cellWidth, 400)
  assert.equal(look.scale, 1)
  assert.equal(look.readable, true)
})

test('an unknown frame size reports unknown instead of a false warning', () => {
  const look = sheetLegibility({ frameWidth: 0, frameHeight: 0, cols: 3 })
  assert.equal(look.known, false)
  assert.equal(look.readable, true)
  assert.equal(look.cellWidth, 0)
})

test('the band fraction drives the estimate: a thin band reads worse', () => {
  const wide = sheetLegibility({ frameWidth: 1280, frameHeight: 720, cols: 3, bandTop: 0.4, bandBottom: 0.95 })
  const thin = sheetLegibility({ frameWidth: 1280, frameHeight: 720, cols: 3, bandTop: 0.55, bandBottom: 0.6 })
  assert.ok(wide.bandPx > thin.bandPx)
})

test('a zoomed crop is readable once it has real height', () => {
  assert.equal(zoomLegibility({ width: 1400, height: 158 }).readable, true)
  assert.equal(zoomLegibility({ width: 1400, height: 40 }).readable, false)
  assert.deepEqual(zoomLegibility(null), { width: 0, height: 0, readable: false })
})
