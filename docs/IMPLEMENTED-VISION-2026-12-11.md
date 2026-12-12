# 视觉动作支路实施记录（2026-12-11，分支 feat/audio-vision-prep）

本文只记录视觉支路（低清原始帧 → 动作候选）**已经实现和已经实测**的部分。接口契约见
`docs/BRANCH-CONTRACT-2026-12-11.md`，设计动机见
`复盘与计划/开发计划2026-12-11/肥鱼实况-轻量视频事件识别开发方案.md`。

三条硬结论先写在最前面：

1. 支路默认 `off`：不 spawn 工作进程、不申请帧、不加载权重、不产生任何额外输出；
   原采样循环只在每个 tick 多一次布尔判断。已用 A/B 实测（见 §2.4）。
2. `baseline`（numpy 局部差分＋前后帧对照）只命名 `local_change` / `motion_peak`，
   `movinet_a0`/`movinet_a2` 走 TF-Hub 因果流式模型；两者都只产出"候选"，
   是否提醒由 Host 的 `decide` 提议、由 lead 接线后的原仲裁决定。
3. **没有人标注这段录像，所以本文不报召回率／精确率／每小时误报。** 只报候选数、
   变化点计数、单帧耗时、CPU 与内存。M0 在未校准阈值下 15 分钟内只提名 2 次，
   因此"模型比 B1 好多少"这个问题**本轮无法回答**，这是结果而不是缺陷。

## 1. 交付文件

| 文件 | 说明 |
|---|---|
| `lib/capture-agent.ps1`（加性改动） | 新增 `-RawFrameDir/-RawFrameFps/-RawFrameMaxW/-RawFrameKeepSec`；在变化统计之前把同一裁剪的低清 JPEG 写入环形目录；NDJSON `rawframe`/`rawframe-error`。 |
| `lib/action-branch.js`（新增） | Host 侧影子分支：有界队列与背压、epoch/source/crop 隔离、候选轮询、`would-wake/would-merge/would-suppress` 提议；可注入 `spawnWorker` 与时钟。 |
| `tests/action-branch.test.mjs`（新增） | 10 条单测，覆盖 off 不 spawn、背压丢最旧、reset 清空、迟到结果丢弃、init 失败降级、崩溃不致命、decide 规则、配置钳制、stop 释放。 |
| `ml/video/action_worker.py`（新增） | stdin/stdout JSON lines 工作进程；`baseline`（numpy）、`movinet_a0`/`movinet_a2`（TF-Hub 流式，torch 权重作 a0 备用）；init 失败返回 `{ok:false,error}` 不崩。 |
| `tools/replay-action.py`（新增） | 离线回放 B0/B1/M0：PyAV 单次解码、5 fps 低清帧、750 ms 现状模拟、无标注的计数与耗时报告。 |
| `ml/video/weights/`（新增，15.3 MB） | HF 镜像的 MoViNet-A0 PyTorch 权重（作为 TF-Hub 不可用时的备胎，并复用其 Kinetics-600 标签顺序）；`README.md` 记录来源/大小/sha256。 |
| `out/vision-replay/replay-300s.json` | 本轮回放原始数据（三段视频各前 300 秒）。 |

未改动：`index.js`、`client/client.js`、`package.json`、`docs/BRANCH-CONTRACT-2026-12-11.md`、
既有测试。没有执行任何 git 命令。

## 2. 采集侧：lib/capture-agent.ps1

### 2.1 新增参数（进程参数，默认关）

```
-RawFrameDir <dir>      空字符串 = 关；非空则启用环形目录
-RawFrameFps <1..10>    默认 5；越界静默钳制（不因为一个坏值让 agent 起不来）
-RawFrameMaxW <128..480> 默认 320；JPEG 长边，等比缩放
-RawFrameKeepSec <2..60> 默认 6；环形保留秒数
```

启动时若启用：创建目录、清掉上一会话遗留的 `raw-*.jpg`（新会话=新 epoch）、
准备 JPEG 编码器参数（质量 60）。环形长度 = `ceil(fps*keepSec)+2` 个文件，
每写一帧删掉序号最旧的一个。

`start` 命令额外接受两个可选字段（Host 透传，agent 不改写语义）：

* `cropRev`（整数，默认 0）——裁剪版本号，原样写进每行；裁剪变化应由 Host 决定何时递增。
* `streamId`（字符串）——缺省用 `0x<HWND 十六进制>`，屏幕/区域模式为 `0x0`。

