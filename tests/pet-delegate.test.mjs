/**
 * `petDelegateToPet`: 肥鱼实况把「裁切」和「队列」两件事都交给鱼你一起。
 *
 * 触发点是一次实测：鱼你一起自己按 `bubbleMaxChars` 拆条、自己排队，而这一侧
 * 还先把长句切成最多三条 28 字的气泡、再排进自己的 FIFO。同一件事做两遍，代价
 * 是第四条以后的句子当场丢掉。打开这个开关后整段原文（连着 〔cue〕 语法标记）
 * 一次递过去，本地的预算与队列都空转。
 *
 * 保留的只有两件与长度无关的事：Markdown 清洗，以及提示词/角色泄漏的拒绝——
 * 那不是裁切，是「这句话根本不该说给玩家听」。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { PET_LINE_CAP, preparePetText } from '../lib/pet-contract.js'
import { chatReplyToPetSegments } from '../lib/chat-mirror.js'
import { fishWithUScript } from '../lib/fish-withu-script.js'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** 一句 22 字的完整话；四句 88 字，远超 28 字的单气泡预算。 */
const LONG = '这是一句足够长的话，用来证明整段都会原样通过。'.repeat(4)

test('托管清洗保留整段原文：不裁字、不加省略号', () => {
  const plan = preparePetText(LONG)
  assert.equal(plan.ok, true)
  assert.equal(plan.text, LONG)
  assert.ok(plan.chars > PET_LINE_CAP * 3, `expected the whole line, got ${plan.chars} chars`)
})

test('托管清洗仍然拒绝角色头与提示词泄漏', () => {
  const leak = preparePetText('user[肥鱼实况] 你刚才看到的画面是一间书房')
  assert.equal(leak.ok, false)
  assert.equal(leak.reason, 'role-header')
  // 去掉 Markdown 之后才拼出来的模板同样拒绝。
  const rebuilt = preparePetText('回**复规则**：每次只说一句话')
  assert.equal(rebuilt.ok, false)
  assert.equal(rebuilt.reason, 'prompt-template')
})

test('托管清洗把空回复和裸「无」判成没有内容', () => {
  assert.equal(preparePetText('   ').ok, false)
  assert.equal(preparePetText('').reason, 'empty')
})

test('聊天的长回复在托管时是一条整段，不托管时仍然是多条', () => {
  const delegated = chatReplyToPetSegments(LONG, { limit: PET_LINE_CAP, maxSegments: 3, delegate: true })
  assert.equal(delegated.ok, true)
  assert.equal(delegated.segments.length, 1)
  assert.equal(delegated.text, LONG)
  assert.equal(delegated.shortened, false)

  const split = chatReplyToPetSegments(LONG, { limit: PET_LINE_CAP, maxSegments: 3 })
  assert.ok(split.segments.length > 1, 'the local path still splits a long answer')
})

test('托管时语法标记〔cue〕跟着整段走，不会被「装不下」判掉', () => {
  const delegated = fishWithUScript({ text: LONG, animation: '吃白饭', marker: 'fish', petLimit: 28, enforceBudget: false })
  assert.equal(delegated.cue, '〔微笑〕')
  assert.equal(delegated.emotion, 'happy')
  assert.equal(delegated.text, '〔微笑〕' + LONG)

  // 回到本地预算，同一个 cue 会被丢掉——这正是托管要绕开的那道网。
  const local = fishWithUScript({ text: LONG, animation: '吃白饭', marker: 'fish', petLimit: 28 })
  assert.equal(local.cue, '')
  assert.equal(local.dropped, 'budget')
  assert.equal(local.text, LONG)
})

test('开关在配置 schema、game_config 工具和设置页三处都有', () => {
  assert.match(source, /petDelegateToPet: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /petDelegateToPet: \{ type: 'boolean', description: 'Fish with U only/)
  assert.match(source, /if \(typeof args\.petDelegateToPet === 'boolean'\) patch\.petDelegateToPet = args\.petDelegateToPet/)
  assert.match(source, /const petDelegateToPet = \(\) => readOption\(config, 'petDelegateToPet', false\) === true/)
  assert.match(source, /const petDelegatesNative = \(\) => petDelegateToPet\(\) && petBackendKind\(\) === 'fish-withu'/)

  const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')
  assert.match(client, /FIELDS\.push\('petDelegateToPet'\)/)
  assert.match(client, /onChange: \(on\) => update\('petDelegateToPet', on\)/)
})

test('托管时不进本地队列，直接交给桌宠自己的队列', () => {
  const petSay = source.slice(source.indexOf('async function petSay('), source.indexOf('/** Wake instruction preset, with the legacy custom flag'))
  assert.match(petSay, /const delegate = petDelegatesNative\(\) && marker !== 'fact'/)
  assert.match(petSay, /const shaped = delegate\n\s+\? \{ \.\.\.preparePetText\(text, \{ allowInternalState \}\)/)
  assert.match(petSay, /if \(delegate\) \{/)
  assert.match(petSay, /return deliverPetLine\(entry\)/)
  // 队列仍然只服务非托管路径。
  assert.match(petSay, /const outcome = petQueueFor\(\)\.push\(entry, Date\.now\(\)\)/)
})

test('托管时按句拆条让位给桌宠', () => {
  assert.match(source, /const splitMax = delegate \? 0 : petSplitSegments\(\)/)
  assert.match(source, /kind: 'pet-delegate'/)
  assert.match(source, /enforceBudget: !petDelegatesNative\(\)/)
})

test('事实句（HUD 读数）不托管，仍然按预算裁', () => {
  assert.match(source, /const delegate = petDelegatesNative\(\) && marker !== 'fact'/)
  assert.match(source, /const delegate = petDelegatesNative\(\) && receipt\.kind !== 'fact'/)
})

/**
 * 2026-12-12 复盘：玩家问到 OCR / 线索本这类内部状态词的自答，聊天镜像先按
 * 「玩家主动问答」放行，进了 petSay 又被默认的泄漏过滤拦掉。日志却写 accepted，
 * 于是现场看到的现象是「回复没有交给桌宠，气泡里也没有」。
 */
test('玩家问答的内部状态许可要一路带进 petSay，且镜像不谎报 accepted', () => {
  const petSay = source.slice(source.indexOf('async function petSay('), source.indexOf('/** Wake instruction preset, with the legacy custom flag'))
  assert.match(petSay, /const allowInternalState = options\.allowInternalState === true/)
  assert.match(petSay, /preparePetText\(text, \{ allowInternalState \}\)/)
  assert.match(petSay, /shapeForPet\(text, shapedLimit, allowInternalState\)/)

  const mirror = source.slice(source.indexOf('async function mirrorChatReplyToPet('), source.indexOf('async function petSay('))
  assert.match(mirror, /allowInternalState: true \}/)
  assert.match(mirror, /status: delivered \? 'accepted' : 'dropped'/)
  assert.match(mirror, /return delivered === true/)
})

/** 去重丢弃曾经完全不留痕：气泡没出现，日志里也查不到为什么。 */
test('重复句和空句被丢掉时留下可查的 outcome', () => {
  assert.match(source, /status: 'duplicate'/)
  assert.match(source, /reason: clean === '' \? 'empty' : 'same-as-last'/)
})
