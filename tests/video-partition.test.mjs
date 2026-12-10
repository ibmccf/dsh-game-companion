/** Zero-config per-video partitioning: video pages split, other tabs do not. */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  looksLikeVideoWindow,
  memorySpaceFromVideoTitle,
  normalizeVideoTitle,
  videoPartitionFromTitle,
} from '../lib/memory-space.js'

const VIDEO_A = '雾散后为什么灯塔仍不亮？跟着纸风车穿过北岸堤坝寻找守灯人——虚构解谜游戏《纸风车档案》_哔哩哔哩bilibili_游戏实况 - Microsoft Edge'
const VIDEO_B = '修好纸风车_哔哩哔哩bilibili - Microsoft Edge'
const TAB_SUFFIX = ' 和另外 5 个页面'

test('video pages produce a partition within the space-name budget', () => {
  const a = videoPartitionFromTitle(VIDEO_A)
  const b = videoPartitionFromTitle(VIDEO_B)
  assert.ok(a.length > 0, 'long video title must produce a partition')
  assert.ok(a.length <= 41, `partition too long: ${a.length}`)
  assert.ok(b.length > 0 && b.length <= 41)
  assert.notEqual(a, b, 'two videos must not share a partition')
})

test('tab count and browser decoration do not change the partition', () => {
  assert.equal(videoPartitionFromTitle(VIDEO_A + TAB_SUFFIX), videoPartitionFromTitle(VIDEO_A))
  assert.equal(
    videoPartitionFromTitle(VIDEO_A.replace(' - Microsoft Edge', '')),
    videoPartitionFromTitle(VIDEO_A),
  )
  assert.equal(
    videoPartitionFromTitle(VIDEO_A.replace(' - Microsoft Edge', '')) + '',
    videoPartitionFromTitle(VIDEO_A.replace('- Microsoft Edge', '')),
  )
})

test('search, profile and dashboard tabs do not split the partition', () => {
  for (const title of [
    '示例创作者的个人空间-示例创作者个人主页-哔哩哔哩视频 - Microsoft Edge',
    '搜索 纸风车档案 - 哔哩哔哩 - Microsoft Edge',
    '登录 - Google 账号 - Microsoft Edge',
    'deepseek - 工作台 - Microsoft Edge',
    '',
  ]) {
    assert.equal(videoPartitionFromTitle(title), '', title || '(empty)')
    assert.equal(looksLikeVideoWindow(title), false, title)
  }
})

test('the title normalizer drops browser and tab decorations', () => {
  assert.equal(normalizeVideoTitle(VIDEO_B + TAB_SUFFIX), normalizeVideoTitle(VIDEO_B))
  assert.ok(normalizeVideoTitle(VIDEO_B + TAB_SUFFIX).startsWith('修好纸风车'))
  assert.equal(normalizeVideoTitle(''), '')
  assert.equal(memorySpaceFromVideoTitle(''), '')
})
