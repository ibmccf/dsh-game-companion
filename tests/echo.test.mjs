/**
 * Self-echo detection: the pet bubble is inside the captured window, and the pet
 * can also speak its line, so the model's own sentence comes back through OCR or
 * ASR. These cases are taken from what a real session produced (round 5,
 * `复盘与计划/debrief-2026-12-05-synthesis/自听回声泄漏证据.csv`).
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { editDistance, flatText, isSelfEcho, longestCommonSubsequence, similarity } from '../lib/echo.js'

test('flatText keeps letters and digits, drops punctuation and spacing', () => {
  assert.equal(flatText('🐟 先别管倒影是不是你，感冒了！'), '先别管倒影是不是你感冒了')
  assert.equal(flatText('hi~我是新来的实习生～'), 'hi我是新来的实习生')
  assert.equal(flatText('  '), '')
  assert.equal(flatText(undefined), '')
})

test('a read-back of the pet line is an echo', () => {
  const said = ['先别管倒影是不是你，感冒了就离镜子远点。']
  assert.equal(isSelfEcho('先别管倒影是不是你，感冒了就离镜子远点。', said), true)
})

test('OCR reflowing the bubble still matches', () => {
  const said = ['艾尔希这声小欧文叫得挺亲挂电话前还甩个星星']
  assert.equal(isSelfEcho('艾尔希这声「小欧文」叫得挺亲', said), true)
  assert.equal(isSelfEcho('挂电话前还甩个☆', said), true)
})

test('ASR homophones still match: the audio copy is never an exact substring', () => {
  // [what ASR heard, what the model actually said]
  const pairs = [
    ['恐怖游戏里发作文书 是打算教读后感保命吗', '恐怖游戏里发作文书，是打算交读后感保命吗'],
    ['恐怖片配出鹰 气势当场被削一半', '恐怖片配初音，气势当场被削一半'],
    ['有鱼就对了 说不定是来揭我的', '有鱼就对了，说不定是来接我的'],
    ['全是空的 还问几十存的 这记性比鬼吓人', '全是空的还问几时存的，这记性比鬼吓人'],
    ['11岁就来跑恐怖片 彭年直接跳过', '十一岁就来跑恐怖片，童年直接跳过'],
    ['这个档加起来凑不出20秒 这进度有点勇', '四个档加起来凑不出二十秒，这进度有点勇'],
    ['我抬起头 发现王子来了', '我抬起头，发现王子来了'],
    ['陛下人却还好端端站着 这不科学', '响那么一下，人却还好端端站着，这不科学'],
    ['不知道了 笨蛋这一段满平夹颗粒 是想显究还是想糊弄过去', '这一段满屏加颗粒，是想显旧还是想糊弄过去'],
    ['没事的 和好吧这一串念下来香菜谱 还是不下锅了', '这一串念下来像菜谱，还是别下锅了'],
    ['我看这么久 接下来不出点事都说不过去', '铺垫这么久，接下来不出点事都说不过去'],
    ['架子来三个是打算排队吗?爸爸妈妈', '一下子来三个，是打算排队吗'],
    ['这就上升到素材相争了 进度有点快', '这就上升到色彩象征了，进度有点快'],
    ['店里熬起鸡汤 总觉得后面得连本带力还回来我真香 嗯?', '恐怖片里熬起鸡汤，总觉得后面得连本带利还回来'],
    ['写明你就是玩家 这算是把话挑明了', '直接点名“你就是玩家”，这算是把话挑明了'],
    ['我们半天的设定 这是在拖时间吧', '讲了半天的设定，这是在拖时间吧'],
    ['都倒是二分半了 还在两房间 收尾别再冷不叮来一下', '都到十二分半了还在聊房间，收尾别再冷不丁来一下'],
    ['什么都没有 下一秒通常就来了重新来过', '说完“什么都没有”，下一秒通常就来了'],
    ['转一圈又回到这局 看来是这梦的固定台词了', '转一圈又回到这句，看来是这梦的固定台词了'],
    ['名单都开始滚了 还惦记着结局2呢', '名单都开始滚了，还惦记着结局二呢'],
  ]
  for (const [heard, said] of pairs) {
    assert.equal(isSelfEcho(heard, [said]), true, `missed echo: ${heard}`)
  }
})

test('a short remark inside a long game line is not an echo', () => {
  // The coverage score alone false-positives here: most of the short remark
  // appears in the long sentence in order. The length gate must reject it.
  const said = ['“特典房间”听着像发福利，进去多半是收惊吓（尬）']
  const longGameLine = '特典房间 听着像发福利 进去多半是收惊吓 她不是死掉了 她是因为生活中的琐事 她上吊自杀了 只不过还没死'
  assert.equal(isSelfEcho(longGameLine, said), false)
})

test('game dialogue that merely shares words is not an echo', () => {
  const said = ['先别管倒影是不是你，感冒了就离镜子远点。']
  assert.equal(isSelfEcho('镜子里居然有人在看我', said), false)
  assert.equal(isSelfEcho('卡兹米尔', said), false)
  assert.equal(isSelfEcho('恐怖片里提“之前的恋人”，这不就是催鬼上门吗', ['这一段满屏加颗粒，是想显旧还是想糊弄过去']), false)
})

test('single-character lines never match', () => {
  const said = ['好']
  assert.equal(isSelfEcho('好', said), false)
  assert.equal(isSelfEcho('嗯，没问题', said), false)
})

test('empty input and no history are safe', () => {
  assert.equal(isSelfEcho('', ['x']), false)
  assert.equal(isSelfEcho('有些句子', []), false)
  assert.equal(isSelfEcho('有些句子', ['', null, undefined]), false)
})

test('distance helpers behave on the shapes the callers use', () => {
  assert.equal(editDistance('abc', 'abc'), 0)
  assert.equal(editDistance('', 'abc'), 3)
  assert.equal(editDistance('kitten', 'sitting'), 3)
  assert.equal(longestCommonSubsequence('abcde', 'ace'), 3)
  assert.equal(similarity('有鱼就对了，说不定是来接我的', '有鱼就对了 说不定是来揭我的'), similarity('有鱼就对了 说不定是来揭我的', '有鱼就对了，说不定是来接我的'))
})
