# 两条影子支路的接入契约（2026-12-11，分支 feat/audio-vision-prep）

来源计划：`复盘与计划/开发计划2026-12-11/肥鱼实况-轻量视频事件识别开发方案.md` 与
`⋯/肥鱼实况-音乐识别开发与恐怖音效测试方案.md`。本文只写接口与不变量，解释与验收门槛见两份计划原文。

## 0. 共同不变量

1. 两条支路默认 `off`：不启动工作进程、不申请帧、不加载权重、不读音频。
2. `shadow`：只写决策日志与证据引用，**零玩家输出、零唤醒配额消耗**；`assist`：只把结果附加给既有交付，不改变原仲裁结果。
3. 原链路（变化检测 / OCR / ASR / 提醒）**从不等待**新支路；队列满丢最旧并记时间缺口。
4. 一切状态按 `sourceEpoch`（盯屏会话）+ `streamId`（窗口/设备）+ `cropRev` 隔离；停止、切窗、换源、裁剪变化、超长断帧都自增 epoch 并清空。
5. 迟到结果（epoch 过期）不得进入候选、不得写玩家事件、不得写日志以外的任何地方。
6. 日志只写相对时间、模型哈希、标签 ID、决策原因、资源统计与证据引用；不写窗口标题、字幕全文、原始帧。

## 1. 通用日志与证据

决策日志沿用 `logs/decisions-<date>.jsonl`，新增两种 `kind`：

```json
{"kind":"action-shadow","at":<ms>,"epoch":3,"streamId":"wgc:0x1A2B","cropRev":2,
 "candidateId":"a-17","model":"baseline|movinet_a0","modelHash":"sha256:…","labelMapRev":1,
 "startMs":184000,"endMs":187000,"topK":[{"label":"fall_down","score":0.71}],
 "validFrameCount":15,"latencyMs":42,"evidenceRefs":["frame:r-1731@0x1A2B"],
 "wouldDecide":"would-wake|would-merge|would-suppress:quota|would-suppress:min-gap"}
{"kind":"music-shadow","at":<ms>,"epoch":3,"streamId":"win:0x1A2B","model":"mert_v1_95m",
 "modelHash":"sha256:…","labelMapRev":1,"windowMs":5000,"scores":{"electronic":0.62,"orchestral":0.11},
 "musicPresent":0.83,"decided":"electronic(0.62)","latencyMs":310,"queueDepth":0}
```

`evidenceRefs` 只存插件已有证据 id 形式（帧 ring 序号 + streamId），不存图片本体。

## 2. 音频支路（音乐描述）

### 2.1 原生助手：并行音乐旁路

现有 `--pcm` 模式（16 kHz 单声道 s16le 到 stdout、NDJSON 到 stderr）保持不变。新增：

```
WindowAudioProbe --music-tap --hwnd 0x1A2B [--expect-pid 1234]
  stdout: raw s16le 48 kHz stereo（逐 packet 写出，不重采样、不整流、不归一化）
  stderr: NDJSON {"type":"ready","format":{"encoding":"pcm_s16le","sampleRate":48000,"channels":2}}
          {"type":"stopped","reason":"…"} / {"type":"error","hr":"0x…","message":"…"}
```

- 与 `--pcm` 同样以 stdin EOF 作为存活租约；父进程死则退出。
- 由 Host 以**独立进程**启动（与 16 kHz 路并存，互不影响）；不得共用 stdout 复用协议。
- 采样率/声道写死在 `ready` 里，消费端不得假设；若不支持 48 kHz 立体声则报 `error` 而非静默降级。

### 2.2 侧车 `audio/music_service.py`（新进程，独立端口）

```
POST /start  {"helper":"<dll path>","dotnet":"dotnet","hwnd":"0x1A2B","pid":1234,
              "model":"mert_v1_95m","windowMs":5000,"strideMs":2500,"labels":["electronic","orchestral",…]}
             -> {"ok":true,"epoch":1,"modelHash":"…","labelMapRev":1} | {"ok":false,"error":"…"}
POST /stop   -> {"ok":true}
GET  /health -> {"running":true,"epoch":1,"queueDepth":0,"model":"…","lastError":"","frames":1234,"resets":0}
GET  /events?since=<id> -> {"events":[<music-shadow 同形但去掉 epoch/streamId 由 Host 补>],"nextId":7}
```

- 输入：5 秒环形缓冲（48 kHz 立体声），按 `strideMs` 取窗；窗未填满不提名；单窗推理超时丢窗并记 `queueDepth`。
- 特征：MERT-v1-95M 冻结编码器（24 kHz 单声道，按权重要求重采样）；输出特征不直接当标签。
- 标签：轻量多标签线性头；**没有训练标签时**必须走 `probe` 模式：只出 `musicPresent`（可听音乐存在性）与 `features` 摘要，标签集为空数组，并在 `GET /health` 里 `labelsCalibrated:false`。不得用语言模型补猜标签。
- 无音乐段必须能返回 `musicPresent<阈值` 而非硬报曲风。
- 停采/换源/停止：清环、epoch+1、迟到结果丢弃。

### 2.3 Host `lib/music-branch.js`

