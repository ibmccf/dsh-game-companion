# 下一步开发计划 · 交付说明（2026-12-07）

> 依据：`复盘与计划/今日待办2026_12_7/下一步开发计划_2026-12-07.md`
> 顺序：C 嵌入 → A 音频 → B 桌宠 V4；每批独立提交，均可单独回滚。

## 0. 版本

插件版本由 `0.15.0` 升到 **`0.16.0`**：语义记忆（默认关）、三通道音频接口、桌宠 V4 协议与素材包都属于本阶段新增面。侧车（`embed/`、`vision/`、`ocr/` 等）沿用既有约定不随 npm 包分发，用户从工作区运行。

## 1. 提交一览

| 提交 | 内容 | 回滚开关 |
|---|---|---|
| `8b2424b` | C0–C4：embed 侧车（8769）、`lib/semantic.js`、`lib/embed-client.js`、影子去重、唤醒召回、配置页「语义记忆（实验）」、阈值报告工具、`docs/SEMANTIC.md` | `semanticEnabled=false`（默认）；默认 `semanticShadow=true` 只记日志 |
| `727715a` | A0/A1/A2/A4：侧车多通道（`/channels` 等）、ASR 通道标签与优先队列、虚拟声卡探测与 `alias(desktop)` 降级、时钟偏差 150ms | `audioChannels=''` 回到旧单路 |
| `64fe7cc` | A3：玩家提问取消独立桌宠世代 | 移除调用即回旧行为 |
| `8d68f4d` | B1：协议 `expression`/`motion`，六档标签映射表情名 | 不发字段即旧客户端 |
| `a4534e3` | V4-1/V4-4/V4-5：素材包加载校验、占位包、`--validate-pack`、`docs/pet-pack.md` | `petPackPath` 留空即内置图 |
| `067b784` | V4-2/V4-3：分层合成、眨眼/口型/呼吸、expression 驱动外观、`--pack-render` | 同上 |
| `47f4d69` | 音频健壮性：缺设备返回 JSON、死线程判失败 | — |
| `e56d64a` | A2：空 `audioSource` 且 ≥2 通道时 Host 走 `/channels/start` | `audioChannels=''` |
| `b624c26` | V4-5：设置页素材包选择器与许可行 | `petPackPath` 留空 |
| `88fa31c` | A3：打断总开关 `petInterruptOnAsk` | 关掉即旧行为 |
| `ea8f00f` | **2026-12-08 补**：通道标签两跳保留、启动期路由探测与降级、watch 模式也打断、`petInterruptOnVoice` | 同左三条开关 |
| `3fb2338` | 测试：`evidence-pin` 用 `utimes` 固定顺序，去掉 mtime 竞态 | 仅测试 |
| `46a60b1` | **2026-12-08 补**：33ms 动画定时器 + 每 5 秒实测 `fps=` 日志（V4-2） | `petPackPath=''` 时无影响 |

## 2. 验证结果

| 项 | 结果 |
|---|---|
| Node 全量（2026-12-08 复跑，逐文件独立进程） | **802 项 / 801 通过 / 1 失败**；唯一失败是 `wgc-agent` 的 spawn 用例（沙箱禁止管道子进程），在能起子进程的机器上通过 |
| 音频侧车 | `audio/test_channels.py` **16/16 PASS**：无设备路径 + 合成声源下的双通道并行采集（事件带 channel、id 全局递增、单停不影响另一条）+ 旧单流 `/start`/`/stop` 真实采集与复位 |
| 嵌入侧车 | `embed/test_service.py` **4/4 PASS**（无模型降级）；另有 `tools/semantic-smoke.mjs` **8/8**：真模型下 client+去重+召回端到端 |
| 桌宠自测 | `pet-app/selftest.ps1` **99 项 / 96 通过 / 3 失败**；3 项均为本机无桌面会话时 SAPI 语音不可用（`speech available=False`），非代码失败 |
| 素材包 | 占位包 `--validate-pack` → `ok:true`；回执链路真机确认（bubbleShown/speechSkipped/bubbleHidden/completed）；缺文件/缺目录 → exit 1 且不崩；`--pack-render` 合成三帧（idle/speaking/blink），本体取色与口型、眨眼差异均正确 |
| 模块图 | `node --input-type=module -e "import('./index.js')"` → `IMPORTED`：新增的 `collectRecallCorpus`、`createEmbedClient`、`channelStartPayload`、`resolveRouting`、`farewellMarkerOf`、`holdsProactiveTurn` 等导入与导出名全部对得上，没有重复声明 |

## 3. 未实测（逐条，2026-12-08 复核）