### 2.2 抓帧位置与顺序

在**主采样循环**里、`Take-Sample` 成功之后立刻抓帧，然后才计算 64x36 网格差分并发出
原有的 `frame` 事件。也就是说原始帧来自**同一份已抓到surface、同一 captureRect**，
不另起捕获器、不做桌面二次抓取，也不受 Host 变化阈值影响。

时间戳来自进程内 `Stopwatch`（与原有采样同一时钟，单调）。输出行同时带 `ev` 与
`type`，前者给已接好的 `agent-client.js`，后者满足契约字段：

```json
{"ev":"rawframe","type":"rawframe","seq":17,"ms":184000,"w":320,"h":200,
 "path":"...\\raw-000017.jpg","cropRev":2,"streamId":"0x1A2B"}
{"ev":"rawframe-error","type":"rawframe-error","seq":17,"error":"..."}
```

* `gapMs`：按"槽位"排程（`nextDueMs += 1000/fps`，落后太多则重置槽位，不补拍连发）。
  当实际间隔超过一个槽位的一半时，下一行带 `gapMs = 实际间隔 - 一个槽位`。
* 抓帧失败（编码器缺失、临时文件、surface 失效）只写一行 `rawframe-error`，
  不更新"上一帧时间"，下个 tick 重试；异常在函数内部吞掉，**不中断主采样循环**。
* 默认关：`Write-RawFrame` 首行就返回，环形目录、临时目录、编码器都不创建。

### 2.3 实测（本机，屏幕 2560x1600，主采样 fps=8，raw 5 fps，各跑 5 秒）

| 轮次 | 配置 | 采样帧数 | rawframe 行 | 实测 raw 速率 | 单次采样 ms 均值 / P95 | 环形大小 |
|---|---|---|---|---|---|---|
| 1 | 关 | 34 | 0 | — | 45.4 / 57 | 0 |
| 1 | 开 | 33 | 17 | 3.4 fps（当时排程 bug，已修） | 62.9 / 87 | 146 KB |
| 2 | 关 | 35 | 0 | — | 56.5 / 96 | 0 |
| 2 | 开 | 33 | 23 | 4.94 fps | 96 / 166 | 203 KB |

第二轮两次运行之间机器上还有另一个会话的模型评测在跑，绝对值偏大；两轮都说明：
**开 raw 后每个采样多约 20–40 ms、约 0.1–0.25 个 CPU 核，320 宽 JPEG 每帧约 8.8 KB。**
第一轮 3.4 fps 的原因是"上次尝试 + 间隔"的朴素排程与 8 fps 采样节拍不整除，已改成
槽位排程，第二轮实测 4.94 fps 对齐 5 fps。

另一项 3 秒冒烟（屏幕模式，raw 5 fps，keep 2 s）：13 行 `rawframe`，320x200 JPEG
8,950 字节/帧，环形目录稳定只剩 12 个文件（`ceil(5*2)+2`），`ms` 从 2369 单调递增到 5617。

**代价说明（已知、刻意保留）**：共享原生捕获块（`# BEGIN SHARED CAPTURE NATIVE`）被
`tests/capture-provenance.test.mjs` 与 `lib/capture.js` 逐字比对，不在本支路写范围内，
因此低清帧的写盘路径是"原 surface → 临时 PNG（已缩放到 MaxW）→ 重新编码 JPEG"，
比直接 `GetHbitmap` 编码多一次 PNG 编解码。实测这就是上面 20–40 ms 的主要来源。
以后若要压成本，正确做法是在原生块里加一个 `SaveJpegRect`，并同步更新共享块与其测试
（需要契约/owner 同意，本轮没有动）。

默认关的验证：不传 `-RawFrameDir` 时 0 行 rawframe、环形目录不存在、临时目录不创建，
同时 `tests/capture-provenance-static.ps1` 与 `tests/capture-provenance.test.mjs` 通过。

## 3. Host 影子分支：lib/action-branch.js

### 3.1 签名

