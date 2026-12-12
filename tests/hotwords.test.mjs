import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_HOTWORDS,
  aliasHits,
  formatAliasText,
  formatHotwordText,
  mergeAliases,
  mergeHotwords,
  parseAliasText,
  parseHotwordText,
  removeHotwords,
} from '../lib/hotwords.js'

test('解析：逗号、顿号、空格混排都拆开，去重并丢掉单字', () => {
  const terms = parseHotwordText('梅莉，诺亚、格特劳德 兔子先生;梅莉')
  assert.deepEqual(terms, ['梅莉', '诺亚', '格特劳德', '兔子先生'])
  assert.deepEqual(parseHotwordText('的，了'), [], 'single characters are particles, not names')
  assert.deepEqual(parseHotwordText(''), [])
})

test('解析：去掉引号与括号，长度上限内保留', () => {
  assert.deepEqual(parseHotwordText('「人偶病」'), ['人偶病'])
  assert.deepEqual(parseHotwordText('（第三休息室）'), ['第三休息室'])
  assert.deepEqual(parseHotwordText('一二三四五六七八九十十一十二'), [], '13 chars is past the cap')
})

test('合并：保留旧顺序，新词追加，重复不重复加', () => {
  const result = mergeHotwords(['梅莉', '诺亚'], ['格特劳德', '梅莉', '的'])
  assert.deepEqual(result.terms, ['梅莉', '诺亚', '格特劳德'])
  assert.deepEqual(result.added, ['格特劳德'])
  assert.deepEqual(result.rejected, ['的'], 'a single character is rejected, not silently added')
})

test('合并：到上限后拒绝新词，旧词不动', () => {
  const full = Array.from({ length: MAX_HOTWORDS }, (_, i) => `角色${i}`)
  const result = mergeHotwords(full, ['新角色'])
  assert.equal(result.terms.length, MAX_HOTWORDS)
  assert.deepEqual(result.added, [])
  assert.deepEqual(result.rejected, ['新角色'])
})

test('移除：只删存在的词，其余顺序保持', () => {
  const result = removeHotwords(['梅莉', '诺亚', '梅里'], ['梅里', '不存在'])
  assert.deepEqual(result.terms, ['梅莉', '诺亚'])
  assert.deepEqual(result.removed, ['梅里'])
})

test('格式化：稳定往返', () => {
  const terms = ['梅莉', '诺亚']
  assert.equal(formatHotwordText(terms), '梅莉，诺亚')
  assert.deepEqual(parseHotwordText(formatHotwordText(terms)), terms)
})

test('别名：解析 听错→正确，忽略坏行与自身映射', () => {
  const map = parseAliasText('美丽→梅莉\n梅里→梅莉\n→空\n坏行\n梅莉→梅莉')
  assert.deepEqual([...map.entries()], [['美丽', '梅莉'], ['梅里', '梅莉']])
  assert.equal(formatAliasText(map), '美丽→梅莉\n梅里→梅莉')
})

test('别名：合并保留旧映射，允许覆盖同一个听错写法', () => {
  const first = mergeAliases(new Map(), ['美丽→梅莉', '努瓦→诺亚'])
  assert.deepEqual(first.added, ['美丽→梅莉', '努瓦→诺亚'])
  const second = mergeAliases(first.map, ['美丽→梅莉香', '无→无'])
  assert.equal(second.map.get('美丽'), '梅莉香')
  assert.deepEqual(second.rejected, ['无→无'])
})

test('别名：只做提示，不改写文本', () => {
  const map = new Map([['美丽', '梅莉']])
  assert.deepEqual(aliasHits(map, '美丽，请多关照'), [{ from: '美丽', to: '梅莉' }])
  assert.deepEqual(aliasHits(map, '这是个美丽的地方'), [{ from: '美丽', to: '梅莉' }],
    'still a hit: the caller decides from context whether it is the name')
  assert.deepEqual(aliasHits(map, ''), [])
  assert.deepEqual(aliasHits(new Map(), '美丽'), [])
})
