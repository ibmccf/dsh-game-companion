# 文本/台词唤醒（text wake）与慢变化（long baseline）

> 起因：2026-12-07《星期一》实况里，16:44:57–16:46:29 的 89 秒中角色在自白并告别，
> 画面一张帧都没落、模型一次都没被叫醒；而同一时段的字幕 OCR / 线索巡检 / 语音转写
> 全都正常。复盘见仓库外的 `复盘-星期一-剧情唤醒缺失/`，这里只记实现。

## 1. 它解决什么

旧的唤醒只由**画面变化**触发：

- `overlay`（字幕重写）在 `shouldWake()` 里恒为 false，只做 `kickOcr()` 不落帧；
- 字幕带 OCR、线索巡检 OCR、ASR 文本虽然都进了事件队列，但没有任何代码读它们来决定
  "要不要唤醒"；
- 慢渐变（黑场渐亮）每一步都低于网格容差，逐帧 diff 一直是 0，连 `changeThreshold`
  都过不去。

新增两条**只做加法**的通道，都不改 `maybeNotify()` 的历史分支：

| 通道 | 触发 | 是否额外采集 |
|---|---|---|
| `text-wake` | 已产生的 OCR / 线索 / ASR 文本按信息量打分 ≥ 阈值 | **不截图、不调 OCR**，直接读已有文本 |
| `drift` | 与 3–5 秒前的网格基线比较，补发「渐变」事件 | 复用采样网格，不额外抓屏 |

## 2. 文本唤醒怎么算分

`lib/text-wake.js` 是纯函数（`scoreTextWake`），打分 0–100：

| 维度 | 规则 | 分 |
|---|---|---|
| 结构化线索 | `extractClues()` 的类别数 1 / 2 / ≥3 | 12 / 22 / 30 |
| 序列行 | ≥5 个 1–2 字 token 混排（`一 二 三 四 五 爱 七 八 九`） | 40（≥7 个 45） |
| 叙事线索 | `extractNarrativeClues()` 命中（死亡/身份/规则…） | 25 |
| 剧情词 | 死亡、告别、抛弃、孤单、孩子、遗书、镜子、钥匙… 去重计 1/2/≥3 个 | 18 / 30 / 38 |
| 疑问句 | `？ / 是不是 / 为什么 / 谁…` | 10 |
| 情绪 | ASR 的 fear/sad/cry/anger/surprise | 10 |
| 长句 | 有效字符 ≥12 | 8 |

硬过滤（命中即 0 分）：空/太短、纯数字与时间码、`isNoiseLine`/`isHostUi`/`isFormatNoise`、
浏览器 chrome（bilibili / 上传者 / 验证身份 / URL / 番剧首页…）、`isMenuText`；
ASR 低置信或 `lowConfidence`、线索区读到播放器框外（`insideVideo=false`）直接丢弃。
结局/失败/制作名单用 `boundary` 分支直接 100 分，走既有 ending priority。

节拍与去重（`index.js` 的 `evaluateTextWakes`）：

- 同一 beat（700ms）内的候选合并成一条，只带分数 ≥18 的行；
- 近 20 秒内累计 ≥3 条有效台词 → +20「说话簇」分（纯情绪自白没有关键词也能过线）；
- 同句（归一化后相似）在 `textWakeDedupeSec`（180s）内只发一次；
- `textWakeGapSec`（30s）最小间隔、`textWakeMaxPer10Min`（6）独立配额，
  不与画面唤醒的 10 分钟上限共用（复盘发现共用配额会把线索通知饿死）；
- 画面唤醒后 `textWakeStaticSec`（20s）内让位；惊吓静音、`credits/menu` 场景门沿用；
- `puzzleWakePolicy`：`coexist` 正常发、`quiet` 要求分数 +15 且间隔翻倍、`passive` 不发并记
  `puzzle-suppress('text-wake', …)`；`puzzleShareQuota` 开启时仍共用 `notifyMinGapMs`。

## 3. 忙时合并

`sendNotice()` 遇到目标会话积压（inbox ≥4）不再丢弃：

- 把文本合进 `watcher.busyWake`，每 4 秒尝试补发；
- 队列里被新唤醒挤掉的旧提醒，其首行并入新消息（`（刚才还提到：…）`）；
- 超过 3 分钟仍发不出去才记为 `wake-drop`；成功补发记 `wake-merge-sent`。
- `wakeMergeWhileBusy=false` 可回到旧行为。

## 4. 配置字段

| 字段 | 默认 | 说明 |
|---|---|---|
| `textWakeEnabled` | true | 开关；`autoNotify=false` 时不生效 |
| `textWakeMinScore` | 45 | 分数线 |
| `textWakeGapSec` | 30 | 文本唤醒最小间隔 |
| `textWakeMaxPer10Min` | 6 | 独立配额，0 = 不限 |
| `textWakeKinds` | `ocr,clue,asr` | 允许来源 |
| `textWakeStaticSec` | 20 | 画面唤醒后的静默 |
| `textWakeDedupeSec` | 180 | 同句去重窗口 |
| `textWakeShadow` | false | 只记录不发送（调参） |
| `changeDrift` / `changeDriftSec` | true / 4 | 长基线渐变事件（窗口采集后端） |
| `wakeMergeWhileBusy` | true | 忙时合并补发 |

配置页在「唤醒与提醒 → 变化时主动提醒」下面直接有开关与四个节奏数字。

## 5. 验证

### 单元测试

```bash
node --test tests/text-wake.test.mjs tests/text-wake-wiring.test.mjs tests/wgc-agent.test.mjs
```

- `tests/text-wake.test.mjs`：用本局真实台词标定——`把遗书印在镜子里看着下面的钥匙`=68、
  `一 二 三 四 五 爱 七 八 九`=57、四句自白都在 45 分线上；chrome、`我爱你`、`日记11`、
  `结束`、`对不起` 全部不过线。
- `tests/text-wake-wiring.test.mjs`：三个挂点、配置字段、overlay 别名、忙时合并、长基线、
  配置页开关都存在。
- `tests/wgc-agent.test.mjs`：125ms 一档、每档 +2 亮度的渐亮，逐帧 diff 全为 0，
  长基线在 3 秒后给出 `longDiff > 0.9`。

### 离线回放（最有说服力）

```bash
node tools/replay-text-wake.mjs \
  --evidence <logs>/evidence-2026-12-07.jsonl \
  --speech   <logs>/speech-2026-12-07.jsonl \
  --from 1796632120000 --to 1796633290000
```

本局（16:28:40–16:48:10）结果：

- 全文共 **8 次**文本唤醒，chrome 触发 **0 次**；
- **16:45:00–16:47:00** 内 **3 次**（16:45:21 独白、16:46:09 遗弃/上吊/告别、16:46:55 尾声）；
- 16:30:00–16:45:00 之间 **5 次**（≤8，限速有效）；
- 第一次 `GAME OVER`（16:37:03）与 `制作者`（16:47:53）走 boundary 分支，各有一次收尾唤醒。

## 6. 已知边界

- 长基线只覆盖窗口采集后端（WGC；BitBlt 的帧不向 JS 暴露网格）。全屏 tick 走旧的逐帧逻辑。
- 文本唤醒依赖 OCR/ASR 已有输出；OCR 引擎关闭且没开 ASR 时，这条通道自然为空。
- `evaluateTextWakes` 的「说话簇」是 20 秒滑动计数，短促打断的对白可能各成一批；
  这是有意的（宁可多看一眼，也不要在自白里彻底沉默）。
