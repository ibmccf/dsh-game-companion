/** Session messages arrive nested on some Hosts and flat on others. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assistantTextOf,
  messageSourceKind,
  sessionMessageOf,
  userMessageOf,
} from '../lib/session-event.js'

// Shape recorded in the 2026-12-05 session log for the player's own turn.
const flatUser = {
  type: 'user/message',
  data: {
    content: [{ type: 'text', text: '陪我看' }],
    source: { kind: 'user', rpcId: 'r1', clientTimeZone: 'Asia/Shanghai' },
    role: 'user',
    id: 'm-1',
  },
}

// Shape the reply listener historically expected.
const nestedUser = {
  type: 'user/message',
  data: {
    message: {
      role: 'user',
      id: 'm-2',
      content: [{ type: 'text', text: '继续陪我看' }],
      source: { kind: 'user' },
    },
  },
}

test('flat and nested user messages normalize to the same fields', () => {
  const flat = userMessageOf(flatUser)
  assert.equal(flat.text, '陪我看')
  assert.equal(flat.id, 'm-1')
  assert.equal(messageSourceKind(flat), 'user')
  const nested = userMessageOf(nestedUser)
  assert.equal(nested.text, '继续陪我看')
  assert.equal(nested.id, 'm-2')
})

test('a plugin-authored wake is recognized as game-companion, not a player ask', () => {
  const wake = {
    type: 'user/message',
    data: { role: 'user', id: 'w-1', content: [{ type: 'text', text: '[肥鱼实况] 换镜 90%' }], source: { kind: 'game-companion' } },
  }
  const message = userMessageOf(wake)
  assert.equal(messageSourceKind(message), 'game-companion')
})

test('assistant text arrives from either envelope', () => {
  const nested = { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '🐟 好' }] } } }
  const flat = { type: 'assistant/message', data: { role: 'assistant', content: [{ type: 'text', text: '🐟 也行' }] } }
  assert.equal(assistantTextOf(nested), '🐟 好')
  assert.equal(assistantTextOf(flat), '🐟 也行')
  assert.equal(assistantTextOf(flatUser), '')
})

test('malformed events and non-message roles are ignored', () => {
  assert.equal(sessionMessageOf(null), null)
  assert.equal(sessionMessageOf({}), null)
  assert.equal(sessionMessageOf({ data: {} }), null)
  assert.equal(userMessageOf({ data: { role: 'assistant', content: [] } }), null)
})
