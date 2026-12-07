# 下一步开发计划 · 交付说明（2026-12-07）

> 依据：`复盘与计划/今日待办2026_12_7/下一步开发计划_2026-12-07.md`
> 顺序：C 嵌入 → A 音频 → B 桌宠 V4；每批独立提交，均可单独回滚。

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
| 音频侧车 | `audio/test_channels.py` **8/8 PASS**（无设备环境，覆盖 /channels、坏设备、旧 /start、事件游标） |
| 嵌入侧车 | `embed/test_service.py` **4/4 PASS**（无模型降级：model:null、/embed 503、进程存活） |
| 桌宠自测 | `pet-app/selftest.ps1` **111/111 PASS**（含 B1 与 V4 改动） |
| 素材包 | 占位包 `--validate-pack` → `ok:true`；缺文件/缺目录 → exit 1 且不崩；`--pack-render` 合成两帧，本体取色与口型差异均正确 |

## 3. 未实测（逐条）

1. **嵌入模型真实权重**：本机到 huggingface.co 与 hf-mirror.com 均超时，`bge-small-zh-v1.5` 未下载成功；阈值曲线与召回质量只有合成向量与纯函数测试。下载脚本已备：`tools/get-embed-model.ps1`。
2. **真实声卡与三路隔离**：无虚拟声卡，`game` 只能走 loopback；desktop/player 不喂 ASR（单分段器无法分设备），只有纯函数与冒烟覆盖。
3. **打断后的即时静音**：取消世代会丢弃未播消息，正在合成的 SAPI 语音是否立刻停止未实测。
4. **桌宠屏幕表现**：无头渲染验证了合成正确性，30fps 稳定性与换包闪烁未在桌面实测。
5. **配置页入口**：素材包路径只能改配置文件，没有设置页选择器；语义记忆有配置页但状态行未做。

## 4. 仍然保留的旧边界

- 语义召回语料只含本局字幕与自述，未接长期记忆文件（下一步）。
- 音频 A0/A1 未改 Host 启动方式，插件仍用旧 `/start` 起单路；`/channels/start` 已可用但未接线。
