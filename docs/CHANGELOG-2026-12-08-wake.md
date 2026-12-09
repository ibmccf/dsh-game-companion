# 唤醒改造 · 2026-12-08 晚

针对《扭曲的脸》复盘里量出来的四个问题动手，全部在配置页可开关、可调数值。BUILD 54 → **55**。

## 改了什么

| # | 问题（复盘证据） | 改法 | 配置项 | 默认 |
| --- | --- | --- | --- | --- |
| 1 | 疑问/惊恐/自问自答都只 +10 分，对着 45 分门槛**永远唤不醒**；本局 text-wake 只 5/76 = 6.6% | 打分器分三级，权重可调；这三类另有**自己的分数门槛**（否则 25 分的疑问仍过不了 45） | `textWakeQuestionScore` / `textWakeSurpriseScore` / `textWakeSelfAskScore` / `textWakeUrgentMinScore` | 25 / 20 / 30 / 25 |
| 2 | 这类事件是瞬时的，等满 30 秒再答就不是迟答而是答错 | 允许插队：跳过画面唤醒后的静默期与共用间隔，只受自己的最小间隔约束；**每 10 分钟条数上限照旧** | `textWakeUrgentBypass` / `textWakeUrgentMinGapSec` | 开 / 8 秒 |
| 3 | 回声过滤 `minLengthRatio=0.6` 会**直接跳过比对**，ASR 把游戏音轨和自己的朗读拼成长句后，17 条自回声全放过 | 先分句再逐句比对；片段长度与相似度可调 | `echoSplitSentences` / `echoMinClauseLength` / `echoMinClauseSimilarity` | 开 / 6 字 / 0.85 |
| 4 | 闪屏被判 `visual-only` → `insufficient`，**36 次一次都没唤醒模型**（只当闭嘴信号） | 新增独立通道：带那一刻的帧唤醒一次、只看一眼、说一句短的；**不写静音窗口**，配额独立 | `flashWakeEnabled` / `flashWakeGapSec` / `flashWakeMaxPer10Min` | 开 / 60 秒 / 4 次 |
| 5 | 尖叫/鬼叫的产物是 3 条写死的罐头台词，不经过模型 | 确认惊吓改为**带触发原因的模型唤醒**，固定台词降级为兜底 | `scareWakeEnabled` / `scareWakeFallbackSec` | 开 / 4 秒 |

## 关键实现点

- **疑问识别收紧了**：`什么都没有` 不是疑问句。现在只有 `？` 或明确的疑问句式（是不是/为什么/怎么会/难道…）才算，避免把普通台词当提问。
- **分数门槛跟着权重走**：三级权重是 20–30，若仍用 45 分门槛，疑问永远过不去。所以插队事件用 `textWakeUrgentMinScore`（默认 25），普通事件仍用 `textWakeMinScore`（45）。
- **闪屏通道不静音**：`flashWake()` 里不调用 `noteScare()`，有测试守着这条（`wake-rework-wiring.test.mjs`）。
- **确认惊吓优先模型**：`scareWakeEnabled` 打开时先发唤醒；`scareWakeFallbackSec` 秒内 `watcher.petLastText` 没变化才退回固定台词，避免同一惊吓被回答两次。
- 顺带把 `toneEnabled` / `toneStrength` 加进 `game_config` 的可写列表（原来只存在于 schema 和页面，`game_config set` 会报 "nothing to set"）。

## 配置页位置

游戏陪伴设置页 → 解谜/陪看分组内，新增五行：
「疑问 / 惊讶 / 自问自答的权重」、「这类事件可插队」、「回声过滤（自己的声音）」、「未确认闪屏唤醒」、「惊吓反应改由模型说」。
每行都带推荐值与取舍说明；`game_config action=status` 也会多打三行当前值（唤醒权重 / 回声过滤 / 惊吓通道）。

## 验证口径（下一局比对）

| 指标 | 本局基线 | 目标 |
| --- | --- | --- |
| 语义唤醒占比 | 5/76 = 6.6% | ≥ 40% |
| 117 类噪声唤醒 | 47 次 | 0 |
| 画面「渐变」唤醒 | 45 条回复 | ≤ 10 |
| 可判定自回声 | 17 条 | 0 |
| 闪屏 → 回复 | 0 次响应 | 每次闪屏 ≤5 秒有回一句或回「无」 |
| 惊吓反应送达 | 3/6 | ≥ 5/6 |
| 关键节点（结局/制作名单/死亡/日记）漏报 | 0 | 仍为 0 |
| `delayMs>15000` 的条数 | 7 | ≤ 2 |

## 测试

新增 `tests/text-wake-tiered.test.mjs`（8）、`tests/echo-clause.test.mjs`（6）、`tests/wake-rework-wiring.test.mjs`（6）；`tests/scare-reaction.test.mjs` 两条静态断言随代码结构调整。

全套 `tests/*.test.mjs` 结果：除 `wgc-agent.test.mjs` 的 `spawn EPERM`（沙箱不允许带管道 stdio 的 spawn，与本次改动无关）外全绿。
