# 音频支路实施记录（2026-12-11，feat/audio-vision-prep）

本文记录**音频支路**（音乐描述）实际做了什么、怎么验证、实测到哪些数字、哪些没跑完以及原因。
接口字段以 \`docs/BRANCH-CONTRACT-2026-12-11.md\` 为准；本文不重复契约，只补实施与证据。
计划原文：\`复盘与计划/开发计划2026-12-11/肥鱼实况-音乐识别开发与恐怖音效测试方案.md\`。

**写范围**：\`tools/window-audio-probe/*\`、\`audio/music_*.py\`、\`audio/test_music_*.py\`、
\`lib/music-branch.js\`、\`tests/music-branch.test.mjs\`、\`ml/music/*\`、本文件。
没有改 \`index.js\`、\`client/client.js\`、\`package.json\`、契约文档与任何既有测试。

---

## 1. 交付文件

| 文件 | 作用 |
|---|---|
| \`tools/window-audio-probe/MusicTap.cs\` | 新增 \`--music-tap\` 编码器：48 kHz 立体声 s16le，逐 packet 写出，静音包写零 |
| \`tools/window-audio-probe/Program.cs\` | 新增 \`--music-tap\` 模式（与 \`--pcm\` 互斥）；测量模式与 \`--pcm\` 路径未改 |
| \`tools/window-audio-probe/PcmOutput.cs\` | 写入块大小改为可注入（16 kHz 默认值不变），供 48 kHz 路复用管道逻辑 |
| \`tools/window-audio-probe/ProcessLoopback.cs\` | 抽出 \`ReadPacket(Action<nint,uint,uint>)\`，\`ReadPcmPacket\` 仍委托给它，行为不变 |
| \`tools/window-audio-probe/README.md\` | 补 \`--music-tap\` 的 stdout/stderr 协议与消费端注意事项 |
| \`audio/music_service.py\` | 独立 HTTP 侧车（默认端口 8771）：\`/start /stop /health /events\`，window/file 两种源 |
| \`audio/music_features.py\` | MFCC/频谱基线特征（B 组）+ \`musicPresent\` 启发式 + 特征摘要 |
| \`audio/music_ring.py\` | 5 秒环形缓冲 \`MusicRing\` 与按帧计数的 \`WindowPlanner\` |
| \`audio/music_mert.py\` | MERT-v1-95M 冻结编码器（本地快照、离线加载、768 维特征、权重哈希） |
| \`audio/music_analyzer.py\` | 一窗 → 结论字典：probe 模式 / 校准头模式，\`musicPresent\` 来源标注 |
| \`audio/music_tap.py\` | 监督 \`dotnet --music-tap\`：验 ready 格式、按墙上时钟补零、stdin 租约 |
| \`audio/music_file.py\` | 离线文件源：WAV（标准库）+ 视频音轨（PyAV），统一到 48 kHz 立体声 |
| \`lib/music-branch.js\` | Host 侧状态机：\`ensureStarted/noteStop/poll/decide/attachToExistingDelivery/snapshot\` |
| \`tests/music-branch.test.mjs\` | 13 条单测（off 不 spawn、队列丢最旧、epoch 与迟到、shadow 零输出等） |
| \`audio/test_music_features.py\` | 21 条单测（采样转换、MFCC、启发式、环形缓冲、取窗） |
| \`audio/test_music_service.py\` | 13 条单测（文件源、stride、超时丢窗、迟到丢弃、HTTP 端点） |
| \`audio/test_music_tap.py\` | Windows 冒烟测试（**未运行**，见第 6 节） |
| \`ml/music/get_mert.py\` + \`weights.json\` | 钉版本下载权重并记录来源/大小/sha256（权重留在 HF 缓存，不进仓库） |
| \`ml/music/ced_proxy.py\` | CED AudioSet 代理标签（**不是人工标注**） |
| \`ml/music/eval_b_vs_c.py\` | B/C 离线对照（特征缓存 + leave-one-video-out 线性头） |

运行时产物（\`out/\` 已 gitignore）：\`out/music-eval/ced/*.jsonl\`、\`out/music-eval/features/*.npz\`。

---

## 2. \`--music-tap\`（原生助手并行音乐旁路）

实现要点：

- 参数 \`--music-tap\`，与 \`--pcm\` 互斥：同时给出时向 stderr 输出 \`{"type":"error","stage":"arguments",…}\`、退出码 2，**stdout 保持空**。
- stdout：raw s16le 48 kHz 立体声，逐 WASAPI packet 写出；**不重采样、不整流、不归一化**；静音包写零，消费端样本时钟与采集时钟一致。每 20 ms（3840 字节）一次写，背压超时 1 秒后报 \`error\` 而不是无限阻塞。
- stderr NDJSON：\`ready\`（含 \`mode:"music-tap"\` 与 \`format:{encoding:"pcm_s16le",sampleRate:48000,channels:2,bitsPerSample:16}\`）、\`stopped\`（\`parent-pipe-closed\`/\`interrupted\`）、\`error\`（stage/hr/message/target）、目标退出/窗口丢失沿用原有行。
- stdin EOF 作为存活租约，退出码 0。
- 原有 \`--pcm\`（16 kHz 单声道）与测量模式：只把写入块大小改成构造参数（默认值仍是 \`16000*2/50=640\` 字节），\`ReadPcmPacket\` 改为委托 \`ReadPacket\`，语义未变。

**已验证**：\`dotnet build -c Release tools/window-audio-probe/WindowAudioProbe.csproj\` 通过，0 警告 0 错误（.NET 8.0.202）。
**未验证**：没有跑 \`audio/test_music_tap.py\` 的实机采集（合成 440 Hz 短音 + \`--music-tap\` 的 ready/格式/RMS/立体声一致性/EOF 退出/背压）。原因：收口时间不足，该项在最后一轮才写好但没来得及执行。**所以“48 kHz 立体声真的能采到”目前只有编译与代码审阅保证，没有运行证据。**

---

## 3. 音乐侧车 \`audio/music_service.py\`

- 独立进程，默认 \`--port 8771 --host 127.0.0.1\`；\`--parent-pid\` 绑定 Host 生命周期；\`--helper/--dotnet\` 给 window 源默认值；\`--model baseline_mfcc\` 表示不加载权重（降级/测试）。
- 端点与契约同形：\`POST /start\`、\`POST /stop\`、\`GET /health\`、\`GET /events?since=<id>\`，另有 \`POST /shutdown\`。
- **两种源**：\`window\`（侧车自己起 \`dotnet <helper> --music-tap --hwnd … --expect-pid …\`，校验 ready 里的 48000/2/pcm_s16le）与 \`file\`（WAV 标准库 / 视频音轨 PyAV，含 \`track\` ordinal；mov 用 ordinal 1 取游戏混音）。
- **5 秒环形缓冲**：容量 \`max(5s, windowMs)\`；按 \`strideMs\` 取窗，窗尾对齐帧计数（不是墙上时钟），**窗没填满不提名**。
- **丢窗规则**：待推理队列上限 2，满了丢最旧并记 \`drops\` 与 \`droppedMs\`；单窗推理超过 \`inferTimeoutMs\`（默认 \`max(2000, strideMs)\`）则丢窗记 \`timeouts\`，不把过期结论当结论。侧车还提供 \`pacing:drain\`（离线用：队列满时等推理，不丢窗）。
- **epoch 与迟到**：\`/start\`、\`/stop\`、采集失败都使 \`epoch+1\` 并清环；推理返回时若 epoch 已变或被 stop，只记 \`late\`，不进事件。
- **probe 模式**：没有校准头时 \`labels:[]\`、\`scores:{}\`、\`labelsCalibrated:false\`，只有 \`musicPresent\`（来源标注 \`heuristic:tonal-sustain\`）与 \`features\` 摘要；\`decided\` 只可能是 \`music\`/\`none\`，**无音乐段不报曲风**。传进来的 \`labels\` 若没有校准头会被忽略并在 \`lastError\` 里说明。
- \`labels\` 接受数组或逗号串，空串/空白归一成空数组（Host 配置默认是空字符串）。

**验证**：\`audio/test_music_features.py\` 21 条 + \`audio/test_music_service.py\` 13 条，共 34 条通过（\`asr\\venv\\Scripts\\python.exe -m unittest audio.test_music_features audio.test_music_service\`，16 秒）。覆盖：文件源 6 秒出 1 窗、9 秒出 2 窗且窗尾 5000/7500 ms、labels 归一、\`since\` 分页、窗口/源参数校验、慢推理丢窗（\`drops>0\`）、超时丢窗（\`timeouts>0, windows=0\`）、stop 后迟到丢弃（\`late≥1\`）、重启 epoch+1 与清事件、真实 HTTP 进程的 /health→/start→/events→/stop、缺失文件返回 JSON 错误。

---

## 4. 模型层（MERT-v1-95M 冻结编码器）

权重获取（\`ml/music/get_mert.py\`，直连成功，未用到 hf-mirror）：

| 项 | 值 |
|---|---|
| repo / revision | \`m-a-p/MERT-v1-95M\` @ \`12af15fef9d0ac838c3f475bfbbf26d2060dd4f5\` |
| endpoint | \`https://huggingface.co\`（1.7 秒完成，镜像未触发） |
| 权重大小 | 377,552,987 字节（pytorch_model.bin） |
| modelHash | \`sha256:a2b8b747f72c06e0595aeae41ae5473f4364938c6b39b2c58be38c48e6bd3fcd\` |
| 快照位置 | HF 缓存（不进仓库），清单 \`ml/music/weights.json\` 随代码提交 |
| 代码依赖 | 本地快照 + \`local_files_only=True\`，运行时不去 Hugging Face 拉远端代码 |

**实测加载**（真实侧车进程，\`--model mert_v1_95m\`，6 秒合成音一段）：

- \`/start -> {"ok":true,"epoch":2,"model":"mert_v1_95m","modelReady":true,"labelsCalibrated":false}\`
- \`modelStatus\`: \`ready=true\`, \`hiddenSize=768\`, \`loadMs=603\`（系统缓存已热）, \`modelHash\` 同上, \`revision=12af15fe…\`
- 一窗推理（probe 模式）：\`mode:"probe"\`, \`musicPresent:1.0\`, \`musicPresentSource:"heuristic:tonal-sustain"\`, \`labels:[]\`, \`scores:{}\`, \`decided:"music"\`, \`features.mert.dim=768\`，\`latencyMs\` 约 1.1 秒（当时同机还有评测进程在跑）。
- 说明：\`musicPresent\` 在 probe 模式下**来自启发式**，不是 MERT 分数；MERT 只提供特征摘要（768 维，13 层隐状态在层与时间上平均）。

**单窗耗时**（离线评测实测，CPU，torch 2.15.0+cpu，本机）：MERT 特征 p50 468 ms / p95 610 ms（397 窗）；基线 B 特征 p50 153 ms / p95 193 ms。也就是说 C 组约为 B 组的 3.1 倍耗时。

---

## 5. Host 侧 \`lib/music-branch.js\`

实现：\`createMusicBranch({ spawnSidecar, log, settings, now, fetch })\`，返回
\`ensureStarted / noteStop / poll / decide / attachToExistingDelivery / applyConfig / close / snapshot\`。

- \`off\`：\`ensureStarted\` 直接返回 \`{state:'off',epoch}\`，\`spawnSidecar\` 与 \`fetch\` 都不会被调用（单测用 spy 断言）。
- \`shadow\`：只写 \`kind:"music-shadow"\` 日志（含 \`wouldDecide\` 与 \`reason\`），模块里没有 pet/DOM 入口，对玩家零输出、零配额。
- \`assist\`：\`attachToExistingDelivery\` 只在**已有交付**时写一句 \`delivery.musicNote\`，没有既有交付只记日志。
- 队列上限 8，满时丢最旧并累计 \`gapMs\`；\`noteStop\` 清队列、epoch+1，之后侧车返回的旧代际事件只计 \`lateDrops\`。
- \`decide\` 的 \`would-wake/would-merge/would-suppress\` 依 阈值 → 配额 → 既有唤醒合并 → 最小间隔 的顺序判定，纯函数式。

**验证**：\`node --test tests/music-branch.test.mjs\`，13 条全部通过。

---

## 6. 离线 B/C 对照（**未跑完，且只有代理标签**）

流程：三段视频按 5 秒窗 / 2.5 秒步长切窗，\`--sample-every 4\` 抽样；每窗算 B（73 维 MFCC/频谱）与 C（768 维 MERT）特征；标签用已装 CED AudioSet 分类器的音乐类分数（\`proxy = max(Music, Musical instrument, Background music, Soundtrack music, Video game music)\`，\`>=0.5\` 记正例）。线性头（ridge，λ=1）按 **leave-one-video-out** 训练/测试。

**标签性质：代理标签，不是人工听评。** 嘈杂对话、主播解说、音效都会污染它；下面所有数字只能说明「两组特征对这个代理标签的相对贴合度」，**不能当准确率**，也没有做任何人工盲听。

### 已完成范围

| 视频 | 音轨 | 已算窗口 | 覆盖 | 状态 |
|---|---|---|---|---|
| \`Ib_2_1.mp4\`（53:32，单轨混音含解说） | ordinal 0 | 321 / 1283 | 全片抽样 | 完成 |
| \`2026-02-13 16-58-02.mov\`（12:37） | ordinal 1（游戏混音） | 76 / 301 | 全片抽样 | 完成 |
| \`2026-02-13 12-25-11.mov\`（52:20） | ordinal 1 | 0 / 1255 | — | **未跑完（按要求停止）** |

合计 **397 窗 / 66.1 分钟视频**；代理正例 25 窗（6.3%），不确定带 23.2%。
CED 打标本身在三段视频上跑完：2839 窗，p50 16 ms/窗，墙钟 57 + 13 + 53 秒。

### 结果（397 窗，代理标签）

| 组 | 一致率 | 宏 F1 | 正类 F1 | 翻转率 | Pearson / Spearman | TP/FP/FN/TN |
|---|---|---|---|---|---|---|
| B（MFCC/频谱） | 0.106 | 0.082 | 0.110 | 0.086 | −0.054 / −0.049 | 22/352/3/20 |
| C（MERT 冻结） | 0.116 | 0.090 | 0.120 | 0.104 | **0.318 / 0.348** | 24/350/1/22 |
| H（probe 启发式，无训练） | 0.516 | 0.320 | 0.127 | 0.253 | — | 14/181/11/191 |

耗时（同一次运行，CPU）：B p50 153 ms / p95 193 ms；C（MERT）p50 468 ms / p95 610 ms。
线性头训练（ridge 闭式解）每折 < 0.1 秒。

### 怎么读这张表（不要过度解读）

1. **阈值判定的结果不可用**：代理正例只有 6.3%，两组线性头都塌成「几乎全判正」（397 窗里判正 374），一致率因此都在 0.11 左右——这不是模型好坏，是标签极不平衡 + 每折只有 76 或 321 个训练窗造成的校准失败。
2. **连续分数上 C 更贴合代理标签**：C 的 Pearson 0.318 / Spearman 0.348，B 接近 0 甚至为负。这只能说明「MERT 特征里含有一点点与 CED 音乐分同向的信息」，样本只有 25 个正例、2 段视频，**不足以支持「C 比 B 好 5 个百分点」这类计划门槛判断**。
3. **启发式 H 的 0.516 一致率也不是成绩**：它只是把 proxy 正例率（6.3%）附近的比例判正；它说明当前 \`musicPresent\` 阈值没有任何校准依据，probe 模式必须继续标注 \`labelsCalibrated:false\`。
4. 没有人工听评、没有盲听对比、没有跨游戏留出集 → **不能宣称任何召回/精确率**。

### 未完成

- 第三段视频（\`12-25-11.mov\`，52:20）特征未算（按要求停止；其程序与缓存已就绪，重跑 \`ml\\venv\\Scripts\\python.exe ml\\music\\eval_b_vs_c.py --sample-every 4\` 会续跑并让 \`out/music-eval/report.json\` 自动生成）。
- 全量窗口（2839）未跑：按 MERT p50 0.47 s/窗估算约 22 分钟纯推理，本次只跑了抽样 397 窗。
- 没有人工音乐标注，因此没有真正的「可辨音乐上宏平均 F1」；计划第 3 节的三条升级门槛一条都无法签。

---

## 7. 未验证项与原因

| 项 | 状态 | 原因 |
|---|---|---|
| \`--music-tap\` 实机采集（ready/格式/RMS/EOF/背压） | **未运行** | 冒烟脚本 \`audio/test_music_tap.py\` 已写好，收口前没来得及执行；目前只有 \`dotnet build\` 通过 |
| 侧车 window 源端到端（真实 dotnet 助手 → 环 → 事件） | **未运行** | 需要真实游戏窗口；window 源只做了参数校验与 \`music_tap.py\` 的代码路径审阅 |
| B/C 全量窗口与第三段视频 | **未跑完** | 按要求停止评测 |
| 人工听评、锁定测试集、升级门槛 | **没有** | 无标注资源，且不在本次范围 |
| 全仓库 \`node --test\` 基线 | **未取得** | 01:20 启动的整仓运行卡在既有测试 \`tests/qwen-asr-host.test.mjs\`（该测试无 timeout，且当时另一会话正在改 \`index.js\`），35 分钟无进展后在 01:55 终止。**这不是本次改动引起的**（我新增的测试单独运行全绿），但整仓绿灯需要 lead 在安静的工作树上重跑 |
| \`audio/service.py\` 主侧车回归 | 未改其代码 | 音乐侧车是独立进程，未碰主侧车 |

---

## 8. lead 还需要做什么（接线，契约 4 节）

1. \`index.js\` 的 \`CONFIG_PARAMETERS\` 加 \`musicMode/musicModel/musicWindowMs/musicStrideMs\`（默认 off / mert_v1_95m / 5000 / 2500），本 agent 未改。
2. 实现并注入 \`spawnSidecar({port,args})\`：用 \`ml\\venv\\Scripts\\python.exe audio\\music_service.py <args>\` 起进程并返回 \`{baseUrl, close()}\`；\`settings.musicHelper\` 传 \`audio/window-audio-helper/WindowAudioProbe.dll\`。
3. \`ensureStarted\` 在盯屏窗口确认成功后调用（传 \`{hwnd,pid,streamId}\`），盯屏停止/换窗时调用 \`noteStop(reason)\`；\`poll()\` 的节奏建议 ≥ \`strideMs\`，每轮对每条候选调一次 \`decide\` 并写 \`logs/decisions-<date>.jsonl\`。
4. \`shadow\` 下**不要**把 \`decide\` 的 \`would-wake\` 当成真实唤醒；\`assist\` 只在已有交付对象上追加 \`musicNote\`。
5. 若要真的启用标签：先按计划第 2 节做人工标注与校准，产出 \`LinearHead\` 格式的 JSON，用 \`/start {"head": "<path>"}\` 或侧车默认 \`--head\` 载入；**在拿到校准头之前保持 probe 模式**。
6. 建议在安静工作树上重跑一次整仓 \`node --test\`，确认 \`tests/qwen-asr-host.test.mjs\` 的卡死是否与并发会话改动 \`index.js\` 有关。

---

## 9. 可复现命令

\`\`\`powershell
# 原生助手
dotnet build -c Release tools\window-audio-probe\WindowAudioProbe.csproj

# 侧车单测（numpy 足够）
asr\venv\Scripts\python.exe -m unittest audio.test_music_features audio.test_music_service -v

# 原生音乐旁路冒烟（未运行过，需要 Windows + dotnet）
ml\venv\Scripts\python.exe audio\test_music_tap.py

# Host 侧状态机
node --test tests\music-branch.test.mjs

# 权重（直连失败会自动切 hf-mirror）
ml\venv\Scripts\python.exe ml\music\get_mert.py

# 代理标签 + B/C 对照（asr venv 打标，ml venv 推理）
asr\venv\Scripts\python.exe ml\music\ced_proxy.py
ml\venv\Scripts\python.exe ml\music\eval_b_vs_c.py --sample-every 4
\`\`\`
