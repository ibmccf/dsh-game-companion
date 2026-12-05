/**
 * World model: which room the player is in, how rooms connect, what they carry.
 *
 * Deliberately small. The model is good at noticing "this looks like a study" and
 * bad at maintaining a consistent graph over an hour of play, so the plugin keeps
 * the graph while the model supplies observations with evidence ids.
 *
 * `inferHere` is the only heuristic part: a cut means the room changed, and a
 * known room name appearing in the dialogue/OCR is evidence for which room it is.
 * When neither is available it returns `here` unchanged with low confidence
 * rather than guessing.
 *
 * Pure functions, no I/O.
 *
 * @module dsh-game-companion/lib/world-model
 */

export const WORLD_LIMITS = { rooms: 60, items: 120 }

const toText = (value, max = 60) => String(value === undefined || value === null ? '' : value).trim().slice(0, max)

/** Stable id from a room/item name (keeps CJK; strips punctuation). */
export function idOf(name, prefix) {
  const cleaned = toText(name, 40).toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '')
  return (prefix || 'x') + '_' + (cleaned || 'unnamed')
}

/**
 * Validate one room record.
 *
 * @param {object} input
 * @returns {object|null}
 */
export function normalizeRoom(input = {}) {
  const name = toText(input.name, 40)
  if (name === '') return null
  return {
    roomId: toText(input.roomId, 48) || idOf(name, 'room'),
    name,
    links: Array.isArray(input.links)
      ? [...new Set(input.links.map((id) => toText(id, 48)).filter(Boolean))]
      : [],
    evidence: Array.isArray(input.evidence)
      ? [...new Set(input.evidence.map((id) => toText(id, 24)).filter(Boolean))]
      : [],
    firstSeen: Number(input.firstSeen) || null,
  }
}

/**
 * Add or update a room.
 *
 * @param {object[]} rooms
 * @param {object} entry
 * @param {number} [at]
 * @returns {{rooms: object[], created: boolean, room: object|null}}
 */
export function upsertRoom(rooms, entry, at = Date.now()) {
  const list = Array.isArray(rooms) ? rooms.slice() : []
  const next = normalizeRoom({ ...entry, firstSeen: Number(entry && entry.firstSeen) || at })
  if (next === null) return { rooms: list, created: false, room: null }
  const index = list.findIndex((room) => room.roomId === next.roomId || room.name === next.name)
  if (index >= 0) {
    const merged = {
      ...list[index],
      links: [...new Set([...(list[index].links || []), ...next.links])],
      evidence: [...new Set([...(list[index].evidence || []), ...next.evidence])],
    }
    list[index] = merged
    return { rooms: list, created: false, room: merged }
  }
  list.push(next)
  while (list.length > WORLD_LIMITS.rooms) list.shift()
  return { rooms: list, created: true, room: next }
}

/**
 * Link two rooms in both directions.
 *
 * @param {object[]} rooms
 * @param {string} a roomId or name
 * @param {string} b roomId or name
 * @returns {{rooms: object[], ok: boolean, reason?: string}}
 */
export function linkRooms(rooms, a, b) {
  const list = Array.isArray(rooms) ? rooms.map((room) => ({ ...room })) : []
  const find = (key) => list.find((room) => room.roomId === key || room.name === key)
  const left = find(toText(a, 48))
  const right = find(toText(b, 48))
  if (!left) return { rooms: list, ok: false, reason: '没有这个房间：' + (a || '(空)') }
  if (!right) return { rooms: list, ok: false, reason: '没有这个房间：' + (b || '(空)') }
  if (left.roomId === right.roomId) return { rooms: list, ok: false, reason: '不能把房间连到自己' }
  if (!(left.links || []).includes(right.roomId)) left.links = [...(left.links || []), right.roomId]
  if (!(right.links || []).includes(left.roomId)) right.links = [...(right.links || []), left.roomId]
  return { rooms: list, ok: true }
}

/**
 * Validate one item record.
 *
 * @param {object} input
 * @returns {object|null}
 */
export function normalizeItem(input = {}) {
  const name = toText(input.name, 40)
  if (name === '') return null
  return {
    itemId: toText(input.itemId, 48) || idOf(name, 'item'),
    name,
    evidence: Array.isArray(input.evidence)
      ? [...new Set(input.evidence.map((id) => toText(id, 24)).filter(Boolean))]
      : [],
    acquiredAt: Number(input.acquiredAt) || null,
    usedAt: Number(input.usedAt) || null,
  }
}