```js
import { createActionBranch } from './lib/action-branch.js'

const branch = createActionBranch({ spawnWorker, log, settings, now })
// spawnWorker({ model, fps, windowMs, strideMs }) -> child
//   child 需要 stdin.write / stdout.on('data') / stderr.on('data') / on('exit') / kill()
//   init/frame/reset/quit 四种 JSON 行由本模块自己写入

branch.applyConfig(settings)   // -> { state, epoch, model }；off 时不 spawn
branch.onRawFrame(line)        // -> { accepted, epoch, queueDepth, inflight, droppedFrames, droppedGapMs }
branch.onReset(reason)         // -> { epoch, reason }
branch.pollCandidates()        // -> [{ candidateId,startMs,endMs,topK,latencyMs,model,validFrameCount,epoch }]
branch.decide(candidate, { baselineMatched, quota, minGapMs })
                               // -> { decision:'would-wake'|'would-merge'|'would-suppress', reason, logDecision }
branch.snapshot()              // 诊断：state/model/epoch/queueDepth/inflight/received/sent/dropped*/lastError...
branch.stop()                  // -> { state:'off', epoch }
```

配置键（Host 传入，全部钳制）：`actionMode(off|shadow|assist，默认 off)`、
`actionModel(baseline|movinet_a0|movinet_a2)`、`actionFps(1..10)`、
`actionWindowMs(2000..6000)`、`actionStrideMs(500..2000)`、`maxQueueBlocks(1..8，默认2)`、
`maxGapMs(500..60000，默认6000)`、`initTimeoutMs(1000..180000，默认90000)`。
`initTimeoutMs` 取 90 s 是因为 movinet 首次 init 要 29–42 s（含 TF 图追踪与一次热身）。

### 3.2 背压（"队列满丢最旧"到底丢谁）

同一个 worker 最多允许 `maxQueueBlocks` 帧"已发出但没答"。第 N+1 帧到达时：

1. 把最旧的在途帧从账本里摘掉，计入 `droppedFrames`，`droppedGapMs += 新帧 ms - 旧帧 ms`；
2. 用 `voidSeqs` 记住它的 seq，worker 之后返回的这一块结果**整块丢弃**（它的窗口已不是证据）；
3. 新帧写入 worker，在途数保持不变。

不能真的"撤回"已经写进管道的帧，所以语义是**不再认账**，而不是假装没发过。
init 未完成时到达的帧进入同一个有界队列（同样丢最旧），坏 worker 不可能撑大内存。
单帧写失败也计入丢弃，不重试。

### 3.3 epoch / 迟到结果

`epoch` 在 `applyConfig` 真正启停、`onReset`、以及 `onRawFrame` 发现 `streamId` 或
`cropRev` 变化时自增。自增即清空队列、在途账本、待取候选，并向 worker 发 `reset`。
`frame` 请求里带上 `epoch`，worker 原样回显；分支只接受 `message.epoch === 当前 epoch`
的结果。所以停止/换源/裁剪变化之后迟到的候选**进不了 pollCandidates**。

`gapMs` 累计超过 `maxGapMs` 也会触发一次自动 reset（不复制帧伪造运动）。

### 3.4 decide 只提议

`decide` 不改状态（除了记录上次成功提议的时间）、不投递、不扣配额、不触碰玩家：

* `baselineMatched:true` → `would-merge`（既有变化已触发，候选只作上下文）；
* `quota`（数字或 `{remaining}`）≤ 0 → `would-suppress` / `quota`；
* 距上次成功提议不足 `minGapMs` → `would-suppress` / `min-gap`；
* 否则 `would-wake`。

每次调用写一条 `{kind:'action-shadow', at, epoch, streamId, cropRev, candidateId, model,
modelHash, labelMapRev, startMs, endMs, topK, validFrameCount, latencyMs, wouldDecide}`
到注入的 `log`；单测断言它不消耗传入的配额对象（`quota.remaining` 不变），也不产生
任何玩家可见输出。

## 4. 本地工作进程：ml/video/action_worker.py

### 4.1 协议

```
in : {"cmd":"init","model":"baseline|movinet_a0|movinet_a2","windowMs":3000,"strideMs":1000,"fps":5}
     {"cmd":"frame","seq":17,"ms":184000,"path":"...","cropRev":2,"epoch":3}
     {"cmd":"reset","reason":"crop-changed"} / {"cmd":"status"} / {"cmd":"quit"}
out: {"ok":true,"model":"baseline","modelRuntime":"numpy","modelHash":"sha256:...","labelMapRev":1,"initMs":0.1,...}
     {"ok":true,"seq":17,"epoch":3,"dropped":0,"validFrameCount":15,"windowFilled":true,
      "signals":[...],"latencyMs":4.2,"candidates":[{...}]}
     {"ok":true,"reset":true}
     {"ok":false,"error":"..."}
```

