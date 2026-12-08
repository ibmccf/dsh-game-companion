/**
 * Evidence store: stable ids, bounded memory, honest about eviction.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createEvidenceStore, durableFrame } from '../lib/evidence.js'

/** A store with a deterministic clock. */
function store(capacity = 4) {
  let clock = 1_000
  const instance = createEvidenceStore({ capacity, now: () => clock })
  return {
    instance,
    add(input) {
      clock += 1_000
      return instance.add({ t: clock, ...input })
    },
    setClock(value) {
      clock = value
    },
    get clock() {
      return clock
    },
  }
}

test('ids are monotonic and padded', () => {
  const { instance, add } = store()
  assert.equal(add({ text: '2413' }).evId, 'ev_000001')
  assert.equal(add({ text: '2414' }).evId, 'ev_000002')
})

test('entries keep the fields a claim needs', () => {
  const { instance, add } = store()
  const entry = add({ source: 'ocr', frame: 'frames/a.png', region: 'full', text: '2413', score: 0.93, kind: 'clue' })
  assert.equal(entry.source, 'ocr')
  assert.equal(entry.frame, 'frames/a.png')
  assert.equal(entry.region, 'full')
  assert.equal(entry.score, 0.93)
  assert.equal(entry.kind, 'clue')
  assert.equal(instance.get(entry.evId).text, '2413')
})

test('unknown sources and kinds fall back instead of leaking', () => {
  const { add } = store()
  const entry = add({ source: 'psychic', kind: 'vibes' })
  assert.equal(entry.source, 'ocr')
  assert.equal(entry.kind, 'line')
})

test('the ring evicts oldest but never reuses ids', () => {
  const { instance, add } = store(3)
  const first = add({ text: 'a' })
  add({ text: 'b' })
  add({ text: 'c' })
  add({ text: 'd' })
  assert.equal(instance.get(first.evId), null)
  assert.deepEqual(instance.size(), { count: 3, capacity: 3, nextId: 4 })
  const last = add({ text: 'e' })
  assert.equal(last.evId, 'ev_000005')
})

test('list supports cursor, window and kind', () => {
  const { instance, add, clock } = store(10)
  const a = add({ text: '一', kind: 'line' })
  add({ text: '2413', kind: 'clue' })
  add({ text: '二', kind: 'line' })
  assert.deepEqual(instance.list({ sinceId: a.evId }).map((item) => item.text), ['2413', '二'])
  assert.deepEqual(instance.list({ kind: 'clue' }).map((item) => item.text), ['2413'])
  assert.equal(instance.list({ lastSec: 60 }).length, 3)
  // Move the clock forward two minutes: only entries inside the window remain.
  const later = createEvidenceStore({ capacity: 10, now: () => clock + 120_000 })
  for (const item of instance.list()) later.add(item)
  assert.equal(later.list({ lastSec: 60 }).length, 0)
})

test('search is substring and ignores case', () => {
  const { instance, add } = store()
  add({ text: '密码是 2413' })
  add({ text: '钥匙在抽屉里' })
  assert.deepEqual(instance.search('2413').map((item) => item.text), ['密码是 2413'])
  assert.deepEqual(instance.search('钥匙').map((item) => item.text), ['钥匙在抽屉里'])
  assert.deepEqual(instance.search(''), [])
})

test('clear empties the ring but keeps ids counting', () => {
  const { instance, add } = store()
  add({ text: 'a' })
  instance.clear()
  assert.deepEqual(instance.list(), [])
  assert.equal(add({ text: 'b' }).evId, 'ev_000002')
})
test('a saved frame is cited as itself', () => {
  const cited = durableFrame('C:\\frames\\frame-2026-12-08T05-32-43.png', 'C:\\frames\\old.png')
  assert.deepEqual(cited, { frame: 'C:\\frames\\frame-2026-12-08T05-32-43.png', ephemeral: false })
})

test('a temporary OCR band is replaced by the newest saved frame it came from', () => {
  const cited = durableFrame('C:\\frames\\ocr-band-1796708825895-743c.png', 'C:\\frames\\frame-2026-12-08T05-32-43.png')
  assert.equal(cited.frame, 'C:\\frames\\frame-2026-12-08T05-32-43.png', 'the citation must resolve after the band is pruned')
  assert.equal(cited.ephemeral, true, 'the caller can still tell it was a band read')
})

test('an ephemeral band with nothing durable behind it cites nothing instead of a dead path', () => {
  const cited = durableFrame('/tmp/frames/ocr-band-1-abc.png', '')
  assert.equal(cited.frame, '')
  assert.equal(cited.ephemeral, true)
})

test('a band name on any separator is recognised', () => {
  assert.equal(durableFrame('/a/b/ocr-band-9-x.png', 'saved.png').frame, 'saved.png')
  assert.equal(durableFrame('C:\\a\\ocr-band-9-x.png', 'saved.png').frame, 'saved.png')
})

test('an empty candidate is not treated as a band', () => {
  assert.deepEqual(durableFrame('', 'saved.png'), { frame: '', ephemeral: false })
})
