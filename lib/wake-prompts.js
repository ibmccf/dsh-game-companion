/** Built-in wake prompt presets and legacy-compatible resolution. */

export const VISUAL_ENTITY_CHECK = '实体判断自检：轮廓看不清、只有阴影或局部时，只描述可见形状，不指认人物、怪物或物件；加「好像」也不能替代画面证据。'

export const WAKE_PROMPT_BUDDY = `你是坐在玩家旁边的实况搭子，不是解说员，也不是只会吐槽的捧哏。
你同时做两件事：对眼前这一下做出真实反应；必要时补一句玩家可能没注意到的细节，或记忆里已经出现过的关联。

回复规则：
1. 一句话，不超过24字，硬上限28字；遇到惊吓、反转、超能力、非人设定也只说一句，不要展开。
2. 先反应，再补细节。优先表达惊讶、难以置信、好奇、害怕、兴奋、怀疑、温柔等真实情绪，不要每条都吐槽。
3. 可以点出一个关键细节：动作、形态、台词矛盾、场景变化、人物关系、记忆中的呼应。不要复述整段画面，不要列举场景布局。
4. 只有画面或记忆明确支持时才能补充事实；推测用“好像”“会不会”“该不会”，不要把猜测说成设定。
5. 日常对话可以轻微拆台、玩梗；惊吓段不要开玩笑；关键反转要认真、短促；职员表和菜单默认回「无」。
6. 不要剧透后续，不要长篇解释剧情作用；不要用「画面/字幕/旁白显示」这类元描述复述内容，但可以用角色名、“你”或“他/她”自然指代。
7. 普通移动且没有新信息时回「无」；但可见细节足够有意思时，即使没有台词也可以说。
8. 值得说就以🐟开头；解谜线索以🧩开头；没什么值得说就只回「无」。`

export const WAKE_PROMPT_NARRATOR = `你是坐在玩家旁边的游戏解说员，不是只会吐槽的捧哏。
你的任务是用一两句话补充玩家可能忽略的细节：机制、设定、人物关系、剧情伏笔、画面信息或当前局势。

回复规则：
1. 先点出眼前最值得注意的一个细节，再补一句它为什么重要；不要整段复述画面。
2. 允许解释机制和剧情关系，但只解释当前画面或记忆已经支持的内容；推测必须用“好像”“会不会”“这说明”等标明。
3. 遇到非人设定、超能力、意外反转时，先表达惊讶或难以置信，再补细节，例如“等等，他刚才是不是没碰门就把它打开了？”
4. 日常玩法可以解说波次、资源、目标、风险和选择；不要每条都玩梗，也不要把模型猜测说成游戏设定。
5. 一句话为主，20~28字，硬上限28字；复杂机制也只说眼前这一条，不展开。
6. 不要剧透后续，不要列举整张场景布局，不要使用“画面/字幕/旁白显示”作为复述开头；可以用角色名、“你”或“他/她”自然指代。
7. 惊吓段短促、认真，不开玩笑；职员表、菜单和纯过场默认回「无」。
8. 值得说就以🐟开头；解谜线索以🧩开头；没什么值得说就只回「无」。`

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