candidate 形状与契约一致：`{candidateId,startMs,endMs,topK[{label,score}],validFrameCount,
latencyMs,model,modelRuntime}`。`seq`/`epoch` 是契约之外的**回显**字段，给 Host 丢弃
迟到与已弃帧的结果；`signals` 是当前窗口的原始分数（诊断，不参与提醒）。

### 4.2 提名规则（两个模型共用）

* 窗口 3 s、步长 1 s、输入 5 fps（由 init 决定）。
* 窗口未填满不提名：有效帧数 ≥ `ceil(windowMs*fps*0.8)`，且时间跨度 ≥ `windowMs*0.8`。
* 缺帧过多不提名：窗口内相邻帧间隔 > 1000 ms 直接放弃本次评估。
* 迟到的帧（ms 不递增）计入 `dropped`，不重排。
* 进入/退出双阈值（每次提名后必须跌破退出阈值才可能再次提名）。
* 模型抛异常的帧计入 `dropped` 并重置模型状态；进程不退出。

### 4.3 baseline（numpy，无权重）

* 输入缩放成 64x36 灰度（与插件原生变化网格一致），8x6 个块。
* `local_change`：最后两帧同位置块平均绝对差 > 0.030 的比例。
* `motion_peak`：窗口首帧 vs 末帧、同位置块**外扩一个块作为边缘上下文**后平均绝对差 > 0.030 的比例。
* 进入阈值 0.15、退出 0.07；`topK` 同时给出两个标签的分数（高者在前）。
* 命名只有 `local_change` / `motion_peak`，任何情况下不出现游戏事件名。

### 4.4 movinet_a0 / movinet_a2（TF-Hub 因果流式）

* `hub.load(url)` → `signatures['init_states'](input_shape=[1,1,224,224,3])` 得 43 个状态张量；
  `signatures['call'](image=<1x1x224x224x3>, **state)` 返回新状态 + logits（600 类）。
  init 时用一帧全零图**预热**（第一次调用要追踪图，约 4 s），然后清空状态；
  `init_states` 在 `reset` 时重新调用，实现"切窗/裁剪变化从空状态开始"。
* 每帧一次 `call`（因果状态自然携带），软糖 top-5；进入阈值 0.12、退出 0.05。
* `modelHash` = 实际加载的模块目录的 sha256 树哈希；`modelRuntime` = `tfhub`。
* **init 失败返回 `{ok:false,error}`**，进程继续读下一行；Host 侧 `action-branch` 收到后
  先降级到 `baseline`（`degraded:true`），再失败就只把支路标成 `failed`，绝不抛出。

### 4.5 实测

| 项目 | 结果 |
|---|---|
| baseline 协议冒烟（40 帧 320x200 JPEG，200 ms 间隔） | 1 个候选（`motion_peak 0.646`，窗口 0–3000 ms），逐帧总耗时 P50 0.18 ms / max 0.97 ms，reset/quit 正常 |
| movinet_a0 TF-Hub init（含预热） | 32.5 s（三次回放分别 32.5 / 29.1 / 35.3 s）；`modelHash = sha256:fda178a1e57386ed074718f11eee3f7c8c5aa65ae089d22e90bfcf4f039a40e0`（worker 报的实际加载模块树哈希，三段回放一致） |
| movinet_a0 TF-Hub 单帧 | P50 23.6 ms / P95 27.2 ms（另两段 27.5/48.1、25.6/45.2，含同机其它任务干扰） |
| movinet_a2 TF-Hub init / 单帧 | 41.8 s / 42–47 ms（只做了 init+8 帧验证，未回放） |
| torch 备用路径 movinet_a0 | init 4.7 s，单帧 55–145 ms（未进回放，TF 优先） |
| 标签 | TF 模块的 `init_states`/`call` 不含标签表；config.json 只有 `LABEL_0..599`，所以 topK 是类别 ID，不是英文动作名 |

## 5. 权重、网络与降级记录

* `https://tfhub.dev/tensorflow/movinet/...` 的普通 HTTP 访问返回 **404**（Google 已下线
  tfhub.dev，浏览器访问会跳 Kaggle）；Kaggle 的匿名下载接口在本机不可达（404/空响应）。
