/**
 * Self-echo detection for the dialogue material.
 *
 * The pet bubble is drawn inside the captured window, so anything the model just
 * said is read back out of the screen by OCR one to two seconds later. Feeding
 * that back into the next banter beat makes the model react to its own joke —
 * the observed failure mode was a companion roasting its own previous line as if
 * the game had said it.
 *
 * Pure computation: the caller passes what it has said recently.
 *
 * @module dsh-game-companion/lib/echo
 */

/**
 * Letters and digits only.
 *
 * OCR reflows the bubble text (line breaks, removed punctuation, stray spaces),
 * so comparison happens on the densest possible form.
 *
 * @param {string} text
 * @returns {string}
 */
export function flatText(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Is `text` a read-back of something the model said?
 *
 * Containment in either direction, because OCR usually returns a prefix or a
 * line-wrapped fragment rather than the whole sentence. Both sides must be at
 * least `minLength` characters: one-character lines ("好", "5") collide with
 * everything and would silence real dialogue.
 *
 * @param {string} text line read from the screen or the audio
 * @param {string[]} said what the model said recently (newest last)
 * @param {object} [options]
 * @param {number} [options.minLength] shortest comparable line
 * @returns {boolean}
 */
export function isSelfEcho(text, said = [], { minLength = 4 } = {}) {
  const flat = flatText(text)
  if (flat.length < minLength) return false
  for (const other of said) {
    const flatOther = flatText(other)
    if (flatOther.length < minLength) continue
    if (flatOther.includes(flat) || flat.includes(flatOther)) return true
  }
  return false
}