1. **真实会话的影子日志**：权重已到手（`embed/models/bge-small-zh-v1.5-int8`，24 MB），标定也做过（见 `docs/SEMANTIC.md` §5.2），但还没有一局真实会话产生 `kind:'semantic'` 的去重候选，阈值仍未定档。
2. **真实声卡与三路隔离**：无虚拟声卡，`game` 只能走 loopback；路由探测与降级已接线并有单测，但"插上 CABLE 后真的分出游戏声"没有机器可验。
3. **打断后的即时静音**：取消世代经真实进程验证会丢弃未播消息（`droppedMessages:1`），但正在合成的 SAPI 语音是否立刻停止仍未实测。
4. **桌宠屏幕表现**：30fps 已落到代码（33 ms 定时器 + 同频渲染门限），并每 5 秒写一条 `fps=` 日志；帧率与换包闪烁仍未在桌面读过日志。
5. **口型的电平版**：V4-3 计划写「33 ms 一格电平 → 嘴三档」，实际是素材包 `speak.pattern` 的固定图案 + 真实 `speechStarted/Ended` 起停；SAPI 播放缓冲没有回采，电平版明确不做。

## 4. 计划内未做子项（逐条）

| 主线 | 子项 | 现状 | 为什么 |
|---|---|---|---|
| A3 | `preroll`（防吃字） | **已完成（默认关）** | `asrPrerollMs` 默认 0；开启后在每段语音前补最多 200ms，假分段器已验证开/关两种行为；真实设备音质未试 |
| A3 | TTS 保序与播放租约 | **无需改动（保序天然成立）** | 桌宠一次只播一段，`/v1/messages` 按到达顺序入队，拆分后的多段天然有序；租约与 `cancelled` 世代是应用既有实现。真正的「并行合成、按序下发」是延迟优化，不是功能缺口 |
| A1 | desktop/player 通道的 ASR | **player 已接入**（独立分段器），desktop 仍只出电平/标签 | 系统通知/音乐每多一条就多一次 CPU 转写；麦克风默认关，开启才产生开销 |
| C3 | 召回语料接长期记忆 | **已接记忆摘要** | 语料＝字幕＋自述＋记忆摘要行（`collectRecallCorpus`）；线索簿与人物页全文仍未接 |
| B1 | 「六档映射到 ≥8 个表情名」 | **口径修正：自动映射 6 个，协议允许 10 个** | 8 个情绪映射到 happy/laugh/sad/surprised/thinking/sleepy/neutral 六个画法（puzzled 与 curious 共用 thinking）；模型可直接发 10 个表情名之一。硬凑第 7、8 个只会让素材包缺图回退，故改口径而不改代码 |
| C4 | 阈值定稿 | **已用真实权重标定，仍待影子日志** | 55 条真实回复最高两两余弦仅 0.767 → 0.92 永不触发；同义 0.647 / 无关 0.195。报告工具已能直接读最新日志（`node tools/semantic-threshold-report.mjs`，省略 `--log` 即取 `logs/decisions-*.jsonl` 最新一份） |

## 5. 仍然保留的旧边界

- 召回语料含本局字幕、自述与记忆摘要，未接线索簿与人物页全文。
- `petInterruptOnVoice` 默认关：没有 AEC 时，自己的 TTS 会经麦克风回灌，一开就自打断。

## 6. 2026-12-08 补完记录

对照 [补完清单](<../../复盘与计划/今日待办2026_12_7/补完清单_2026-12-08.md>)，八项里六项已落地、两项按口径收口：

| 项 | 结果 | 落点 |
|---|---|---|
| A1-R 通道标签 | 两跳都保留；新增断言 | `index.js`（`handleSpeechEvent`、`recentSummary`）、`tests/audio-wiring.test.mjs` |
| A2-R 路由接线 | 启动探测 `/devices`、按索引启动、降级日志、状态行与配置页 | `index.js` `probeAudioRouting`、`client/client.js`、`tests/audio-routing.test.mjs` |
| A3-R 打断覆盖面 | watch 模式生效；`petInterruptOnVoice` 默认关 | `index.js` `notePlayerAsk`、`handleSpeechEvent` |
| DOC | 三处矛盾已改；测试数字统一为"逐文件独立进程"口径 | 本文件、`ACCEPTANCE`、`pet-pack.md`、`pet-app/README.md` |
| C4-R 阈值 | 工具可读最新日志；只差一局真实会话 | `tools/semantic-threshold-report.mjs` |
| V4-2F 帧率 | 33 ms 定时器 + 同频门限 + `fps=` 日志；桌面读数待做 | `pet-app/src/PetWindow.cs` |
| V4-3M 口型 | 明确不做电平版，保留固定图案 + 真实起停 | 本节 §3.5 |
| B1-X 表情口径 | 改为 6 个自动映射 / 10 个可发 | 本节 §4 |
| TEST 分层 | `evidence-pin` 竞态已修；文档写明不要用 `isolation=none` 验收 | `tests/evidence-pin.test.mjs`、`ACCEPTANCE` §统一口径 |