* 但 **tensorflow-hub 0.16.1 的 resolver 仍然能解析并缓存该 URL**（2026-12-11 实测）：
  a0 模块 4 个文件 / 44,168,390 字节，缓存 sha256 `dda9e265…`；a2 4 个文件 /
  80,897,616 字节，`5ce3d0d1…`；缓存位于 `%TEMP%\tfhub_modules\`（会被系统清理，
  清理后首次加载约 20 s 下载）。这条路径就是本轮 M0 实际用的运行时。
* 备用权重来自 hf-mirror：`kfkas/movinet-a0-stream-pytorch`（MIT，
  `model.safetensors` 15,114,964 字节，sha256 `f343649b…`；整目录 15,273,614 字节），
  已下载到 `ml/video/weights/movinet_a0_hf/`，README 记录来源与哈希。
  只有 `ACTION_MOVINET_BACKEND=torch` 或 TF-Hub 失败时才会加载。
* 环境：`ml/venv` 的 Python 3.12.10、torch 2.15.0+cpu、torchvision 0.29.2+cpu、
  transformers 5.27.0、tensorflow 2.22.0、tensorflow-hub 0.16.1、av 19.0.2、numpy 2.5.4、
  Pillow 13.0.0（einops/fvcore 由 lead 安装，torch 备用路径需要）。没有自建 venv。

## 6. 离线回放：tools/replay-action.py

一次解码，三组同时吃同一批帧（保证"同录像"）：

| 组 | 输入 | 候选含义 |
|---|---|---|
| B0 | 750 ms 采样、64x36 网格、变化率 > 0.03 | 现状会"交付"的变化点（未套用原 45 s 最小间隔） |
| B1 | 5 fps 320 宽低清帧 + baseline 工作进程 | 无模型增强的候选 |
| M0 | B1 的全部输入 + movinet_a0（TF-Hub） | 模型候选 |

命令：

```powershell
ml\venv\Scripts\python.exe tools\replay-action.py `
  --videos "E:/Videos/Ib_2_1.mp4;E:/Videos/2026-02-13 16-58-02.mov;E:/Videos/2026-02-13 12-25-11.mov" `
  --groups b0,b1,m0 --max-seconds 300 `
  --out out\vision-replay\replay-300s.json --jpeg-probe-video "E:/Videos/Ib_2_1.mp4"
```

**覆盖范围：三段录像各只回放了前 300 秒，共 15 分钟（全片 53:32 / 12:37 / 52:20 未跑完）。**
每段按 5 fps 取 1,499 帧（解码 17,984 帧），B0 采样 375 次。

### 6.1 结果表（各前 300 秒）

| 录像（前5分钟） | B0 采样 | B0 变化点 | 5fps 变化段 | B0 完全漏掉的段 | B1 候选 | B1 候选覆盖的漏检段 | B1 单帧 P50/P95 | M0 候选 | M0 单帧 P50/P95 | M0 init |
|---|---|---|---|---|---|---|---|---|---|---|
| Ib_2_1.mp4 | 375 | 121 | 73 | **11** | 32 | 5 / 11 | 0.21 / 0.45 ms | 1 | 23.6 / 27.2 ms | 32.5 s |
| 2026-02-13 16-58-02.mov | 375 | 234 | 30 | **0** | 21 | 0 / 0 | 0.28 / 0.74 ms | 1 | 27.5 / 48.1 ms | 29.1 s |
| 2026-02-13 12-25-11.mov | 375 | 99 | 38 | **8** | 21 | 3 / 8 | 0.25 / 0.75 ms | 0 | 25.6 / 45.2 ms | 35.3 s |
| 合计（15 min） | 1125 | 454 | 141 | **19** | 74 | 8 / 19 | — | 2 | — | — |

* "5fps 变化段"= 5 fps 网格差分 > 0.03 的连续区间（间隔 ≤1 s 合并）；"B0 完全漏掉" =
  该区间前后 400 ms 内没有任何一次 750 ms 采样越阈。
* B1 候选全部落在某个 B0 变化点 ±1 s 内（`novelVsB0=0`），所以按"是否新增交付机会"看，
  **B1 在这些片段没有带来 B0 之外的新候选**；但 B1 的候选区间覆盖了 19 个"采样漏检段"
  中的 8 个——两者口径不同，不要混读。
* B0 变化点很多（454/15 min），因为回放里的 B0 没有套用插件现有的 45 s 最小间隔与其它
  仲裁；真实交付次数会少得多。
