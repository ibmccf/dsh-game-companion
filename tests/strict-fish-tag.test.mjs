import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { STRICT_FISH_TAG_HINT, TAG_ANIMATIONS, splitMarker, splitTag, strictFishTagSkip } from '../lib/pet-tag.js'

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')

function skip(text) {
  const { text: body } = splitTag(text)
  const { marker } = splitMarker(body)
  return strictFishTagSkip(marker)
}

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

test('strict hint says the tag is optional and the marker decides delivery', () => {
  assert.match(STRICT_FISH_TAG_HINT, /以 🐟 开头的句子就会交给鱼你一起/)
  assert.match(STRICT_FISH_TAG_HINT, /句尾不带动作标签也照样播报/)
  assert.match(STRICT_FISH_TAG_HINT, /准确性优先.*照常在聊天里回答.*不必解释/)
  assert.match(STRICT_FISH_TAG_HINT, /解谜句 🧩 和「无」照常/)
  for (const tag of Object.keys(TAG_ANIMATIONS)) assert.ok(STRICT_FISH_TAG_HINT.includes(`（${tag}）`))
})

test('Host applies the filter only to automatic Fish with U replies, before pet routing', () => {
  assert.match(source, /fishWithURequireTag: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /const strictFishTagEnabled = \(\) => petBackendKind\(\) === 'fish-withu' && fishWithURequireTag\(\)/)
  const reply = source.slice(source.indexOf('const receipt = activeDelivery'), source.indexOf("status: 'accepted',\n      shortened: shaped.shortened"))
  assert.match(reply, /if \(!receipt\) \{[\s\S]*companionTurnToken !== null[\s\S]*mirrorChatReplyToPet\(message, block\.text\)[\s\S]*const strictSkip = strictFishTag \? strictFishTagSkip\(marked\.marker, animation\)/)
  assert.match(reply, /animation = null[\s\S]*strictFishTagSkip\(marked\.marker, animation\)/)
  assert.match(reply, /if \(strictSkip !== ''\) \{[\s\S]*status: 'chat-only', reason: strictSkip[^\n]*\n\s*return[\s\S]*if \(petOnlyMarked\(\)[\s\S]*petSay\(value, receipt, sayOptions\)/)
  assert.match(source, /async function deliverCannedScareReaction\([\s\S]*petSay\(line, null, \{ animation: anim/)
})

test('one final-send hint covers every watch template, but not puzzle-only notices', () => {
  assert.match(source, /await sendNotice\(winner\.text, \{ \.\.\.winner\.options, puzzleOnly: winner\.kind === 'puzzle-notice'/)
  assert.match(source, /if \(strictFishTagEnabled\(\) && !options\.puzzleOnly\) \{[\s\S]*body \+= rule[\s\S]*bodyWithImage \+= rule[\s\S]*await wakeContent\(body, bodyWithImage/)
})
