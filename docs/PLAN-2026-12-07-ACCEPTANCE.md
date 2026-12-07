# 下一步开发计划 · 验收对照（2026-12-07）

> 目标原话：交付 C（embed 侧车、semantic 纯函数、影子去重、召回注入、阈值报告）、A（侧车多流、通道标签、路由降级、时钟去重、打断租约）、B（B1 表情协议、V4-1 至 V4-5）三阶段，每批独立提交、离线测试与回滚开关，无法实机验证处逐条标注未实测。

## C · 嵌入与语义

| 目标条款 | 实现 | 证据 |
|---|---|---|
| embed 侧车 | `embed/service.py`（8769，`/health /info /embed`，无模型返回 `model:null`） | `embed/test_service.py` 4/4 PASS；提交 `8b2424b` |
| semantic 纯函数 | `lib/semantic.js`（归一化/余弦/索引/去重/召回，2000×512 ≈1.9ms） | `tests/semantic.test.mjs` 24 例 |
| 影子去重 | `index.js` 回复路径闸门，默认 `semanticShadow=true` 只写 `kind:'semantic'` 日志 | `tests/semantic-wiring.test.mjs` |
| 召回注入 | 唤醒前置 `（记忆回响：…）`，预算/条数/90 秒排除；语料含记忆摘要 | 同上 + `collectRecallCorpus` 3 例 |
| 阈值报告 | `tools/semantic-threshold-report.mjs`（分位数 + 各阈值命中/近失） | 脚本 + `docs/SEMANTIC.md` |

## A · 音频

| 目标条款 | 实现 | 证据 |
|---|---|---|
| 侧车多流 | `audio/service.py` 通道注册表 + `/channels` 系列，事件 id 全局单调 | `audio/test_channels.py` 8/8；提交 `727715a` |
| 通道标签 | ASR 队列按 game>player>desktop；结果带 `channel`；Host 两跳（摄入与 recentSummary）都保留标签 | `tests/audio-channels.test.mjs`、`tests/audio-wiring.test.mjs` |
| 路由降级 | 启动前 `GET /devices` → `resolveRouting`；虚拟设备按索引启动；缺失时 `alias(desktop)` 写决策日志、`game_audio status` 与配置页显示路由 | `tests/audio-routing.test.mjs`（4 例）+ `audio-wiring.test.mjs` |
| 时钟去重 | 去重窗口可加 150ms 偏差；显式窗口不被暗中放大 | `tests/audio-channels.test.mjs` |
| 打断租约 | 玩家提问 → 队列作废 + 取消独立桌宠世代（`cancelled:true`），watch 与解谜模式都生效；`petInterruptOnVoice`（默认关）接麦克风出声 | `index.js` `interruptPetPlayback`；提交 `64fe7cc` |
| Host 三路启动 | 空 `audioSource` 且 ≥2 通道时走 `/channels/start` | 提交 `e56d64a` |

## B · 桌宠

| 目标条款 | 实现 | 证据 |
|---|---|---|
| B1 表情协议 | 协议 `expression`(10)/`motion`(6)；六档标签映射表情名；真机 HTTP 验证 200/400/兼容 | `tests/pet-emotion.test.mjs`、`tests/pet-startup-wiring.test.mjs`；提交 `8d68f4d` |
| V4-1 素材包 | `PetPack.cs` 校验（路径/尺寸/锚点/neutral）+ `--validate-pack` | 合法包 ok:true；坏包 exit 1 |
| V4-2 状态机 | `PetPackRuntime` 分层合成、眨眼、口型、呼吸；33ms 动画定时器（30fps 目标），说话时渲染门限同频；每 5 秒打一条实测 `fps=` 日志 | `--pack-render` 两帧取色正确；帧率待桌面读日志；提交 `067b784` |
| V4-3 协议对接 | expression → 外观；缺省时由 emotion 推导；口型按素材包 `speak.pattern` 与 `speak.fps` 循环，起停跟随 `speechStarted/speechEnded` | 同上 + Core `ExpressionFor`；逐样本电平口型未做（SAPI 输出未回采） |
| V4-4 素材管线 | `assets/placeholder-pack`（10 表情/3 口型/2 眼）+ 生成脚本思路 | `--pack-render`、`--validate-pack` |
| V4-5 分发回退 | `docs/pet-pack.md`、README、设置页选择器与许可行 | 提交 `a4534e3`、`b624c26` |

## 统一口径

- **回滚**：`semanticEnabled=false` / `audioChannels=''` / `petPackPath=''`，默认值即旧行为，`tests/plan-rollbacks.test.mjs` 守着这三个默认值。
- **离线测试（2026-12-08 复跑）**：每个测试文件独立进程跑，合计 **802 项 / 801 通过 / 1 失败**；唯一失败是 `wgc-agent` 的 spawn 用例，沙箱禁止带管道的子进程，能起子进程的机器上通过。音频侧车 `audio/test_channels.py` **16/16**；嵌入侧车无模型冒烟 **4/4**；语义端到端冒烟 **8/8**（真模型）；桌宠自测 **99 项 / 96 通过 / 3 失败**，3 项均为 SAPI 语音不可用。
- **注意**：不要把 `--experimental-test-isolation=none` 当验收口径——它把 100 多个文件塞进同一进程，跨文件状态串扰会产生 18 个假失败（本目录早期就是这样误判的）。
- **真机验证**：A3 取消世代（真实 Pet.exe：`droppedMessages:1`、stale-seq/stale-generation、G+2 后接受）；B1 协议（真实进程：合法 200 / 非法 400 / 旧客户端兼容）。
- **未验证**：真实声卡人声、真实会话影子日志、桌面上的 30fps 与换包闪烁。
- **未实测**：见 `docs/SEMANTIC.md` §6、`docs/AUDIO-CHANNELS.md` §4、`docs/pet-pack.md` §5、`docs/PLAN-2026-12-07-DELIVERY.md` §3–§5。
