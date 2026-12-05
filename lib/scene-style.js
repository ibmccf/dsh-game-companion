/** Scene-aware reply policy for the watch companion. */

const CREDITS_RE = /字幕志愿者|制作名单|特别鸣谢|素材提供|staff|credits|ありがとう|谢谢观看|谢谢大家|致谢|配音|音乐提供/i
const MENU_RE = /^(保存|读取|设置|选项|菜单|继续游戏|退出游戏|标题画面|开始游戏|新游戏|回到标题)|按[^\n]{0,8}键|操作说明|键位/i
const REVELATION_RE = /原来|其实|真相|说明|意味着|证明|不是.{0,10}而是|两个世界|两个.{0,6}(人|身份|恋人|情侣)|反转/
const SCARE_AUDIO_RE = /scream|shriek|glass|shatter|alarm|explosion|stinger|惊吓|尖叫|白闪/i

export function isCreditsText(text) {
  return CREDITS_RE.test(String(text || ''))
}

export function isMenuText(text) {
  return MENU_RE.test(String(text || '').trim())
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
