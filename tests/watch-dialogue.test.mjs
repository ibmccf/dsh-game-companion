import assert from 'node:assert/strict'
import test from 'node:test'
import { createWatchDialogueRouter } from '../lib/watch-dialogue.js'

const missing = { error: { code: 'session/not-found' } }
function fixture() {
  const sessions = new Map()
  const created = []
  const flags = { dedicated: false, shadow: false, valid: true }
  const service = {
    async resolveAgent(id) { return sessions.has(id) ? { agent: sessions.get(id) } : missing },
    async create({ sessionId }) {
      created.push(sessionId)
      sessions.set(sessionId, { id: sessionId })
      return { sessionId }
    },
  }
  const router = () => createWatchDialogueRouter({ controller: () => service, dedicated: () => flags.dedicated,
    shadow: () => flags.shadow, fallbackId: 'session-fallback' })
  const valid = () => flags.valid
  return { sessions, created, flags, service, router, valid }
}

test('normal mode prefers a live binding and creates a fallback if deleted', async () => {
  const { sessions, created, router, valid } = fixture()
  const route = router()
  sessions.set('session-bound', { id: 'session-bound' })
  route.bind({ id: 'session-bound' })
  assert.equal((await route.resolve(valid)).id, 'session-bound')
  assert.equal(created.length, 0)
  sessions.delete('session-bound')
  assert.equal((await route.resolve(valid)).id, 'session-fallback')
  assert.equal(route.targetId(), 'session-fallback')
  await route.resolve(valid)
  assert.equal(created.length, 1)
})

test('dedicated mode shares one creation and recovers by identity after restart', async () => {
  const { sessions, created, flags, router, valid } = fixture()
  const route = router()
  flags.dedicated = true
  route.bind({ id: 'session-unrelated' })
  const [first, second] = await Promise.all([route.resolve(valid), route.resolve(valid)])
  assert.equal(first, second)
  assert.equal(created.length, 1)
  assert.equal(await router().resolve(valid), first)
  sessions.delete(first.id)
  assert.equal((await router().resolve(valid)).id, first.id)
  assert.equal(created.length, 2)
})

test('shadow, invalidated capture and transient errors never create a session', async () => {
  const { service, created, flags, router, valid } = fixture()
  const route = router()
  flags.shadow = true
  assert.equal(await route.resolve(valid), null)
  flags.shadow = false
  service.resolveAgent = async () => { flags.valid = false; return missing }
  assert.equal(await route.resolve(valid), null)
  flags.valid = true
  service.resolveAgent = async () => ({ error: new Error('temporarily unavailable') })
  await assert.rejects(route.resolve(valid), /temporarily unavailable/)
  assert.equal(created.length, 0)
})
