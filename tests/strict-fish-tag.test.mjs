import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { TAG_ANIMATIONS, parsePetReply, petReplyHint } from '../lib/pet-tag.js'
import { chatReplyToPetSegments } from '../lib/chat-mirror.js'
import { normalizeWakeReply } from '../lib/wake-input.js'

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')

function skip(text) {
  return parsePetReply(text, { puzzle: true }).allowed ? '' : 'missing-fish-marker'
}

for (const onlyMarked of [false, true]) {
  for (const animations of [false, true]) {
    test(`delivery onlyMarked=${onlyMarked}, animations=${animations}`, () => {
      const options = { onlyMarked, animations }
      const marked = parsePetReply(' 🐟 这下懂了（疑）。', options)
      assert.equal(marked.allowed, true)
      assert.equal(marked.body, '这下懂了。')
      assert.equal(marked.anim, animations ? TAG_ANIMATIONS.疑 : null)
      assert.equal(marked.tag, animations ? '疑' : null)
      assert.equal(parsePetReply('🐟这下懂了。', options).allowed, true)
      assert.equal(parsePetReply('这下懂了。', options).allowed, !onlyMarked)
      const ordinary = parsePetReply('这下懂了。（乐）', options)
      assert.equal(ordinary.allowed, !onlyMarked)
      assert.equal(ordinary.body, '这下懂了。')
      assert.equal(ordinary.anim, animations ? TAG_ANIMATIONS.乐 : null)
      assert.equal(parsePetReply('结算了。', { ...options, fact: true }).allowed, !onlyMarked)
      assert.equal(parsePetReply('🧩 看门牌。', options).allowed, false)
      assert.equal(parsePetReply('🧩 看门牌。', { ...options, puzzle: true }).allowed, true)
      assert.equal(normalizeWakeReply(parsePetReply('🐟 无（疑）', options).body).kind, 'none')
      assert.equal(parsePetReply('🐟（乐）', options).body, '')
      assert.equal(parsePetReply('🐟这条🐟真大（旁白）', options).body, '这条🐟真大（旁白）')
      const hint = petReplyHint(onlyMarked, animations)
      assert.equal(hint.includes('只播以'), onlyMarked)
      assert.equal(hint.includes('（疑）'), animations)
    })
  }
}

test('chat mirror and delegated text never speak the marker or gesture', () => {
  for (const delegate of [true, false]) {
    const plan = chatReplyToPetSegments('🐟\uFE0F 这下懂了。（乐）', { delegate })
    assert.deepEqual(plan.segments, ['这下懂了。'])
  }
})

test('the marker gates delivery, the trailing tag only picks a gesture', () => {
  // Every tagged line is delivered — that did not change.
  for (const tag of Object.keys(TAG_ANIMATIONS)) {
    assert.equal(skip(`🐟 真没想到这一幕。（${tag}）`), '')
  }
  assert.equal(skip('🐟 我也没想到（疑）。'), '', 'reuse legacy punctuation recognition')
  // 2026-12-10: a line without a usable tag used to stay in chat. The player asked
  // for it to reach the pet anyway, with the gesture simply missing.
  assert.equal(skip('🐟 她终于说出了遗言。'), '', 'no tag is no reason to stay silent')
  assert.equal(skip('🐟 她终于说出了遗言。（悲）'), '', 'an unknown bracket is ordinary text')
  assert.equal(skip('🐟 （疑）她真的走了。'), '', 'a leading bracket is not a tag')
  // Without the marker it is still chat, exactly as before.
  assert.equal(skip('按字幕原句，她最后只提到了约定。'), 'missing-fish-marker')
  assert.equal(skip('她终于笑了。（乐）'), 'missing-fish-marker')
  assert.equal(skip('🧩 对照门上的符号和纸条。'), '', 'legacy puzzle rules apply unchanged')
})

test('Host strips the marker before splitting or delegating and preserves direct chat and scare paths', () => {
  const reply = source.slice(source.indexOf('const receipt = activeDelivery'), source.indexOf("status: 'accepted',\n      shortened: shaped.shortened"))
  assert.match(reply, /if \(!receipt\) \{[\s\S]*onlyMarked && companionTurnToken !== null[\s\S]*mirrorChatReplyToPet\(message, message\.text\)/)
  assert.match(reply, /value = tagged\.body[\s\S]*if \(!tagged\.allowed\)[\s\S]*splitPetText\(value,[\s\S]*preparePetText\(value\)[\s\S]*petSay\(value, receipt, sayOptions\)/)
  assert.match(source, /async function deliverCannedScareReaction\([\s\S]*petSay\(line, null, \{ animation: anim/)
})

test('one final-send hint covers every watch template, but not puzzle-only notices', () => {
  assert.match(source, /await sendNotice\(winner\.text, \{ \.\.\.winner\.options, puzzleOnly: winner\.kind === 'puzzle-notice'/)
  assert.match(source, /!options\.puzzleOnly\) \{\s*const rule = .*petReplyHint\(markedRepliesOnly\(\), petAnimations\(\)\)[\s\S]*body \+= rule[\s\S]*bodyWithImage \+= rule[\s\S]*await wakeContent\(body, bodyWithImage/)
})
