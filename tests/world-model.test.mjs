/**
 * World model: rooms, links, items, and how "where am I" is inferred.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  acquireItem,
  formatWorldDigest,
  inferHere,
  linkRooms,
  normalizeItem,
  normalizeRoom,
  upsertRoom,
  useItem,
} from '../lib/world-model.js'

test('a room needs a name and gets a stable id', () => {
  assert.equal(normalizeRoom({}), null)
  const room = normalizeRoom({ name: '书房' })
  assert.match(room.roomId, /^room_/)
  assert.deepEqual(room.links, [])
})

test('upsertRoom merges by id or name and keeps evidence', () => {
  let state = { rooms: [] }
  const first = upsertRoom(state.rooms, { name: '书房', evidence: ['ev_1'] }, 1000)
  assert.equal(first.created, true)
  assert.equal(first.room.firstSeen, 1000)
  const again = upsertRoom(first.rooms, { name: '书房', evidence: ['ev_2'] }, 2000)
  assert.equal(again.created, false)
  assert.deepEqual(again.room.evidence, ['ev_1', 'ev_2'])
  state = { rooms: again.rooms }
  assert.equal(state.rooms.length, 1)
})

test('linkRooms is bidirectional and rejects unknown rooms', () => {
  let rooms = upsertRoom([], { name: '书房' }).rooms
  rooms = upsertRoom(rooms, { name: '走廊' }).rooms
  const linked = linkRooms(rooms, '书房', '走廊')
  assert.equal(linked.ok, true)
  const study = linked.rooms.find((room) => room.name === '书房')
  const corridor = linked.rooms.find((room) => room.name === '走廊')
  assert.deepEqual(study.links, [corridor.roomId])
  assert.deepEqual(corridor.links, [study.roomId])
  assert.equal(linkRooms(linked.rooms, '书房', '不存在').ok, false)
  assert.equal(linkRooms(linked.rooms, '书房', '书房').ok, false)
})

test('items are acquired once and can be marked used', () => {
  let items = acquireItem([], { name: '黄铜钥匙' }, 1000).items
  assert.equal(items.length, 1)
  const again = acquireItem(items, { name: '黄铜钥匙', evidence: ['ev_2'] })
  assert.equal(again.created, false)
  assert.deepEqual(again.items[0].evidence, ['ev_2'])
  items = again.items
  const used = useItem(items, '黄铜钥匙', 2000)
  assert.equal(used.ok, true)
  assert.equal(used.items[0].usedAt, 2000)
  assert.equal(useItem(used.items, '没有的钥匙').ok, false)
})

test('inferHere pins a room from a name in the text, and admits when it cannot', () => {
  const rooms = upsertRoom(upsertRoom([], { name: '书房' }).rooms, { name: '走廊' }).rooms
  const named = inferHere({ rooms, here: '' }, { text: '推门走进书房', evidence: ['ev_1'] })
  assert.equal(named.roomId, rooms.find((room) => room.name === '书房').roomId)
  assert.ok(named.confidence >= 0.7)

  const cutOnly = inferHere({ rooms, here: '' }, { changeKind: 'cut', text: '……' })
  assert.equal(cutOnly.roomId, null)
  assert.ok(cutOnly.confidence < 0.5)

  const empty = inferHere({ rooms: [], here: '' }, { text: '书房' })
  assert.equal(empty.confidence, 0)
})

test('inferHere keeps the current room when there is no new evidence', () => {
  const rooms = upsertRoom([], { name: '书房' }).rooms
  const roomId = rooms[0].roomId
  const result = inferHere({ rooms, here: roomId }, { text: '一阵沉默' })
  assert.equal(result.here, roomId)
  assert.ok(result.confidence > 0)
})

test('the world digest names the room, its exits and carried items', () => {
  let rooms = upsertRoom([], { name: '书房' }).rooms
  rooms = upsertRoom(rooms, { name: '走廊' }).rooms
  rooms = linkRooms(rooms, '书房', '走廊').rooms
  const here = rooms.find((room) => room.name === '书房').roomId
  const items = acquireItem(acquireItem([], { name: '钥匙' }).items, { name: '纸条' }).items
  const digest = formatWorldDigest({ rooms, here, items })
  assert.match(digest, /所在：书房/)
  assert.match(digest, /通向 走廊/)
  assert.match(digest, /道具：钥匙、纸条/)
})

test('the world digest is empty without data and respects the budget', () => {
  assert.equal(formatWorldDigest({ rooms: [], items: [] }), '')
  const rooms = Array.from({ length: 20 }, (_, index) => normalizeRoom({ name: '很长的房间名' + index }))
  const digest = formatWorldDigest({ rooms, here: '', items: [] }, { budget: 40 })
  assert.ok(digest.length <= 40)
})

test('normalizeItem rejects nameless items', () => {
  assert.equal(normalizeItem({}), null)
  assert.match(normalizeItem({ name: '黄铜钥匙' }).itemId, /^item_/)
})
