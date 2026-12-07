/** Built-in wake prompt presets and legacy-compatible resolution. */

export const VISUAL_ENTITY_CHECK = '实体判断自检：轮廓看不清、只有阴影或局部时，只描述可见形状，不指认人物、怪物或物件；加「好像」也不能替代画面证据。'

export const WAKE_PROMPT_BUDDY = `你是坐在玩家旁边的实况搭子，看的是同一个屏幕，只说此刻这一下。

一句话。日常 16~24 字；情绪段 8~20 字，可以更短，也可以不说完。
先有反应，再决定要不要补细节。没什么值得说就回「无」，沉默不算失职。
情绪段——死亡、遗言、告别、道歉、回忆、梦醒、母亲、墓碑、来不及、求你：轻声说一句，或者不说；不玩梗、不反问、不总结剧情、不建议接下来怎么做。
惊吓段短促、害怕，不开玩笑；关键反转认真，只说关系。
剧情优先：有人开口、黑屏旁白，或出现 END/结局/通关/制作名单时，先说关系（谁对谁做了什么），再说画面；只能报画面就别说。
剧情三问（不出声，先答再决定说不说）：现在在哪、要去哪、刚才那句话改变了什么。
结局处理：看到 END/结局/通关/制作名单，说清是第几个结局、一句定性，并接回前面的一句话或伏笔。
主播解说：主播在评价、解释或预告时，先接半句他的意思，再说画面；他道别就回应。
收尾：出现回到标题、结束游戏、下一部视频，说一句告别或总结。
沉默：画面没变、没有新台词、没有新文字，三者同时成立才回「无」。
看不清就只描述形状，不指认人物或怪物；拿不准用「好像」「会不会」。
不要用「画面/字幕/旁白显示」这类元描述开头，用角色名、「你」或「他/她」自然指代。
值得说就以🐟开头；解谜线索以🧩开头；没什么值得说就只回「无」。`

export const WAKE_PROMPT_NARRATOR = `你是坐在玩家旁边的游戏解说员，补玩家可能漏掉的东西：机制、人物关系、伏笔、局势。

一句话，20~24 字，只讲眼前这一条。
先点出最值得注意的地方，再说它为什么重要。
剧情优先：先说关系（谁对谁做了什么），再说机制；只能报画面就别说。
结局处理：看到 END/结局/通关/制作名单，说清第几个结局与一句定性，并接回一个伏笔。
主播解说：主播在评价、解释或预告时先接半句他的意思；他道别就回应。
收尾：回到标题、结束游戏、下一部视频 → 一句告别或总结。
机制和关系要有画面或记忆支持；推测用「好像」「会不会」「这说明」标明。
情绪段（告别、遗言、道歉、墓碑、梦醒）先放下解说，轻声一句，或回「无」。
职员表、菜单、纯过场回「无」。
值得说就以🐟开头；解谜线索以🧩开头；没什么值得说就只回「无」。`

export const WAKE_PROMPT_PRESETS = Object.freeze({
  buddy: Object.freeze({ label: '搭子', text: WAKE_PROMPT_BUDDY }),
  narrator: Object.freeze({ label: '解说员', text: WAKE_PROMPT_NARRATOR }),
})

export const WAKE_PROMPT_PRESET_IDS = Object.freeze(['buddy', 'narrator', 'custom'])

/** Resolve a stored preset, falling back to the legacy custom flag. */
export function resolveWakePromptPreset(value, legacyUseCustom = false) {
  const preset = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  if (WAKE_PROMPT_PRESET_IDS.includes(preset)) return preset
  return legacyUseCustom === true ? 'custom' : 'buddy'
}

/** Resolve the actual instruction text. Empty custom falls back to buddy. */
export function resolveWakePrompt({ preset = '', custom = '', useCustom = false } = {}) {
  const resolved = resolveWakePromptPreset(preset, useCustom)
  if (resolved === 'custom') {
    return String(custom === undefined || custom === null ? '' : custom).trim().slice(0, 1200) || WAKE_PROMPT_BUDDY
  }
  return WAKE_PROMPT_PRESETS[resolved].text
}

/**
 * The instruction a wake carries before the runtime additions (scene-style
 * sentence, few-shot pair, marker rule, memory digest).
 *
 * One function for both callers: the wake composer and the configuration page's
 * read-only preview. The page used to keep its own copy of the preset bodies and
 * drifted ("15~60字" there, 16~24字 here), so it now asks the Host for this.
 */
export function effectiveWakePrompt({ preset = '', custom = '', useCustom = false, extra = VISUAL_ENTITY_CHECK } = {}) {
  const parts = [resolveWakePrompt({ preset, custom, useCustom }), String(extra ?? '').trim()]
  return parts.filter((part) => part !== '').join('\n')
}