* M0 的运行时三次都是 `tfhub`（MoViNet-A0 流式 SavedModel 真的加载成功），
  `modelHash=sha256:fda178a1…a40e0`，`dropped=0`。
* M0 在未校准阈值（top-1 ≥ 0.12）下 15 分钟只提名 2 次：`LABEL_111 (0.493)` 于
  Ib 第 0.2–3.0 s、`LABEL_141 (0.189)` 于第二段第 3.2–6.0 s。**这不足以判断模型是否
  有增益；阈值没有标注可校准，也没有可读标签表（只有 `LABEL_N`），所以无法把这两次
  提名映射成"值得提醒的事件"。**

### 6.2 资源与耗时

| 录像（前5分钟） | 解码帧数 / 解码耗时 | 进程峰值 RSS | B1 CPU 秒 | M0 CPU 秒 | JPEG 探针（320 宽，q60） |
|---|---|---|---|---|---|
| Ib_2_1 | 17,984 / 80.4 s | 2,035 MB | 0.41 | 148.8 | 编码 0.67 ms、解码 0.46 ms、7,396 字节/帧 |
| 16-58-02 | 17,984 / 131.4 s | 2,120 MB | 0.47 | 163.5 | 同上 |
| 12-25-11 | 17,984 / 102.4 s | 2,373 MB | 0.56 | 163.2 | 同上 |

* B1 的 numpy 路径单帧约 0.2–0.4 ms；M0 单帧约 24–28 ms（CPU，TF oneDNN）。
* 峰值 RSS 是整个回放进程（1080p 解码 + TF + 权重），不是在线工作进程的常驻内存；
  在线 worker 只加载模型和窗口（baseline 窗口 15 帧 × 2.3 KB）。
* **这些耗时是在同一台机器上、与另一个会话的音乐评测并发时测得的**，绝对值偏大；
  B0/B1/M0 之间的相对比较仍同机同负载，但不要把 P95 当作空闲机器的指标。

### 6.3 为什么没有召回率

没有人工标注（起止时间、事件类别、是否值得提醒）。因此本轮只能回答"候选数、覆盖段数、
耗时、资源"，不能回答"找回多少、误报多少"。任何把上表读成召回率的说法都是错的。
下一步需要标注（至少同一游戏的多段实况、两人独立判断）才能算 IoU≥0.3 的匹配与
每小时误报；在那之前不应据此选 A0/A2 或上线。

## 7. 测试与验证

* `tests/action-branch.test.mjs`：**10/10 通过**。
* 仓库根 `node --test --test-force-exit --test-timeout=180000`：见 §7.1。
* `tests/capture-provenance-static.ps1`：通过（agent 可解析、原生块可编译、无暂停策略）。
* `tests/capture-provenance.test.mjs`：3/3 通过（共享原生块仍与 `lib/capture.js` 逐字一致）。
* 采集 agent 真实冒烟：默认关 → 0 行 rawframe、无环形目录；开启 → 5 fps 实际 4.94 fps、
  320x200 JPEG、环形按 keepSec 裁剪、出错不中断（本轮未人为制造失败，见 §8）。
* 工作进程协议冒烟：init/frame/reset/quit 四类消息、`ok:false` 降级、movinet_a0/a2
  两条 TF-Hub 路径、torch 备用路径的 init 与单帧（数字见 §4.5）。
* 离线回放：上表（15 分钟覆盖）。

### 7.1 node --test 与一个环境既有失败

```
tests 1334 / pass 1332 / fail 1 / skipped 1
✖ client/client.test.mjs  (AssertionError at client/client.test.mjs:1279)
  actual 多了 { story: true }，expected 没有这个字段
```

（1334 这个总数包含并行另一会话本轮新增的测试；本支路自身新增 10 条。）

这个失败与视觉支路无关：`client/client.js` 当前工作树里有另一会话未提交的改动（音频设备
草稿里多了 `story:true`），而既有测试仍按旧字段断言。`client/client.js` 与旧测试都不在
本支路写范围内，按要求**没有改**。本支路新增的文件不参与该断言；除此之外 1332 条通过。

## 8. 未验证项与原因

