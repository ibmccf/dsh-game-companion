# 影子支路（实验）：动作候选与音乐描述

两个 2026-12-11 计划的落地开关，默认全关。它们只**补充证据**，不改变提醒仲裁：影子档不叫醒任何人，也不占提醒配额。

## 开关在哪

动作候选在 **动作描述（实验）**，音乐描述在 **声音与转写 → 音乐描述（实验）**，也可通过 `game_companion_config` 设置：

| 键 | 取值 | 默认 |
|---|---|---|
| `actionMode` | `off` / `shadow` / `assist` | `off` |
| `actionModel` | `baseline` / `movinet_a0` / `movinet_a2` | `baseline` |
| `actionFps` / `actionWindowMs` / `actionStrideMs` | 1–10 / 2000–6000 / 500–2000 | 5 / 3000 / 1000 |
| `actionRetainDebugFrames` | `true` / `false` | `false` |
| `musicMode` | `off` / `shadow` / `assist` | `off` |
| `musicModel` | `mert_v1_95m` / `baseline_mfcc` | `mert_v1_95m` |
| `musicWindowMs` / `musicStrideMs` | 3000–8000 / 1000–5000 | 5000 / 2500 |

`off` 时**不启动任何工作进程、不申请低清帧、不读音频**；关闭后行为与旧版一致。

## 三个档位各自做什么

- **off**：什么都没发生。
- **shadow**：只把候选、分数、时延与「本来会怎么决定」写进 `logs/decisions-YYYY-MM-DD.jsonl`（`action-shadow` / `music-shadow`）。玩家看不到任何东西，提醒配额不动。
- **assist**：允许把结果附加给**已经要发**的那一条提醒；第一阶段只记录 `branch-assist`（`delivered:false`），仍由原仲裁决定发不发。

## 动作调试帧（默认关）

打开 `actionRetainDebugFrames` 后，动作支路把最近 **30 秒**（5 fps 下约 152 张、320 px 宽 JPEG）留在 `<帧目录>/raw-frames/wgc-<会话 id>/`，供事后核对采样是否保住了某个动作。只对 WGC 生效；关闭盯屏后停止写入、保留 10 分钟，下一次盯屏开始时清理。崩溃遗留、没有清单的目录在 15 分钟后清理；清理只认目录内 `debug-manifest.json` 记录的到期时间，不扫描其他路径。

这些帧可能包含窗口里的对白、密码或私人内容，只在**本机**并只在排障时短暂打开；看完不需要手动删，下一次盯屏会清掉。

## 它不会做什么

- 不会自己开盯屏，也不会自己叫醒模型。
- 不会把模型的 `topK` 当事实播报；没有证据引用的候选不面向玩家。
- 没有完成校准的音乐标签只报「有没有可辨音乐」，不猜曲风（`labelsCalibrated:false`）。
- 关掉盯屏、切窗口、改裁剪：清空队列与状态，迟到的结果一律丢弃。

## 怎么验收它「真的没出声」

1. 打开 `actionMode=shadow`，玩一段；
2. 桌宠一句话都不该变；
3. 看 `logs/decisions-*.jsonl`，应该只有 `action-shadow` 行，没有任何投递记录；
4. 把 `actionMode` 改回 `off`，提醒序列应与开启前逐条一致。

## 依赖

- 动作支路：`ml/venv`（numpy、Pillow；`movinet_` 需要 torch），低清帧由采集 agent 写入 `<帧目录>/raw-frames`。
- 音乐支路：`ml/venv` + `audio/music_service.py`，取源是原生助手的 `--music-tap`（48 kHz 立体声）。使用 MERT 前，运行 `ml/venv/Scripts/python.exe ml/music/get_mert.py` 下载固定版本的权重并生成本机清单。
- 权重缺失或服务起不来：支路降级并写 `branch-state` 失败日志，原链路照常跑。
