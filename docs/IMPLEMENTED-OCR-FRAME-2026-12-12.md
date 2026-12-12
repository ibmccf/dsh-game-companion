# OCR 读取范围开关组（全域 / 变化区域）· 实施记录（2026-12-12）

> 来源：玩家在 2026-12-12 的提议——把「游戏画面全域 OCR + 结果去重」（方案一）与「分块帧差 + 局部 OCR + 定期补扫」（方案二）都做出来，并与现有字幕条带合成一个开关组，允许不同选择；随后玩家要求「开放云端 OCR 权限，支持整帧上云」，追加了云端整帧通道；再要求「把小米 OCR 的权限放开」，追加了本地小米模型整帧通道。
> 结论一句话：**三种读取范围已落地，`ocrFrameMode` 默认 `band`（历史行为逐字节不变）；`change` 走本地 RapidOCR 的新 `/ocr-scene` 端点；`full` 可用本地 RapidOCR、显式同意后的 DeepSeek 云端、或本地小米 Ollama 模型；字幕条带路径的「只发字幕裁图」承诺不受影响，默认全关，随时可回滚。**

## 1. 落地清单

| 文件 | 内容 |
|---|---|
| `ocr/service.py` | 新 `POST /ocr-scene`：`{image, references?≤3, enhance?}` → `{lines[{text,score,box,y}], regions, full, ms, w, h}`。无参考帧或尺寸不一致→整帧；有参考帧→`cv2.absdiff` 找变化小块、连通域合并、外扩边距后从**原图**裁完整区域逐块 OCR（帧差只选区域，不做像素剔除）；区域数 >4 或总面积 ≥50% → 整帧。`raw_lines()` 增加像素 box（其它端点输出不变）。 |
| `lib/scene-ocr.js`（新增） | 纯函数决策层：模式归一（旧配置/拼错一律 `band`）、浏览器进程识别、`sceneFrameGate`（浏览器/桌面要等裁剪）、`sceneCropKey`、`positionBucket`（文字＋位置身份）、`createSceneDedupe`（**在场**去重：持续显示只报一次，消失后重现再报）、`planScenePass`（首帧/补扫/换镜/裁剪变化/变化区域）、`parseSceneResponse`（形状与分数校验、box 归一）、`scenePassDecision`（每趟一行 `ocr-frame` 决策日志）、`sceneFrameSummary`（状态行）。 |
| `lib/deepseek-flash-ocr.js` | 抽出共用上传槽：字幕裁图（≤2 MiB、≤1280×2048、prompt 只转写字幕）保持原契约；新增 `recognizeFrame()`（整帧 prompt、≤8 MiB、≤8192 边长、`detail:high`、最多 24 行、15 秒时效）。两条通道共用同一 in-flight 槽、最小间隔、429 退避与按字节哈希的去重缓存（缓存 key 含 mode，同一张图按字幕/整帧是两个问题）。 |
| `lib/xiaomi-ocr.js` | 新增 `recognizeFrame()`：同一本地 Ollama 模型与单图 raw 模板，整帧 prompt（提示/物品说明/目标文字都读）、`num_predict=512`、60 秒超时、2 MiB/2048 边上限；仍只连 `127.0.0.1`、拒绝 remote alias/redirect；被截断的结果照旧拒绝。导出 `XIAOMI_OCR_MAX_BYTES` 供上层降宽。 |
| `index.js` | 5 个 volatile 配置键（模式/补扫/去重/整帧上云同意/上云配额；schema + 工具参数 + 保存校验 + status/快照/渲染行）；`ocrAndRecord` 按模式与引擎分流；`ocrFrameAndRecord()`：用现有 `saveFromAgent` 取裁剪后的游戏画面、按计划带/不带参考帧调 `/ocr-scene`、`sceneDedupe.filter` + `recordOcrLines({positionAware, emitGapMs:0, onReject})` 记录、把本帧复制成下一趟基线、写 `ocr-frame` 决策行；`change` 模式独立补扫时钟（起盯屏 armed、停盯屏/切换模式/换引擎 stopped）；`ocrFrameCloudAndRecord()`：显式同意后把裁剪整帧走云端，含 10 分钟配额与逐级降宽；`ocrFrameXiaomiAndRecord()`：本地小米整帧（无上云同意、2 MiB 降宽、共用单 in-flight 槽）；生成式标签（`frame-cloud`/`frame-xiaomi`）统一按上下文记录、不写证据；启动/停/切模式清理基线图与去重状态。 |
| `client/client.js` | 设置页「读取范围」三选一（字幕条带（默认）/ 游戏画面全域 / 变化区域（省算力））；`change` 显示「补扫间隔（秒）」，非 band 显示「文字去重」；选 DeepSeek Flash + 全域时显示「允许整帧上云」与「每 10 分钟整帧上云次数」；选小米 OCR + 全域时显示「本地小米 OCR 整帧」说明（不出本机、慢、仅上下文）；按引擎/模式/同意状态给出「变化区域需要本地 RapidOCR」「需要先勾选允许整帧上云」等提示；FIELDS/buildDraft/保存前归一与钳制。 |
| `tests/scene-ocr.test.mjs`（新增） | 12 项纯规则：模式/浏览器/裁剪门禁/位置桶/在场去重（含不可见→重现、同趟重复、容量上限）/补扫计划/响应校验/决策行/状态摘要。 |
| `tests/ocr-frame-wiring.test.mjs`（新增） | 15 项结构接线：配置与非法值、band 仍走原分支、本地抓帧与 `/ocr-scene` 请求、位置去重、决策行、补扫时钟起停、会话/模式切换重置、设置页条件行、服务端协议、云端整帧的同意/裁剪门禁/配额/独立通道，以及小米整帧的本地权限、生成式标记与设置页说明。 |
| `tests/deepseek-flash-ocr.test.mjs` | 新增 3 项整帧通道测试：整帧 prompt/上限/缓存分道、字节与边长上限/结果格式/时效、字幕与整帧共用同一 in-flight 槽与最小间隔。 |
| `tests/xiaomi-ocr.test.mjs` | 新增 1 项整帧通道测试：整帧 prompt/预算/本地性、截断拒绝、与字幕通道共用字节校验；字幕通道仍保持 256 token 预算。 |
| `tests/game-config.test.mjs` | 新增回环：旧配置读到 `band`、模式三字段可写、sweep 钳到 300、拼错 `ocrFrameMode` 明确报错且不改写；整帧上云同意默认关、配额 0–60 钳制、撤销同意回到字幕条带。 |
| `client/client.test.mjs` | 新增渲染断言（默认 band、change 出补扫+去重、full 只出去重、band 才出批次行；云端全域默认关、同意后才出配额行、撤销后复原）；同时修复该文件里遗留的 audio `story` 字段基线断言（7 处），使客户端渲染测试完整跑到结尾。 |
| `docs/CONFIGURATION.zh-CN.md`、`README.md` | §1.4 增补五键说明、§5.5.3 补云端整帧口径；README 隐私段落与「本地跑的组件」同步说明「字幕只发裁图，整帧上云需显式同意」。 |

