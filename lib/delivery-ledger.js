/**
 * The notice ledger: which queued companion wake is waiting for which reply.
 *
 * A wake is sent as a synthetic `user` message with a stable id; when that id
 * comes back through `session/event`, the plugin knows the next assistant text
 * belongs to this notice and not to a player turn. The 2026-12-05 review found
 * that a mis-paired export could attach a reply to the wrong input, so the live
 * path needs one authoritative map with a small cap and a take-once contract.
 *
 * Pure and tiny, so pairing and eviction can be replayed in a test.
 *
 * @module dsh-game-companion/lib/delivery-ledger
 */

/**
 * @param {object} [options]
 * @param {number} [options.limit] how many unclaimed notices may wait (evicts oldest)
 */
export function createDeliveryLedger({ limit = 24 } = {}) {
  const cap = Math.max(1, Math.min(200, Math.round(Number(limit) || 24)))
  /** @type {Map<string, object>} */
  const staged = new Map()

  /** Stage one notice. Returns the stored record, or null for a missing id. */
  function stage(id, notice) {
    const key = String(id || '')
    if (key === '') return null
    staged.set(key, notice)
    while (staged.size > cap) staged.delete(staged.keys().next().value)
    return notice
  }

  /** Claim a notice by message id. A second claim returns null (reply already paired). */
  function take(id) {
    const key = String(id || '')
    if (key === '') return null
    const notice = staged.get(key)
    staged.delete(key)
    return notice === undefined ? null : notice
  }

  /** Drop one staged notice without claiming it (it was removed from the inbox). */
  function drop(id) {
    return staged.delete(String(id || ''))
  }

  function clear() {
    staged.clear()
  }

  function size() {
    return staged.size
  }

  function ids() {
    return [...staged.keys()]
  }

  return { stage, take, drop, clear, size, ids, limit: cap }
}
