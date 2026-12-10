/** Self-echo detection with synthetic OCR and ASR fixtures. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { editDistance, flatText, isSelfEcho, longestCommonSubsequence, similarity } from '../lib/echo.js'

test('flatText keeps letters and digits, drops punctuation and spacing', () => {
  assert.equal(flatText('🐟 第 3 层，留意那盏灯！'), '第3层留意那盏灯')
  assert.equal(flatText('hi~我是值班的修表员～'), 'hi我是值班的修表员')
  assert.equal(flatText('  '), '')
  assert.equal(flatText(undefined), '')
})

test('a read-back of the pet line is an echo', () => {
  const said = ['先把纸风车收起来，外面快下雨了。']
  assert.equal(isSelfEcho('先把纸风车收起来，外面快下雨了。', said), true)
})

test('OCR reflowing the bubble still matches', () => {
  const said = ['云禾把铜铃挂在门边记得它上面有个月亮']
  assert.equal(isSelfEcho('云禾把「铜铃」挂在门边', said), true)
  assert.equal(isSelfEcho('记得它上面有个月亮☆', said), true)
})

test('ASR homophones still match: the audio copy is never an exact substring', () => {
  // Invented [heard, said] pairs exercise substitutions, insertions and reflow.
  const pairs = [
    ['先把纸风车收起来 外面快下鱼了', '先把纸风车收起来，外面快下雨了'],
    ['今天来修里机械钟 记得带好小扳手', '今天来修理机械钟，记得带好小扳手'],
    ['潮水涨了 我把旧串只先扶正', '潮水涨了，我把旧船只先扶正'],
    ['那片乌云绕过了海峡 今晚能看到越亮', '那片乌云绕过了海峡，今晚能看到月亮'],
    ['先把港口的路等打开 这样渔船才找得到路', '先把港口的路灯打开，这样渔船才找得到路'],
    ['窗外又有鸽自飞过 屋顶的红旗一直在飘', '窗外又有鸽子飞过，屋顶的红旗一直在飘'],
    ['木门后面好像有一派晒干的蘑菇', '木门后面好像有一排晒干的蘑菇'],
    ['给庭院的油桶刷一层油气吧', '给庭院的邮筒刷一层油漆吧'],
    ['天还早啊 那张纸袋李装了三颗拧檬', '那张纸袋里装了三颗柠檬'],
    ['还有一种可能 地图中间那条线试旧铁轨', '地图中间那条线是旧铁轨'],
    ['注意记录 风力过墙时会吹动门廊的铜铃', '风力过强时会吹动门廊的铜铃'],
    ['落叶多了是打算都少掉吗嗯', '落叶多了，是打算都烧掉吗'],
    ['先把小费桌上的白砂糖换成盐', '先把小飞桌上的白砂糖换成盐'],
    ['刚才见的那丛月季快廖谢了能不能多浇点水', '刚才见的那丛月季快凋谢了'],
    ['需要找个铁盒装好刚拾到的票跟', '需要找个铁盒装好刚拾到的票根'],
    ['原来那六本旧书都是从邻县运乃的', '原来那六本旧书都是从邻县运来的'],
    ['慢下来听 后竹林里应该还有一架水车', '后竹林里应该还有一架水车'],
    ['看看罐子里装的是铜还是白银呢', '看看罐子里装的是铜还是白赢'],
    ['绕着旧市集走一圈就能找到蓬车', '绕着旧市集走一圈就能找到篷车'],
    ['八张船票只剩下最右边的哪一张', '八张船票只剩下最右边的那一张'],
  ]
  for (const [heard, said] of pairs) {
    assert.equal(isSelfEcho(heard, [said]), true, `missed echo: ${heard}`)
  }
})

test('a short remark inside a long game line is not an echo', () => {
  // The coverage score alone false-positives here: most of the short remark
  // appears in the long sentence in order. The length gate must reject it.
  const said = ['门边这口小铜铃听上去有点古怪（疑）']
  const longGameLine = '门边这口小铜铃听上去真有点奇怪 守门人却觉得那是楼上开窗的声音 于是把灯笼挂回屋檐 坐下来看那本旧账册'
  assert.equal(isSelfEcho(longGameLine, said), false)
})

test('game dialogue that merely shares words is not an echo', () => {
  const said = ['先把纸风车收起来，外面快下雨了。']
  assert.equal(isSelfEcho('窗户上居然有三个纸风车', said), false)
  assert.equal(isSelfEcho('北岸守灯人', said), false)
  assert.equal(isSelfEcho('木门上的油漆还是新的，不像搁了好多年', ['给庭院的邮筒刷一层油漆吧']), false)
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
  assert.equal(similarity('风力过强时会吹动门廊的铜铃', '风力过墙时会吹动门廊的铜铃'), similarity('风力过墙时会吹动门廊的铜铃', '风力过强时会吹动门廊的铜铃'))
})
