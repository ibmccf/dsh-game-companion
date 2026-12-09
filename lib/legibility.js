/**
 * "Can the model actually read this?" as a number.
 *
 * A contact sheet is cheap, but a cell is a fourth of the frame's width and a
 * subtitle line that was 32 px tall becomes 12 px — which is exactly where a
 * vision model starts guessing at glyphs. Guessing is worse than not looking, so
 * the sheet reports its own legibility and the model is told when to zoom in.
 *
 * The estimate is arithmetic, not vision: the plugin knows the saved frame size,
 * the grid width, and the dialogue band, so it can say "the subtitle line lands
 * at about 11 px in this cell" before anyone spends a token on the picture.
 *
 * The 0.045 glyph share and the 11 px floor are estimates for a 720p-class game
 * frame with medium subtitles; they are named constants precisely so a bench
 * run can argue with them later.
 *
 * @module dsh-game-companion/lib/legibility
 */

/** Typical subtitle line height as a share of the captured frame height. */
export const GLYPH_SHARE = 0.045

/** Below this many pixels per glyph, small text in a cell stops being readable. */
export const MIN_GLYPH_PX = 11

/** Below this many pixels of band height, a zoomed crop is still too small. */
export const MIN_ZOOM_BAND_PX = 64

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/**
 * Width and height from a PNG's IHDR chunk.
 *
 * Reading 24 bytes is much cheaper than decoding, and every saved frame and
 * every service response is a PNG.
 *
 * @param {Buffer|Uint8Array} buffer
 * @returns {{width: number, height: number}|null} null when this is not a PNG
 */
export function pngSize(buffer) {
  if (!buffer || typeof buffer.length !== 'number' || buffer.length < 24) return null
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (buffer[index] !== PNG_SIGNATURE[index]) return null
  }
  // 8-byte signature, 4-byte length, 'IHDR', then width/height as big-endian u32.
  if (buffer[12] !== 0x49 || buffer[13] !== 0x48 || buffer[14] !== 0x44 || buffer[15] !== 0x52) return null
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  if (width <= 0 || height <= 0) return null
  return { width, height }
}

/**
 * How readable one cell of a contact sheet will be.
 *
 * Mirrors the resize `compose_grid` does: each cell is target width
 * `min(frameWidth, maxEdge / cols)`, so the whole sheet stays under `maxEdge`.
 *
 * @param {object} input
 * @param {number} input.frameWidth saved frame width, px
 * @param {number} input.frameHeight saved frame height, px
 * @param {number} input.cols sheet columns
 * @param {number} [input.maxEdge] sheet long-edge cap
 * @param {number} [input.bandTop] dialogue band top, fraction of the frame
 * @param {number} [input.bandBottom] dialogue band bottom, fraction
 * @param {number} [input.glyphShare] subtitle line height as a share of frame height
 * @param {number} [input.minGlyphPx] readability floor
 * @returns {{cellWidth: number, cellHeight: number, scale: number, bandPx: number, glyphPx: number, readable: boolean, known: boolean}}
 */
export function sheetLegibility({
  frameWidth = 0,
  frameHeight = 0,
  cols = 3,
  rows = 1,
  maxEdge = 1500,
  bandTop = 0.55,
  bandBottom = 0.9,
  glyphShare = GLYPH_SHARE,
  minGlyphPx = MIN_GLYPH_PX,
} = {}) {
  const width = Math.max(0, Math.round(Number(frameWidth) || 0))
  const height = Math.max(0, Math.round(Number(frameHeight) || 0))
  const columns = Math.max(1, Math.round(Number(cols) || 1))
  const result = { cellWidth: 0, cellHeight: 0, scale: 0, bandPx: 0, glyphPx: 0, readable: true, known: false }
  if (width === 0 || height === 0) return result

  const cap = Number(maxEdge) > 0
    ? Number(maxEdge) / Math.max(columns, Math.max(1, rows) * height / width)
    : width
  const cellWidth = Math.max(1, Math.round(Math.min(width, cap)))
  const scale = cellWidth / width
  const top = Math.max(0, Math.min(1, Number(bandTop) || 0))
  const bottom = Math.max(top, Math.min(1, Number(bandBottom) || 1))
  const bandPx = height * (bottom - top) * scale
  const glyphPx = height * glyphShare * scale

  return {
    cellWidth,
    cellHeight: Math.max(1, Math.round(height * scale)),
    scale: Math.round(scale * 1000) / 1000,
    bandPx: Math.round(bandPx),
    glyphPx: Math.round(glyphPx * 10) / 10,
    readable: glyphPx >= minGlyphPx,
    known: true,
  }
}

/**
 * Is a zoomed crop large enough to read?
 *
 * A band crop is upscaled to `maxEdge` on the long side, so the whole band fills
 * the image; two lines of dialogue then occupy roughly half its height.
 *
 * @param {{width: number, height: number}|null} size
 * @param {number} [minBandPx]
 * @returns {{readable: boolean, width: number, height: number}}
 */
export function zoomLegibility(size, minBandPx = MIN_ZOOM_BAND_PX) {
  const width = size && Number(size.width) > 0 ? Math.round(Number(size.width)) : 0
  const height = size && Number(size.height) > 0 ? Math.round(Number(size.height)) : 0
  return { width, height, readable: height >= minBandPx }
}
