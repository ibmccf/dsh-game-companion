# 语义去重与召回（实验）

> 版本：0.16 阶段一（C 线）｜默认关闭｜关掉时行为与旧版一致

## 1. 它做什么

两件事，都不改提示词文案、不加 rerank、不做持久化向量：

| 能力 | 一句话 | 落点 |
|---|---|---|
| 语义去重 | 自动桌宠句与最近说过的话算余弦，超过阈值就不发（影子模式只记日志） | `index.js` 回复路径 |
| 语义召回 | 唤醒时用当前画面/台词检索旧记忆，只注入最相关的 1–3 条；语料＝最近字幕＋自述＋**记忆摘要行** | `index.js` 唤醒组装、`lib/semantic.js` `collectRecallCorpus` |

聊天正文不拦；`🧩` 解谜句豁免；玩家刚提问 30 秒内不去重。

## 2. 文件

```
embed/service.py        # 侧车：/health /info /embed，端口 8769
embed/requirements.txt  # onnxruntime + tokenizers + numpy
embed/README.md         # 模型放哪、怎么起
lib/semantic.js         # 纯函数：归一化/余弦/索引/去重判定/召回挑选
lib/embed-client.js     # HTTP 客户端：超时、熔断、LRU
tools/get-embed-model.ps1  # 显式下载权重（仓库不带权重）
docs/SEMANTIC.md        # 本文件
```

## 3. 配置（全部 volatile，保存即生效）

| key | 默认 | 说明 |
|---|---|---|
| `semanticEnabled` | false | 总开关；关时侧车不启动 |
| `semanticShadow` | true | 只记录不拦截 |
| `semanticDedup` / `semanticDedupThreshold` / `semanticDedupWindowSec` | true / 0.92 / 600 | 去重子开关、阈值、比较窗口 |
| `semanticRecall` / `semanticRecallThreshold` / `semanticRecallTopN` / `semanticRecallBudget` | true / 0.60 / 3 / 180 | 召回子开关、阈值、条数、字符预算 |
| `semanticModelPath` | '' | 空则自动找 `embed/models/bge-small-zh-v1.5-int8` |
| `semanticTimeoutMs` | 300 | 单次超时，超时熔断 60 秒 |
| `semanticServicePort` | 8769 | 侧车端口（8765 OCR / 8766 音频 / 8768 视觉） |

## 4. 失败与降级（全部 fail-open）

| 情况 | 行为 |
|---|---|
| 没装 onnxruntime/tokenizers 或没有权重 | 侧车照常启动，`/health` 报 `model:null`，功能禁用并记一条日志 |
| 侧车启动超时（30 秒） | 本局不再重试 |
| 单次调用超时/HTTP 错误 | 熔断 60 秒；期间去重与召回都跳过 |
| 连续 3 次失败 | 本局禁用 |
| 维度与索引不符 | 清空索引重建 |
| 空文本/纯符号 | 不请求 |

## 5. 已验证（2026-12-07 阶段一）

| 项 | 结果 |
|---|---|
| 纯函数与客户端单测 | `tests/semantic.test.mjs` 24 例、`tests/embed-client.test.mjs` 7 例、`tests/semantic-wiring.test.mjs` 5 例，共 36 例全绿 |
| 检索性能 | 2000 条 × 512 维 `search(topN=5)` 中位 ≈1.9ms（<5ms 目标） |
| 侧车无模型降级 | `python embed/test_service.py` 四项 PASS：`/health` 返回 `model:null`、`/info` 有字段、`/embed` 返回 503 `no-model`、进程存活 |
| 关闭即回旧行为 | `semanticEnabled=false` 时不启动侧车、不进任何闸门（配置默认 false） |

## 5.0 端到端冒烟（真侧车 + 真模型）

```powershell
python embed/service.py --port 8769
node tools/semantic-smoke.mjs --endpoint http://127.0.0.1:8769
```

八项检查：`/health` 可达、512 维、条数一致、单位范数、缓存同值、0.92 不误判同义句、0.60 判为重复、召回把相关行排在最前且不超预算。全部依赖真实向量，跑的是 `lib/embed-client.js` + `lib/semantic.js` 的组合，而不是 mock。

## 5.1 怎么验证

```powershell
cd dsh-game-companion
node --test tests/semantic.test.mjs tests/embed-client.test.mjs

# 侧车（无权重时的降级路径）
python embed/service.py --port 8769
curl http://127.0.0.1:8769/health      # 期望 {"ok":true,"model":null,"dim":0}

# 有权重时
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1
```

## 6. 阈值调节

建议先开启影子模式，在本机观察相似度分布和误报，再决定是否启用实际去重。默认阈值不是对所有模型、游戏与语言的准确率保证。可用合成对话测试：

```powershell
node tools/semantic-calibrate.mjs --csv <dialogue.csv> --column text
node tools/semantic-threshold-report.mjs
```

这些工具只在本地读取输入；发布时不要附带日志、转写或记忆样本。
