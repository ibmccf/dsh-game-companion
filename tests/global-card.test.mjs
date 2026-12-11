/** Game cards: name inference, skeleton fallback, caps and determinism. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { buildGameCard, cleanScopeTitle, finishedPhase, gameNameOf } from '../lib/global-card.js'
import { globalCardKey } from '../lib/global-memory.js'

const NOW = 1_800_000_000_000

test('a recap becomes the card body, without repeating its own title', () => {
  const card = buildGameCard({
    scope: 'amani_1234abcd',
    scopeTitle: 'AMANI_1234abcd',
    now: NOW,
    source: 'manual',
    state: {
      summary: { version: 2, chapter: 2, text: '《AMANI》：伊那瑪许愿变强，被送进「梦中」。', at: 5000, coversAt: 4000, rev: 3 },
      threads: [
        { question: '许愿的代价由谁承担', status: 'open' },
        { question: '已经解开的旧问题', status: 'closed' },
      ],
      characters: [{ name: '伊那瑪', known: true }, { name: '歐佩', known: true }, { name: '未登场的人', known: false }],
      events: [{ summary: '旧事', at: 3000 }],
    },
  })
  assert.equal(card.kind, 'summary')
  assert.equal(card.key, globalCardKey('amani_1234abcd'))
  assert.ok(card.text.startsWith('《AMANI》｜进行中｜伊那瑪许愿变强'), card.text)
  assert.equal(card.text.includes('《AMANI》：'), false, 'the title prefix is not repeated')
  assert.ok(card.text.includes('｜未解：许愿的代价由谁承担'))
  assert.deepEqual(card.meta, {
    game: 'AMANI',
    phase: 'playing',
    cast: ['伊那瑪', '歐佩'],
    open: ['许愿的代价由谁承担'],
    coversAt: 4000,
    rev: 3,
    source: 'manual',
    quality: 'model',
  })
})

test('an ending card marks the run finished', () => {
  const state = {
    events: [{ summary: '画面变黑', at: 10 }, { summary: 'TRUE END 1', at: 20 }],
  }
  assert.equal(finishedPhase(state.events), true)
  const card = buildGameCard({ scope: 'game', state, now: NOW })
  assert.equal(card.meta.phase, 'finished')
  assert.ok(card.text.includes('已完结'))
  assert.equal(card.meta.quality, 'skeleton')
})

test('without a recap the last beats make a skeleton card', () => {  const events = [
    { summary: '开场：主角接到电话', at: 1 },
    { summary: '第一晚：小熊出现', at: 2 },
    { summary: '躲进衣柜，小熊停在门外', at: 3 },
    { summary: '「一个人捉迷藏」的仪式：米、指甲、红线', at: 4 },
  ]
  const card = buildGameCard({ scope: 'one_man_hide', scopeTitle: '一个人的捉迷藏', state: { events }, now: NOW })
  assert.ok(card.text.startsWith('《一个人的捉迷藏》｜进行中｜'), card.text)
  assert.ok(card.text.includes('小熊出现'))
  assert.equal(card.text.includes('开场：主角接到电话'), false, 'only the newest three beats')
  assert.ok(card.text.includes('；'))
  assert.equal(card.meta.quality, 'skeleton')
  assert.equal(card.meta.coversAt, 4)
})

test('a completion inside a long sentence still counts, a question does not', () => {
  const state = { events: [{ summary: '画面停在「Happy End 一起生活下去」的结局卡', at: 5 }] }
  assert.equal(finishedPhase(state.events), true)
  assert.equal(buildGameCard({ scope: 'x', state, now: NOW }).meta.phase, 'finished')
  assert.equal(finishedPhase([{ summary: '她问：这就是结局吗？' }]), false)
  // GAME OVER in these games usually means "reload the save", not "the run ended".
  assert.equal(finishedPhase([{ summary: '小熊贴到主角身边，主角直接 game over' }]), false)
})

test('a title inside the newest event wins over the window title', () => {
  const card = buildGameCard({
    scope: 'edge_tab',
    scopeTitle: 'ED A_哔哩哔哩_bilibili 和另外 3 个页面 - 个人 - Microsoft Edge',
    now: NOW,
    state: { events: [{ summary: '片尾出现《牢籠 ROUKAGO》与 STAFF 名单', at: 7 }] },
  })
  assert.equal(card.meta.game, '牢籠 ROUKAGO')
})

test('the window title is cleaned when nothing better exists', () => {
  assert.equal(
    cleanScopeTitle('第三章_哔哩哔哩_bilibili 和另外 6 个页面 - 个人 - Microsoft Edge'),
    '第三章',
  )
  assert.equal(cleanScopeTitle('妖怪_异界_惨死的伙伴_11b3368c'), '妖怪 异界 惨死的伙伴')
  assert.equal(
    gameNameOf({ scopeTitle: '细思极恐_姐姐意外失声_405009c1', scope: '细思极恐_姐姐意外失声_405009c1' }).length > 0,
    true,
  )
})

test('a long recap is clipped but keeps the open questions', () => {
  const card = buildGameCard({
    scope: 'long',
    now: NOW,
    state: {
      summary: { text: '事'.repeat(400), at: 10 },
      threads: [{ question: '第一问', status: 'open' }, { question: '第二问', status: 'open' }],
    },
  })
  assert.ok([...card.text].length <= 300, String([...card.text].length))
  assert.ok(card.text.endsWith('｜未解：第一问、第二问'))
  assert.ok(card.text.startsWith('《'))
})

test('guesses and unknown people never enter a card', () => {
  const card = buildGameCard({
    scope: 'guess',
    now: NOW,
    state: {
      events: [
        { summary: '看到血', at: 1, layer: 'observation' },
        { summary: '猜是谋杀', at: 2, layer: 'hypothesis' },
      ],
      threads: [
        { question: '是他吗', status: 'open', layer: 'hypothesis' },
        { question: '钥匙在哪', status: 'open', layer: 'observation' },
      ],
      characters: [{ name: '神秘人', known: false }],
    },
  })
  assert.equal(card.text.includes('猜是谋杀'), false)
  assert.equal(card.text.includes('是他吗'), false)
  assert.ok(card.text.includes('钥匙在哪'))
  assert.equal(card.meta.cast, undefined)
})

test('a cast without events still makes a card', () => {
  const card = buildGameCard({
    scope: 'cast-only',
    scopeTitle: '某个试玩',
    now: NOW,
    state: { characters: [{ name: '慧音', role: '妖狐', known: true }, { name: '苍叶', role: '', known: true }] },
  })
  assert.ok(card.text.includes('已知人物：慧音、苍叶'), card.text)
  assert.equal(card.meta.quality, 'skeleton')
})

test('an empty space makes no card at all', () => {
  assert.equal(buildGameCard({ scope: 'msedge', state: {}, now: NOW }), null)
  assert.equal(buildGameCard({ scope: '', state: {}, now: NOW }), null)
  assert.equal(buildGameCard({ scope: 'x', state: { summary: { text: '   ' }, events: [] } }), null)
})

test('the same state and clock always produce the same card', () => {
  const state = {
    summary: { text: '某一章的前情', at: 10 },
    threads: [{ question: '问题是这个', status: 'open' }],
    characters: [{ name: '甲', known: true }],
    events: [{ summary: '最后一件事', at: 20 }],
  }
  const one = buildGameCard({ scope: 's', scopeTitle: '窗', state, now: NOW })
  const two = buildGameCard({ scope: 's', scopeTitle: '窗', state, now: NOW })
  assert.deepEqual(one, two)
})