## 2. 三种模式的行为

| 模式 | 读什么 | 何时读 | 开销 |
|---|---|---|---|
| `band`（默认） | 底部对话带（沿用 `ocrBandTop/Bottom/Rect`） | 原有触发：画面变化/字幕改写/存帧；多帧竖拼一次识别 | 最低，历史行为不变 |
| `full` | 裁剪后的整块游戏画面（本地 RapidOCR；本地小米 Ollama；或经显式同意的云端 deepseek-flash） | 同一套触发，每趟整帧 | 最高，适合先验证「画面中间有没有值得读的字」；云端按图片 token 计费，小米模型在 CPU 上数秒到数十秒 |
| `change` | 首帧整帧；之后只读与最后一帧成功读取的图的差异区域 | 同一套触发 + 独立补扫时钟（`ocrFrameSweepSec`，默认 20 秒）；首帧/换镜/裁剪框变化强制整帧 | 介于两者之间，日常推荐 |

三种模式共用：`captureRect`/播放器自动裁剪后的画面（浏览器里不会读到地址栏）、`recordOcrLines` 的全部既有过滤（自回声、宿主 chrome、格式噪声、重复静音、线索复制、文本唤醒打分）、证据与事件时间线。

## 3. `/ocr-scene` 协议

```
POST /ocr-scene  (JSON)
  { image: base64 PNG/JPEG,
    references?: [base64, ...]   // 0–3 张，需与 image 同尺寸；插件实际只发最近一张成功读取的图
    enhance?: { gamma, clahe } }
->
  { lines: [{ text, score, box: [x1,y1,x2,y2] 归一化, y: 归一化中心 }],
    regions: [[x,y,w,h] 归一化], full: bool, ms, w, h }
```