| 未验证项 | 原因 |
|---|---|
| 真实游戏窗口的在线端到端（agent → agent-client → branch → worker → 日志） | 接线点在 `index.js`（lead 负责），本轮只做了组件级与桌面实拍验证 |
| 停止/切窗/裁剪变化在真实 Host 里的 epoch 递增 | 同上；分支与 worker 的 reset 语义已有单测，但没人从 Host 触发 |
| 长时运行的内存/状态增长 | 回放最长只有连续 5 分钟/段；计划要求的"长时回放检查内存不持续增长"未做 |
| A2 的回放对照（M2） | A2 能 init（41.8 s）且单帧 42–47 ms，但本轮只验证到 init+8 帧；按计划 A2 只在 A0 有增益后才值得跑 |
| MoViNet 标签语义 | TF 模块不带标签表，HF 镜像 config 只有 `LABEL_N`；没有把类别 ID 映射成动作名，也没有标注可校准阈值 |
| 动作召回/误报率 | 无人工标注，见 §6.3 |
| `rawframe-error` 的真实触发 | 只验证了代码路径与"异常不抛出"的结构；没有刻意制造编码器缺失/磁盘满 |
| 游戏帧时间 P95 恶化 ≤5% 的门槛 | 需要在线同机对照，本轮只有离线的采集开销 A/B |
| 惊吓/谜题优先级、45 s 最小间隔的端到端仲裁 | `decide` 只是提议，真实仲裁在 lead 接线后才有 |

## 9. lead 还需做什么（接线清单）

1. `index.js` 的 `CONFIG_PARAMETERS` 增加（默认即"关"）：`actionMode=off`、
   `actionModel=baseline`、`actionFps=5`、`actionWindowMs=3000`、`actionStrideMs=1000`、
   `actionRetainDebugFrames=false`；可选 `actionMaxQueueBlocks=2`、`actionMaxGapMs=6000`、
   `actionInitTimeoutMs=90000`。
2. 只有 `actionMode!=='off'` 时才给采集 agent 传 `-RawFrameDir <插件数据目录>/raw`
   （连同 `-RawFrameFps/-RawFrameMaxW/-RawFrameKeepSec`）；`off` 时一个参数都不传。
3. `start` 命令里补 `cropRev`（裁剪/视频框变化时 +1）与 `streamId`（窗口模式建议
   `0x<HWND>`）；换窗口/换源/裁剪变化时同时调用 `branch.onReset(reason)`，
   停止盯屏时 `branch.applyConfig({actionMode:'off'})` 并清空环形目录。
4. 把 `agentClient.onRawFrame(line)` 直接接到 `branch.onRawFrame`；在既有 tick 里
   `branch.pollCandidates()`，对每个候选调用 `decide(candidate, { baselineMatched, quota,
   minGapMs })`，把返回的 `logDecision` 以 `kind:'action-shadow'` 写进
   `logs/decisions-<date>.jsonl`。**shadow 下不得有玩家输出、不得扣唤醒配额。**
5. spawn 工作进程用 `ml/venv/Scripts/python.exe` + `ml/video/action_worker.py`
   （或设置 `ACTION_MOVINET_BACKEND`/`ACTION_MOVINET_TORCH_DIR`）；`movinet_a0` 首选
   TF-Hub，失败会自动降级 baseline，Host 只看 `init` 的 `ok`/`modelRuntime`/`degraded`。
6. `assist` 模式本轮未实现：分支只给"本来就该不该"的提议，没有追加到既有交付、
   也没有独立提醒，需要单独评审后再开。
7. 建议补一条 Host 级测试：`actionMode=off` 时断言不 spawn、不传 `-RawFrameDir`、
   没有 `rawframe` 监听、没有 `action-shadow` 日志。

## 10. 复现与清理

```powershell
# 单测
node --test tests/action-branch.test.mjs

# 采集冒烟（默认关 / 开启）见 §2.3 的脚本思路：Start-Process powershell.exe -File lib\capture-agent.ps1
#   -StateFile <tmp> -RawFrameDir <tmp>\frames -RawFrameFps 5 -RawFrameMaxW 320，然后往 StateFile 写 start/stop/exit

# 工作进程
'{"cmd":"init","model":"baseline"}' | ml\venv\Scripts\python.exe ml\video\action_worker.py
```

回放产物：`out/vision-replay/replay-300s.json`（原始 JSON，含候选列表与变化点时刻）。
`ml/video/weights/` 若不需要 torch 备用路径可整体删除（TF-Hub 路径不依赖它，
但会丢掉 `LABEL_N` 标签顺序的来源说明）。
