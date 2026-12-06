/** Scene-aware reply policy for the watch companion. */

const CREDITS_STRONG_RE = /制作名单|制作者|特别鸣谢|特别感谢|素材提供|staff|credits|致谢|配音|音乐提供|立绘\s*[|｜/]|插图\s*[|｜/]|封面\s*[|｜/]|BGM\s*[:：]|测试\s*[:：]|ED\s*\d{1,2}/i
const CREDITS_WEAK_RE = /字幕志愿者|谢谢观看|谢谢大家|感谢观看/i
const MENU_STRONG_RE = /^(?:存档\s*\d*|无存档|保存|读取|设置|选项|菜单|开始游戏|新游戏|继续游戏|退出游戏|标题画面|返回标题|读取存档|保存存档)|按[^\n]{0,8}键|操作说明|键位/i
const MENU_WEAK_RE = /^(?:继续|开始)(?:$|[\s:：·])/i
const REVELATION_RE = /原来|其实|真相|说明|意味着|证明|不是.{0,10}而是|两个世界|两个.{0,6}(人|身份|恋人|情侣)|反转/
const SCARE_AUDIO_RE = /scream|shriek|glass|shatter|alarm|explosion|stinger|惊吓|尖叫|白闪/i

/**
 * How strongly one line indicates an end-credits sequence.
 * 0 none, 1 weak (a caption/watermark that also appears in normal footage),
 * 2 strong (a staff-list line).
 */
export function creditsStrength(text) {
  const line = String(text || '').trim()
  if (line === '') return 0
  if (CREDITS_STRONG_RE.test(line)) return 2
  if (CREDITS_WEAK_RE.test(line)) return 1
  return 0
}

/** How strongly one line indicates a menu/save-screen. 0 none, 1 weak, 2 strong. */
export function menuStrength(text) {
  const line = String(text || '').trim()
  if (line === '') return 0
  if (MENU_STRONG_RE.test(line)) return 2
  if (MENU_WEAK_RE.test(line)) return 1
  return 0
}

export function isCreditsText(text) {
  return creditsStrength(text) > 0
}

export function isMenuText(text) {
  return menuStrength(text) > 0
}

/**
 * @param {object} [input]
 * @param {string} [input.text]
 * @param {string} [input.audio]
 * @param {boolean} [input.scare]
 * @param {number} [input.tension]
 * @returns {{kind: string, suppressWake: boolean, allowBanter: boolean, style: string}}
 */
export function classifyScene({ text = '', audio = '', scare = false, tension = 0 } = {}) {
  if (scare || Number(tension) >= 0.8 || SCARE_AUDIO_RE.test(String(audio || ''))) {
    return { kind: 'scare', suppressWake: true, allowBanter: false, style: '这是惊吓段：短促、害怕、不要吐槽，不要解释剧情。' }
  }
  if (isCreditsText(text)) {
    return { kind: 'credits', suppressWake: true, allowBanter: false, style: '' }
  }
  if (isMenuText(text)) {
    return { kind: 'menu', suppressWake: true, allowBanter: false, style: '' }
  }
  if (REVELATION_RE.test(String(text || ''))) {
    return { kind: 'revelation', suppressWake: false, allowBanter: false, style: '这是关键反转：认真、简短，只点关系，不要玩梗，不要用（尬）。' }
  }
  return { kind: 'dialogue', suppressWake: false, allowBanter: true, style: '日常对话可以自然吐槽；不要连续使用（尬），一局里最多三分之一句子带（尬）。' }
}