- 帧差只负责**选区域**；每个区域仍从原图裁出完整矩形送 OCR，因此同一行里未变化的字不会被切碎。
- 参考帧取「上一张成功读取的图」：突现提示与逐帧淡入都相对它产生差异，所以一个基线同时覆盖提议里的「相邻帧抓突变」和「上次成功 OCR 图抓渐显」两种情况。
- 区域合并后 >4 个或面积 ≥50% 时整帧读，避免镜头大动时逐块处理。
- 服务未就绪返回 503；坏图/超过 3 张参考帧等返回 400；不联网。

## 4. 云端整帧上云（追加，2026-12-12）

- **权限**：新开关 `ocrFrameCloudConsent`（默认 `false`）与 `ocrFrameCloudMaxPer10Min`（默认 6，0=不限）。只有 `ocrFrameMode=full` 且 `ocrEngine=deepseek-flash` 时生效；字幕条带路径的 `isFlashSubtitleCrop` 硬门禁保持不变。
- **上传内容**：`saveFromAgent` 保存的、经 `captureRect`/播放器裁剪后的 PNG（必要时 1280→1024→768 逐级降宽以满足 8 MiB 上限）。全屏桌面或浏览器窗口且没有裁剪时**拒绝上传**（`cloud-crop-required`），不会把桌面/地址栏送出去。
- **请求**：`lib/deepseek-flash-ocr.js` 的 `recognizeFrame()`，模型 `deepseek-flash`、`detail:high`、整帧 prompt（画面中间提示/物品说明/目标文字都读）、最多 24 行、≤8 MiB、≤8192 边长、15 秒时效；与字幕路径共用同一 in-flight 槽、2.5 秒最小间隔、429 退避与按字节哈希的缓存（缓存 key 含 mode）。
- **记录**：云端没有坐标，`frame-cloud` 行按「整句」做在场去重（持续显示只报一次，消失后重现再报），其余走同一 `recordOcrLines` 过滤/证据/事件链路；决策行 `ocr-frame` 额外带 `engine:"deepseek-flash"` 与 `bytes`。
- **配额**：每 10 分钟最多 N 次（默认 6），超限只写一次 `ocr-frame-cloud-skip`；`game_config status` 显示「云端 DeepSeek 整帧（≤N 次/10 分钟）」。
- **不变项**：`change` 仍只支持本地 RapidOCR（云端没有按区域裁图与坐标能力）；`windows` 仍不支持 frame 模式，选择时明确提示并回退字幕条带。
- **依据**：DeepSeek 官方图像理解接口允许整图（JPEG/PNG/GIF/WebP，≤32 MiB，单边 ≤8192 px，自动缩放到约 1300×1300、每图 ≤1024 token），没有「只能发字幕条」的限制；此前「只发字幕裁图」是插件自己的隐私约定，现在拆成两条独立权限。参考[官方文档](https://api-docs.deepseek.com/zh-cn/guides/vision/)。

### 4.2 本地小米 OCR 整帧（追加，2026-12-12）

- **权限**：本地 Ollama 模型，画面不出本机，所以**没有上云同意开关**；入口是「读取范围=游戏画面全域」+「识别引擎=Xiaomi OCR」。这不是放宽上传权限，而是把原来只允许字幕条带的本地模型放开到整帧读取。
- **范围**：仍用 `captureRect`/播放器裁剪后的画面；浏览器窗口没有裁剪时按本地 frame 门禁回退字幕条带（不让模型读地址栏），全屏桌面按本地规则允许。
- **请求**：`lib/xiaomi-ocr.js` 的 `recognizeFrame()`，整帧 prompt（画面中间提示/物品说明/目标文字都读）、`num_predict=512`、60 秒超时、2 MiB/≤2048 边，仍只连 `127.0.0.1` 并拒绝 remote alias/redirect；必要时 1280→1024→768 降宽到 2 MiB。与字幕路径共用单 in-flight 槽与失败后 10 秒退避，整帧不会排队堆积。
- **记录**：标签 `frame-xiaomi`，按**生成式上下文**处理（无 box、不写证据、不复制线索、不进线索本），和同引擎的字幕路径一致；按整句做在场去重。
- **代价**：官方定位是字幕 OCR，整帧在 CPU 上通常数秒到数十秒，只适合静态核对；变化区域仍只支持本地 RapidOCR。
- **测试**：`tests/xiaomi-ocr.test.mjs` 9/9（新增整帧 prompt/预算/本地性/截断与字节校验）；wiring 增加小米整帧与生成式标记断言；客户端渲染增加「本地小米 OCR 整帧」说明与变化区域回退提示。

## 5. 与提议的对应与有意偏差

1. **开关组**：实现为单键三档 `ocrFrameMode`（band/full/change），而不是两个独立布尔；带宽/补扫是 `change` 的子参数，`full` 与 `change` 共用同一套抓帧与记录链路，减少状态组合。
2. **去重按“在场”而非时间窗**：`change`/`full` 下同一句持续显示只报一次；它消失后重新出现会再记录。位置进 key，所以同一句话在屏幕两处是两条记录。band 模式仍用历史「4 秒内同句不重复」规则，行为不变。
3. **浏览器门禁**：窗口采集目标是浏览器且尚无已验证播放器裁剪/手动 `captureRect` 时，不整帧读，回退字幕条带并写一次 `ocr-frame-fallback` 决策行；裁剪可用后自动切换。原生游戏窗口本身就是游戏，不需要裁剪。全屏桌面模式不做裁剪要求——玩家已经明确选择整屏作为来源，且新模式本身就是显式开启，混进来的浏览器/任务栏文字由 `rejected` 计数如实记录；否则全屏游戏永远用不了新模式。
4. **触发沿用现有采样**：没有新增“每帧都 OCR”；`change` 的补扫时钟是因为静止画面不会产生变化事件，才单独加。
5. **引擎权限按能力拆开**：`deepseek-flash` 的字幕路径仍只发字幕裁图；整帧上云是独立的显式同意开关；`xiaomi-ocr` 作为本地模型放开整帧读取（无上云同意，但慢且只作上下文）；`change` 仍只走本地 RapidOCR（无坐标/无区域裁图）；`windows` 仍不支持 frame 模式，选择时明确提示并回退，不静默假装生效。

## 6. 验证口径（对应提议里最值得看的三项）

- **每分钟 OCR 次数**：决策日志 `kind:"ocr-frame"` 的行数即整帧/局部识别次数；`full:true/false` 区分整帧与变化区域，`ms` 为单趟耗时。
- **几秒内消失的中间提示抓到多少**：`ocr-frame` 的 `lines`（本趟识别行数）与 `kept`（新记录行数）之差、配合 `game_events` 里该时刻的 `ocr` 事件即可核对；`filtered` 为被既有过滤挡掉的行数，`rejected` 给出分原因计数（`host-chrome`/`window-title`/`player-chrome` 就是浏览器混入的那部分，`same-line` 是在场去重，`noise` 是格式噪声）。
- **浏览器文字混入多少**：优先看 `rejected.host-chrome / window-title / player-chrome` 三项；`ocr-frame-fallback` 记录是否因裁剪未就绪而回退字幕条带。
- 状态页：`game_config action=status` 的「文字读取：…」一行给出模式、补扫间隔、去重开关、最近一趟（几区/几行/多少 ms）、累计次数与新增记录数；云端全域另显示同意状态与 10 分钟配额上限，小米全域显示「本地小米 OCR 整帧（慢，仅上下文，不写证据）」。

## 7. 测试结果

- `node --test --test-isolation=none tests/scene-ocr.test.mjs`：12/12 通过。
- `node --test --test-isolation=none tests/ocr-frame-wiring.test.mjs`：15/15 通过。
- `node --test --test-isolation=none tests/deepseek-flash-ocr.test.mjs`：9/9 通过（含新增整帧通道 3 项）。
- `node --test --test-isolation=none tests/xiaomi-ocr.test.mjs`：9/9 通过（含新增整帧通道 1 项）。
- `node --test --test-isolation=none tests/game-config.test.mjs`：18/18 通过（含新增整帧上云回环）。
- `node client/client.test.mjs`：全流程通过（含读取范围、云端同意与小米整帧渲染断言、修复后的 audio story 基线）。
- `ocr\venv\Scripts\python.exe ocr\test_service_units.py`：场景几何/假引擎/HTTP 路由共 15 项通过（`SERVICE UNITS OK`）。
- 全量：`tests/` 下测试文件逐个独立进程运行，仅 `wgc-agent.test.mjs` 的「real spawn path」1 项失败，原因是本机沙箱拒绝 `child_process.spawn`（`spawn EPERM`，改动前就存在的既有环境基线，与本次功能无关），其余全部通过；`node --test` 的跨文件隔离模式在本环境同样会触发该 EPERM，因此改用逐文件运行。
- 说明：本环境写入受限，`python -m py_compile` 无法写 `__pycache__`；`service.py` 的语法与加载由上述 Python 测试实际导入验证。

## 8. 未实测 / 下一步

- 真实会话的三项指标（消失提示抓取率、浏览器文字混入率、每分钟 OCR 次数）需要玩家实际盯屏并遇到带“画面中间提示”的片段；代码侧计数与日志已就绪，未实测前不报数字。
- 全屏桌面 + 未配置 `captureRect` 时不做拦截（整屏就是玩家选的来源），因此桌面上其它窗口的文字也可能被识别；混入量看 `rejected` 与实际记录行，必要时给 `captureRect` 或播放器裁剪收紧。
- 变化区域模式在剧烈镜头运动下会频繁整帧读（区域规则已兜底）；若某类游戏 OCR 成本仍高，可把 `ocrFrameSweepSec` 调大或只用 `full` 做一次性验证。
- 云端整帧通道：真实计费与延迟未实测（官方按图片 token 计费、单图 ≤1024 token）；配额默认 6 次/10 分钟是保守起点，需要更多时调 `ocrFrameCloudMaxPer10Min`。全屏/浏览器来源没有裁剪时不会上传（`cloud-crop-required`），需要先给 `captureRect` 或等播放器裁剪。
- 小米整帧通道：真实延迟与整帧识别质量未实测；官方定位是字幕 OCR，整帧 prompt 可能输出更多无关行（由既有 chrome/噪声过滤与在场去重兜底）。在 CPU 上可能数秒到数十秒，建议只在静态画面核对时用。

## 9. 回滚

`ocrFrameMode=band`（默认值）即回到历史链路：不请求 `/ocr-scene`、不启动补扫时钟、不写新的决策行；`ocrFrameSweepSec`/`ocrFrameDedupe` 只在非 band 模式被读取。旧配置没有这些键时按 `band`/20/true/同意关/配额 6 处理。只回滚云端的做法是把 `ocrFrameCloudConsent` 设为 `false`：整帧上云立即停止，读取范围保留但实际退回字幕条带。小米整帧只随「读取范围」和「识别引擎」生效：切回字幕条带（或换引擎）即停止，无额外开关。