```js
createMusicBranch({ spawnSidecar, log, settings, now }) // 不 import torch，不碰 DOM
  .ensureStarted({ hwnd, pid, streamId }) -> { state:'off|starting|running|failed', epoch }
  .noteStop(reason)                        // 清队列、取消在途、epoch+1
  .poll() -> [{ eventId, label, score, windowMs, latencyMs, decided }]   // 从 sidecar 拉事件
  .decide(event, { baselineWake, minGapMs, quota }) -> { decision:'would-wake'|'would-merge'|'would-suppress', reason }
  .snapshot()                              // 资源与诊断
```

`assist` 下只允许 `attachToExistingDelivery(...)` 追加一句描述；没有既有交付时仅记日志。

## 3. 视觉支路（动作候选）

### 3.1 采集 agent 扩展（`lib/capture-agent.ps1`）

新增可选参数（默认关，关时不产生任何额外开销）：

```
-RawFrameDir <dir> -RawFrameFps <1..10> -RawFrameMaxW <128..480> [-RawFrameKeepSec 6]
```

- 每 `1000/RawFrameFps` 毫秒在**变化筛选之前**抓同一 captureRect/裁剪的一份低清帧，按 JPEG(质量 60) 写入环形目录，保留 `RawFrameKeepSec` 秒。
- 每帧输出一行 NDJSON：`{"type":"rawframe","seq":17,"ms":<单调毫秒>,"w":320,"h":180,"path":"…","cropRev":2,"streamId":"0x1A2B"}`。
- 时间戳必须单调、来自同一时钟；丢帧要在下一行带 `"gapMs":<n>`。
- 抓帧失败只写 `{"type":"rawframe-error","error":"…"}`，**不得中断主采样循环**。

### 3.2 工作进程 `ml/video/action_worker.py`（stdin/stdout JSON lines）

```
in : {"cmd":"init","model":"baseline|movinet_a0|movinet_a2","windowMs":3000,"strideMs":1000,"fps":5,"warmupMs":3000}
     {"cmd":"frame","seq":17,"ms":184000,"path":"…","cropRev":2}
     {"cmd":"reset","reason":"crop-changed"}
     {"cmd":"quit"}
out: {"ok":true,"model":"baseline","modelHash":"…","labelMapRev":1}            // init
     {"ok":true,"dropped":3,"validFrameCount":15,"candidates":[{…}]}          // frame
     {"ok":true,"reset":true}                                                 // reset
candidate: {"candidateId":"a-3","startMs":184000,"endMs":187000,"topK":[{"label":"motion_peak","score":0.71}],
            "validFrameCount":15,"latencyMs":42,"model":"baseline"}
```

- `baseline`：局部差分 + 前后帧对照（同位置矩形，带边缘上下文），仅命名 `local_change`/`motion_peak`，不得命名游戏事件。
- `movinet_a0`：流式状态；`init` 失败（无权重/签名不符）必须返回 `{"ok":false,"error":"…"}`，Host 降级到 `baseline` 或关支路，不得崩。
- `warmupMs`（默认 3000）：片头这段只喂帧、不提名。理由不是调参口味——流式状态在开头几秒没有上下文，2026-12-11 实测的两次伪信号（标题卡、存档菜单）都落在这段。
- 标签：权重里没有英文名（config 只有 `LABEL_n`）。`ml/video/weights/kinetics600-id2label.json` 提供 Kinetics-600 的 id→英文名，`init` 回包里的 `labelSource` 说明当前用的是哪张表；缺表时候选仍可用，只是退化成 `class_n`。
- 窗口未填满、缺帧过多时不提名。

### 3.3 Host `lib/action-branch.js`

```js
createActionBranch({ spawnWorker, log, settings, now })
  .applyConfig(settings)                    // off 时不 spawn
  .onRawFrame(line)                         // 背压：队列满丢最旧并记 gap
  .onReset(reason)
  .pollCandidates() -> [{ candidateId, startMs, endMs, topK, latencyMs }]
  .decide(candidate, { baselineMatched, quota, minGapMs }) -> { decision, reason }
  .snapshot()
```

## 4. 接线点（lead 负责，agent 不得修改）

`index.js` 的 `CONFIG_PARAMETERS` 新增（默认值即"关"）：

| 键 | 取值 | 默认 |
|---|---|---|
| `actionMode` | `off|shadow|assist` | off |
| `actionModel` | `baseline|movinet_a0|movinet_a2` | baseline |
| `actionFps` | 1–10 | 5 |
| `actionWindowMs` / `actionStrideMs` | 2000–6000 / 500–2000 | 3000 / 1000 |
| `actionRetainDebugFrames` | bool | false |
| `musicMode` | `off|shadow|assist` | off |
| `musicModel` | `mert_v1_95m` | mert_v1_95m |
| `musicWindowMs` / `musicStrideMs` | 3000–8000 / 1000–5000 | 5000 / 2500 |

## 5. 测试要求（每个 agent 自测，lead 复核）

1. `off` 时不 spawn 任何进程、不请求帧（spy 断言）。
2. 队列满丢最旧、`gapMs` 累计、`reset` 后状态等同空状态。
3. 停止/换源/裁剪变化后，迟到的候选与事件被丢弃。
4. `shadow` 对玩家零输出、零配额（断言没有 pet/唤醒调用）。
5. 工作进程崩溃、缺权重、超时都不阻塞原链路（原 tick 时长不变）。
6. 同一动作不被两路重复提醒（`assist`）。
7. 现有 `node --test` 全绿。
