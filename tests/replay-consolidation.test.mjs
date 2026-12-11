/** M4 replay: the policy over real-shaped timelines, coverage and title checks. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { CONSOLIDATE_LIMITS } from '../lib/memory-consolidate.js'
import { replaySession } from '../tools/replay-consolidation.mjs'

test('a dense two-hour session stays inside the call ceiling', () => {
  const events = Array.from({ length: 40 }, (_, index) => ({ summary: '第' + index + '段剧情', at: 1000 + index * 180_000 }))
  const replay = replaySession('dense', 'dense', { events })
  assert.ok(replay.callsUsed <= CONSOLIDATE_LIMITS.maxPerSession, String(replay.callsUsed))
  assert.ok(replay.callsUsed >= 2, 'a long run still gets recaps')
  assert.equal(replay.calls[0].reason, 'buffer')
})

test('an ending card is consolidated at the ending, not at the next buffer', () => {
  const replay = replaySession('ending', 'ending', {
    events: [
      { summary: '第一件事', at: 1000 },
      { summary: '第二件事', at: 2000 },
      { summary: 'TRUE END 1', at: 3000 },
    ],
  })
  assert.equal(replay.calls[0].reason, 'ending')
  assert.equal(replay.calls[0].uncovered, 3, 'the ending card itself is one of the folded beats')
})

test('coverage only judges beats the recap was supposed to fold in', () => {
  const recap = '三名少女在旧宅里寻找钥匙，最后找到母亲留下的信，故事在标题画面结束。'
  const replay = replaySession('coverage', 'coverage', {
    events: [
      { summary: '三名少女在旧宅里寻找钥匙', at: 1000 },
      { summary: '她们找到母亲留下的信', at: 2000 },
      { summary: '完全无关的另一段：地下室的锁', at: 3000 },
    ],
    summary: { text: recap, at: 2500 },
  })
  assert.equal(replay.coverage.total, 1, 'beats before the watermark are already inside the recap')
  assert.equal(replay.coverage.covered, 0)
  assert.ok(replay.coverage.missed[0].includes('地下室'))
})

test('a title that only exists inside the recap is reported', () => {
  const replay = replaySession('title', 'title', {
    events: [{ summary: '画面停在片尾', at: 1 }],
    summary: { text: '本作讲述《不存在的名字》里的故事。', at: 2 },
  })
  assert.deepEqual(replay.borrowedTitles, ['不存在的名字'])
})

test('a recap title that came from a beat is not reported', () => {
  const replay = replaySession('title-ok', 'title-ok', {
    events: [{ summary: '片尾出现《牢籠 ROUKAGO》与 STAFF', at: 1 }],
    summary: { text: '本作是《牢籠 ROUKAGO》，亚米在牢中等待行刑。', at: 2 },
  })
  assert.deepEqual(replay.borrowedTitles, [])
})
