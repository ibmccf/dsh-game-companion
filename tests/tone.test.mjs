import assert from 'node:assert/strict'
import test from 'node:test'
import { canTakeParticle, mulberry32, splitSentences, toneLine } from '../lib/tone.js'

const TAILS = ['啊', '啦', '嘛', '吧', '的']

test('the same seed always gives the same line', () => {
  const line = '这哪是工作电话，这是心动来电'
  for (const seed of [1, 7, 42, 999]) {
    assert.equal(toneLine(line, { seed, limit: 28 }), toneLine(line, { seed, limit: 28 }))
  }
  const seen = new Set()
  for (let seed = 0; seed < 50; seed += 1) seen.add(toneLine(line, { seed, limit: 28 }))
  assert.ok(seen.size > 1, 'different seeds must not collapse to one output')
})

test('tone only adds characters, never rewrites or drops any', () => {
  const lines = [
    '这哪是工作电话，这是心动来电',
    '有些话，到了墓前才说得出口',
    '这扇门后面有东西，先别急着推',
    '她一直在说对不起，可该道歉的好像不是她',
  ]
  for (const line of lines) {
    for (let seed = 0; seed < 60; seed += 1) {
      const out = toneLine(line, { seed, strength: 'normal', limit: 120 })
      // Strip one inserted particle and one trailing hesitation; the rest must be identical.
      let rest = out
      for (const tail of TAILS) rest = rest.replace(new RegExp(tail + '([。！？…]*)$'), '$1')
      rest = rest.replace(/^(嗯……|呃，|……|这个，)/, '')
      assert.equal(rest, line, `seed ${seed}: ${out}`)
    }
  }
})

test('a bubble never opens with a hesitation: the first sentence is left alone', () => {
  for (let seed = 0; seed < 400; seed += 1) {
    const out = toneLine('这游戏真难', { seed, strength: 'normal', limit: 28 })
    assert.doesNotMatch(out, /^(嗯……|呃，|……|这个，)/, `seed ${seed}: ${out}`)
  }
})

test('digits, quotes and code spans are never touched', () => {
  for (const line of ['门口是 117 号', '她说「等我回来」', '按 `git status` 看一下', '看 https://example.com/x', '操作：先按左边']) {
    for (let seed = 0; seed < 40; seed += 1) {
      assert.equal(toneLine(line, { seed, strength: 'normal', limit: 120 }), line)
    }
  }
})

test('a line that would overflow the bubble budget is returned untouched', () => {
  const line = '这哪是工作电话，这是心动来电'
  const capped = toneLine(line, { seed: 7, strength: 'normal', limit: 12 })
  assert.equal(capped, line)
  // Whatever fits still fits: the guard must not depend on whether a tail was drawn.
  for (let seed = 0; seed < 80; seed += 1) {
    assert.ok([...toneLine(line, { seed, limit: 30 })].length <= 30)
  }
})

test('off is a no-op, and short or non-Chinese lines are skipped', () => {
  const line = '这哪是工作电话，这是心动来电'
  assert.equal(toneLine(line, { strength: 'off', seed: 7 }), line)
  assert.equal(toneLine('好', { seed: 7 }), '好')
  assert.equal(toneLine('OK let us go', { seed: 7 }), 'OK let us go')
  assert.equal(toneLine('', { seed: 7 }), '')
})

test('particles respect grammar gates: no 吧 on a plain statement, no tail after 啊', () => {
  assert.equal(canTakeParticle('先看左边'), true)
  const statement = '这是心动来电'
  for (let seed = 0; seed < 200; seed += 1) {
    const out = toneLine(statement, { seed, strength: 'normal', limit: 40 })
    assert.ok(!out.endsWith('吧。'), `seed ${seed}: ${out}`)
  }
  assert.equal(canTakeParticle('这事挺麻烦啊'), false, 'already ends in a particle')
  assert.equal(canTakeParticle('看吧'), false)
})

test('lines about death, grief or blood are never given a playful particle', () => {
  const serious = [
    '她死了那么多次，最后换来的，是三个人一起站着',
    '有些话，到了墓前才说得出口',
    '她还念叨着爸妈会来找她，这句最疼',
    '玩偶肚子里会流出这种血',
    '这句对不起，她练了很多年',
  ]
  for (const line of serious) {
    for (let seed = 0; seed < 60; seed += 1) {
      assert.equal(toneLine(line, { seed, strength: 'normal', limit: 120 }), line, line)
    }
  }
})

test('the two guards can be released one at a time, and stay on by default', () => {
  // 引号/数字这一道：默认挡，guardSpans:false 放行（代码块和链接永远挡）。
  const quoted = '她说「我们一起走吧」'
  assert.equal(canTakeParticle('「我们一起走吧」'), false, '默认整句不动')
  assert.equal(canTakeParticle('「我们一起走吧」', { guardSpans: false }), true, '关掉后可以挂')
  assert.equal(canTakeParticle('看这个 https://example.com', { guardSpans: false }), false, '链接永远是硬禁区')
  assert.equal(canTakeParticle('用 `toneLine` 试试', { guardSpans: false }), false, '行内代码永远是硬禁区')

  let released = 0
  for (let seed = 0; seed < 80; seed += 1) {
    if (toneLine(quoted, { seed, strength: 'normal', limit: 120, guardSpans: false }) !== quoted) released += 1
    assert.equal(toneLine(quoted, { seed, strength: 'normal', limit: 120 }), quoted, '默认 guardSpans 保持整句不动')
  }
  assert.ok(released > 0, 'guardSpans:false 时至少有一个 seed 能挂上尾巴')

  // 沉重词这一道：默认挡，guardSerious:false 放行。
  const serious = '他说对不起，然后就走了'
  let seriousReleased = 0
  for (let seed = 0; seed < 80; seed += 1) {
    if (toneLine(serious, { seed, strength: 'normal', limit: 120, guardSerious: false }) !== serious) seriousReleased += 1
    assert.equal(toneLine(serious, { seed, strength: 'normal', limit: 120 }), serious, '默认 guardSerious 保持整句不动')
  }
  assert.ok(seriousReleased > 0, 'guardSerious:false 时至少有一个 seed 能挂上尾巴')
})

test('splitSentences keeps every separator in place', () => {
  assert.deepEqual(splitSentences('先这样。再等等！'), [{ body: '先这样', sep: '。' }, { body: '再等等', sep: '！' }])
  assert.deepEqual(splitSentences('没有标点'), [{ body: '没有标点', sep: '' }])
})

test('mulberry32 is deterministic and stays inside [0, 1)', () => {
  const a = mulberry32(7)
  const b = mulberry32(7)
  for (let i = 0; i < 20; i += 1) {
    const value = a()
    assert.equal(value, b())
    assert.ok(value >= 0 && value < 1)
  }
})
