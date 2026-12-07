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

## 2. 验证结果

| 项 | 结果 |
|---|---|
| Node 全量 | **774 / 774 通过**（含本轮新增 107 项：语义 36、音频 20、桌宠 14、唤醒/门控等） |
| 音频侧车 | `audio/test_channels.py` **16/16 PASS**：无设备路径 + 合成声源下的双通道并行采集（事件带 channel、id 全局递增、单停不影响另一条）+ 旧单流 `/start`/`/stop` 真实采集与复位 |
| 嵌入侧车 | `embed/test_service.py` **4/4 PASS**（无模型降级）；另有 `tools/semantic-smoke.mjs` **8/8**：真模型下 client+去重+召回端到端 |
| 桌宠自测 | `pet-app/selftest.ps1` **111/111 PASS**（含 B1 与 V4 改动） |
| 素材包 | 占位包 `--validate-pack` → `ok:true`；回执链路真机确认（bubbleShown/speechSkipped/bubbleHidden/completed）；缺文件/缺目录 → exit 1 且不崩；`--pack-render` 合成两帧，本体取色与口型差异均正确 |
| 模块图 | `node --input-type=module -e "import('./index.js')"` → `IMPORTED`：新增的 `collectRecallCorpus`、`createEmbedClient`、`channelStartPayload`、`farewellMarkerOf`、`holdsProactiveTurn` 等导入与导出名全部对得上，没有重复声明 |

## 3. 未实测（逐条）

1. **嵌入模型真实权重**：本机到 huggingface.co 与 hf-mirror.com 均超时，`bge-small-zh-v1.5` 未下载成功；阈值曲线与召回质量只有合成向量与纯函数测试。下载脚本已备：`tools/get-embed-model.ps1`。
2. **真实声卡与三路隔离**：无虚拟声卡，`game` 只能走 loopback；desktop/player 不喂 ASR（单分段器无法分设备），只有纯函数与冒烟覆盖。
3. **打断后的即时静音**：取消世代经真实进程验证会丢弃未播消息（`droppedMessages:1`），但正在合成的 SAPI 语音是否立刻停止仍未实测。
4. **桌宠屏幕表现**：无头渲染验证了合成正确性，30fps 稳定性与换包闪烁未在桌面实测。
5. **配置页入口**：素材包路径只能改配置文件，没有设置页选择器；语义记忆有配置页但状态行未做。


## 5. 计划内未做子项（逐条）

| 主线 | 子项 | 现状 | 为什么 |
|---|---|---|---|
| A3 | `preroll`（防吃字） | **已完成（默认关）** | `asrPrerollMs` 默认 0；开启后在每段语音前补最多 200ms，假分段器已验证开/关两种行为；真实设备音质未试 |
| A3 | TTS 保序与播放租约 | **无需改动（保序天然成立）** | 桌宠一次只播一段，`/v1/messages` 按到达顺序入队，拆分后的多段天然有序；租约与 `cancelled` 世代是应用既有实现，本轮只接「玩家提问→取消」。真正的「并行合成、按序下发」是延迟优化，不是功能缺口 |
| A1 | desktop/player 通道的 ASR | **player 已接入**（独立分段器），desktop 仍只出电平/标签 | 系统通知/音乐每多一条就多一次 CPU 转写；麦克风默认关，开启才产生开销 |
| A2 | Host 用 `/channels/start` 起三路 | **已完成（有条件）** | `audioSource` 为空且启用 ≥2 通道时走通道 API，单路保持旧 `/start`；真实设备仍未验 |
| C3 | 召回语料接长期记忆 | **已接记忆摘要** | 语料＝字幕＋自述＋记忆摘要行（`collectRecallCorpus`）；线索簿与人物页全文仍未接 |
| V4-5 | 设置页「关于」素材来源、素材包选择器 | 未做 | 改动在 `SettingsForm.cs`，与渲染批次分开更稳妥；现只能用 `petPackPath` 配置 |
| C4 | 阈值定稿 | **已用真实权重标定，仍待影子日志** | 55 条真实回复最高两两余弦仅 0.767 → 0.92 永不触发；同义 0.647 / 无关 0.195。标定已工具化：`tools/semantic-calibrate.mjs`（直方图 + 阈值表 + 最近对）。见 `docs/SEMANTIC.md` §5.2 |

## 4. 仍然保留的旧边界

- 语义召回语料只含本局字幕与自述，未接长期记忆文件（下一步）。
- 音频 A0/A1 未改 Host 启动方式，插件仍用旧 `/start` 起单路；`/channels/start` 已可用但未接线。