/**
 * Record that the player picked something up (idempotent by id/name).
 *
 * @param {object[]} items
 * @param {object} entry
 * @param {number} [at]
 * @returns {{items: object[], created: boolean, item: object|null}}
 */
export function acquireItem(items, entry, at = Date.now()) {
  const list = Array.isArray(items) ? items.slice() : []
  const next = normalizeItem({ ...entry, acquiredAt: Number(entry && entry.acquiredAt) || at })
  if (next === null) return { items: list, created: false, item: null }
  const index = list.findIndex((item) => item.itemId === next.itemId || item.name === next.name)
  if (index >= 0) {
    list[index] = {
      ...list[index],
      evidence: [...new Set([...(list[index].evidence || []), ...next.evidence])],
    }
    return { items: list, created: false, item: list[index] }
  }
  list.push(next)
  while (list.length > WORLD_LIMITS.items) list.shift()
  return { items: list, created: true, item: next }
}

/**
 * Mark an item as used.
 *
 * @param {object[]} items
 * @param {string} key itemId or name
 * @param {number} [at]
 * @returns {{items: object[], ok: boolean, reason?: string}}
 */
export function useItem(items, key, at = Date.now()) {
  const list = Array.isArray(items) ? items.map((item) => ({ ...item })) : []
  const index = list.findIndex((item) => item.itemId === key || item.name === key)
  if (index < 0) return { items: list, ok: false, reason: '没有这个道具：' + (key || '(空)') }
  list[index] = { ...list[index], usedAt: list[index].usedAt || at }
  return { items: list, ok: true }
}

/**
 * Which room is the player in?
 *
 * A cut means "the room may have changed"; a room name in the observation text is
 * what actually pins it down. Without a name match the previous answer is kept
 * (and flagged low confidence) rather than inventing a room.
 *
 * @param {{rooms?: object[], here?: string}} state
 * @param {{changeKind?: string, text?: string, evidence?: string[]}} observation
 * @returns {{here: string, roomId: string|null, confidence: number, reason: string}}
 */
export function inferHere(state = {}, { changeKind = '', text = '', evidence = [] } = {}) {
  const rooms = Array.isArray(state.rooms) ? state.rooms : []
  const current = toText(state.here, 48)
  const haystack = toText(text, 400)
  if (rooms.length === 0) return { here: current, roomId: null, confidence: 0, reason: '还没有登记房间' }
  const named = rooms.find((room) => room.name !== '' && haystack.includes(room.name))
  if (named) {
    const supportedByEvidence = Array.isArray(evidence) && evidence.length > 0
    return {
      here: named.roomId,
      roomId: named.roomId,
      confidence: supportedByEvidence ? 0.9 : 0.7,
      reason: '文本里出现了房间名「' + named.name + '」',
    }
  }
  if (changeKind === 'cut') {
    return { here: current, roomId: current || null, confidence: 0.3, reason: '换镜了，但没有识别出房间名' }
  }
  return { here: current, roomId: current || null, confidence: current === '' ? 0 : 0.6, reason: '没有新证据' }
}

/**
 * One line for the prompt: where am I, what is around, what do I carry.
 *
 * @param {{rooms?: object[], here?: string, items?: object[]}} state
 * @param {{budget?: number}} [options]
 * @returns {string} empty when there is nothing to say
 */
export function formatWorldDigest(state = {}, { budget = 200 } = {}) {
  const rooms = Array.isArray(state.rooms) ? state.rooms : []
  const items = Array.isArray(state.items) ? state.items : []
  if (rooms.length === 0 && items.length === 0) return ''
  const hereId = toText(state.here, 48)
  const here = rooms.find((room) => room.roomId === hereId || room.name === hereId)
  const lines = []
  if (here) {
    const links = (here.links || []).map((id) => {
      const room = rooms.find((row) => row.roomId === id)
      return room ? room.name : id
    }).filter(Boolean)
    lines.push('所在：' + here.name + (links.length > 0 ? '（通向 ' + links.join('、') + '）' : ''))
  } else if (rooms.length > 0) {
    lines.push('已知房间：' + rooms.slice(0, 6).map((room) => room.name).join('、'))
  }
  if (items.length > 0) {
    const carried = items.filter((item) => item.usedAt === null || item.usedAt === undefined)
    lines.push('道具：' + (carried.length > 0 ? carried.slice(0, 8).map((item) => item.name).join('、') : '（都用掉了）'))
  }
  let text = lines.join('\n')
  if (text.length > budget) text = text.slice(0, Math.max(0, budget - 1)) + '…'
  return text
}
