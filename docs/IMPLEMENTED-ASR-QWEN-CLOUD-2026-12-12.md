# 千问云 ASR（千问AI平台）· 实施记录（2026-12-12）

> 来源：玩家要求「给 ASR 增加千问云 API 的选项，这样就可以用热词了」。现有 `http-api` 只能发一个 OpenAI 兼容的 `/audio/transcriptions` 请求，热词带不过去；千问非实时 ASR 的**即时热词**（`parameters.vocabulary`）正好能复用插件已有的热词表。

## 结论

`asrEngine: qwen-cloud` 已落地：侧车只在本机切句，Host 把**已授权通道**的短语音 WAV 发往千问AI平台（platform.qianwenai.com，MaaS 网关 `https://maas.qianwenaiapi.com/api/v1`），热词以即时热词随请求发送。默认引擎不变；不上传任何未授权通道；API Key 保存在 **DSH 凭据库**（引用名 `DASHSCOPE_API_KEY`），设置页只显示来源、不回显值，也不传给 Python 侧车。

## 改动清单

| 文件 | 内容 |
|---|---|
| `lib/cloud-asr.js`（新增） | 两个云端引擎共用的规则：`CLOUD_ASR_ENGINES`、`isCloudAsrEngine`、唯一的 `cloudAsrEnabledForWatch`（盯屏启动时的引擎才可上传）、`cloudAsrSegmentFresh`（12 秒时效）、`validateCloudWav`（PCM16 单声道 16 kHz、≤8 MiB、≤120 秒）。 |
| `lib/deepseek-asr.js` | 改为复用 `lib/cloud-asr.js`（保留全部旧导出），行为不变。 |
| `lib/qwen-asr.js`（新增） | 千问AI平台 Qwen-Audio-ASR 同步调用：`POST {base}/services/aigc/multimodal-generation/generation`（默认 base `https://maas.qianwenaiapi.com/api/v1`），`input.messages[input_audio(data:audio/wav;base64,…)]`，`parameters{format:'wav', sample_rate:16000, vocabulary}`，头 `Authorization`/`X-DashScope-SSE: disable`；`buildQwenVocabulary()`（权重 4、去重、≤15 字、≤50 项、无效项丢弃）；`normalizeQwenBaseUrl()` 只接受 https；凭据库封装 `qwenCredentialState/storeQwenCloudKey/clearQwenCloudKey`（引用名 `DASHSCOPE_API_KEY`）；密钥解析顺序为「DSH 凭据库存储值 → 旧版插件配置明文 → 环境变量」；解析千问AI平台的 `output.text`，兼容旧 DashScope `output.choices` 与 OpenAI 兼容响应；错误不带 key/响应正文。 |
| `audio/asr.py`、`audio/asr_runtime.py`、`audio/service.py` | `qwen-cloud` 加入 deferred 引擎集合与文档：侧车只切句/打标、不加载后端，状态里 `deferred=true`，`model` 回显云模型名。 |
| `index.js` | 注册 `qwen-cloud`；`hostAsrEngine` 改为 DSH 或任一云端引擎；新增地址/模型配置键与旧版 `asrQwenCloudApiKey` 读取；云端密钥/授权门闩泛化到两个引擎；`pollCloudSpeechSegments` 按启动时的引擎选择 DeepSeek/Qwen 传输，Qwen 超时 12 秒、热词来自 `hotwordList()` ∪ 别名正确写法、API Key 由凭据库解析；`/dsh-game-companion/qwen-key` 本机回环路由把 Key 写入 `ctx.credentials`（save/clear），并顺手清空旧版明文配置；sidecar 环境里删除 `DASHSCOPE_API_KEY`；环境自检和 `game_config status` 只显示地址/模型/「已存 DSH 凭据库 / 环境变量 / 旧版明文 / 未配置」与热词计数，绝不输出 key 本体；切走云端引擎时撤销 `cloudAsrRevoked`。 |
| `client/client.js` | 转写引擎选项新增「千问云 ASR（千问AI平台，支持热词）」；专属「API 地址（千问云）/API Key（千问云）/模型（千问云）」三行：Key 是 password 输入，只 POST 给 `/qwen-key` 写入 DSH 凭据库（不进普通保存草稿），旁有「保存到 DSH 凭据库」「清除已保存 Key」，下方显示当前来源；模型行注明同步接口支持 `qwen-audio-3.1-asr-flash`/`qwen-audio-3.0-asr-flash`，其他系列未接入；热词行说明以即时热词发送；云端引擎隐藏语言与编造过滤行（语言由云端自动检测、过滤不在侧车做）；FIELDS 不再包含 Key 字段。 |
| `tests/qwen-asr.test.mjs`（新增） | 7 项：请求形状与热词、工作空间地址与 OpenAI 响应兼容、热词清洗/上限、https 与缺 key 不发请求、凭据库优先级与旧值兜底、凭据库写入/清除/空值拒绝、坏音频/HTTP 错误/空结果/坏 JSON。 |
| `tests/qwen-asr-wiring.test.mjs`（新增） | 5 项结构接线：双端 deferred、授权+时效+热词、凭据库路由与状态字段、设置页字段、传输约束。 |
| `audio/test_qwen_cloud_asr.py`（新增） | deferred 引擎只切句不上传、模型名回显、`create_backend` 拒绝。 |
| `tests/game-config.test.mjs` | 新增状态回环：默认地址/「API Key 未配置」/模型、渲染行含「语音转写：千问云 ASR…热词 N 个（即时热词）」；旧版明文只报来源、不出现值；DSH 凭据库中的 Key 报「已存 DSH 凭据库」；新增 `/qwen-key` 路由测试（save 调 `credentials.set`、清除旧明文、不回显 key；clear 调 `credentials.unset`；短 Key 400）。 |
| `client/client.test.mjs` | 新增渲染断言：选项、三行字段、热词行保留、语言行隐藏、地址默认值。 |
| `docs/CONFIGURATION.zh-CN.md`、`README.md` | §5.5.4 与配置表补千问云口径；README 隐私段落补「授权通道的短语音发往千问AI平台」。 |

## 授权与隐私

- 与 `deepseek-asr` 完全同一套逐通道授权：只有 `audioChannels` 里 `enabled` 且 `allowCloud` 的通道、且分段属于本次盯屏（`activeSince` + 12 秒时效）才会发放到千问AI平台；未授权通道的分段只推进游标，不上传。
- 保存云端引擎不会立即上传：必须重启盯屏（`cloudAsrEnabledForWatch`），切走云端引擎会 `cloudAsrRevoked`。
- 上传内容只有侧车产出的短 WAV（PCM16 单声道 16 kHz，单段 ≤120 秒，≤8 MiB），不含画面；`X-DashScope-SSE: disable` 走一次性同步返回。
- 密钥：设置页「API Key（千问云）」的保存/清除只走本机回环路由 `/dsh-game-companion/qwen-key`，Host 调 `ctx.credentials.set/unset('DASHSCOPE_API_KEY', …)` 写 **DSH 凭据库**；不写插件配置，页面/日志/状态/侧车都不接触明文（`game_config status` 只报来源）；旧版 `asrQwenCloudApiKey` 明文只作为读取兜底，并在下次保存/清除时被清空；清除后环境变量兜底重新生效。
- 热词随请求发送（`parameters.vocabulary`），默认权重 4；这就是「用热词」的实际收益点。

## 可用模型（与当前协议匹配）

本引擎使用千问AI平台的 DashScope 同步 `multimodal-generation/generation`（base `https://maas.qianwenaiapi.com/api/v1`）+ `parameters.vocabulary`，只匹配 **Qwen-Audio-ASR 非实时同步系列**：

- `qwen-audio-3.1-asr-flash`（默认，推荐；支持即时热词与上下文增强）
- `qwen-audio-3.0-asr-flash`（同接口旧版，支持即时热词）

不匹配（需要另加协议或热词管理，勿直接改模型名）：

- `*-filetrans`（异步提交-轮询）、`*-streaming`（WebSocket/分块）、`*-message`（消息式输入）
- `qwen3-asr-flash`（千问3-ASR-Flash）：平台即时热词支持表未列，热词可能不生效
- Fun-ASR / Fun-ASR-Flash：独立 HTTP API
- Paraformer：独立 API，且热词走预编译词表（`vocabulary_id`）

> 平台更正：玩家实际使用 **千问AI平台 platform.qianwenai.com**，默认 base 因此是 `https://maas.qianwenaiapi.com/api/v1`（不是阿里云百炼的 `https://dashscope.aliyuncs.com/api/v1`）。两者请求/响应格式相近，代码保留旧 DashScope 响应兼容；如果以后换回百炼，把 `API 地址（千问云）` 改成百炼的 base 即可。旧版本保存的默认旧地址会自动按新默认处理，避免把千问AI平台的 Key 发到旧网关。

## 密钥存储（DSH 凭据库）

- 引用名 `DASHSCOPE_API_KEY`。页面「API Key（千问云）」→ 点「保存到 DSH 凭据库」时 POST 本机回环路由 `/dsh-game-companion/qwen-key`（`{action:'save', key}`），Host 调 `ctx.credentials.set('DASHSCOPE_API_KEY', key)`；「清除已保存 Key」→ `ctx.credentials.unset(...)`。Key 不经过 configEditor，也不出现在插件配置草稿里。
- 路由只接受 loopback + POST；Key 长度 8–512、不含空白/控制字符；响应只有 `ok/configured/source/plaintextCleared`，不含 Key 本体。
- `game_config status` 只报 `asrQwenCloudKeySet / KeyStored / KeySource / KeyRef / KeyWritable`；`current()` 不再携带任何 Key 值。旧配置键 `asrQwenCloudApiKey` 仅作为读取兜底，并会在插件启动时迁移进凭据库、或在下一次保存/清除时被清空。
- 解析顺序：DSH 凭据库中的存储值（`source: 'file'`）→ 旧版插件配置明文 → 环境变量/`.env`/DSH 凭据回退。清除后环境变量兜底会重新生效。

## 测试与验证

- `node --test --test-isolation=none tests/qwen-asr.test.mjs`：7/7。
- `node --test --test-isolation=none tests/qwen-asr-wiring.test.mjs`：5/5。
- `node --test --test-isolation=none tests/game-config.test.mjs`：20/20（含千问云回环与凭据路由）。
- `node --test --test-isolation=none tests/deepseek-asr.test.mjs`：4/4（重构后行为不变）。
- `node client/client.test.mjs`：全流程通过（含千问云渲染、Key 清除写入空值断言）。
- `audio/test_qwen_cloud_asr.py`、`audio/test_deepseek_asr.py`：通过（deferred 只切句、不加载后端）。
- 逐文件全量 JS：见本轮结果（仅既有 `wgc-agent` spawn EPERM 环境基线）。
- 未实测：真实千问AI平台账号的鉴权/计费/延迟、热词命中率；需要玩家在设置页填 API Key（或提供 `DASHSCOPE_API_KEY`）后按同一批游戏语音对照。

## 回滚

把 `asrEngine` 切回任意本地引擎（或关掉语音转写）即可：侧车不再进入 deferred 云端路径，Host 不再上传，`cloudAsrRevoked` 会阻止旧会话继续提交。新增的三个配置键只在 `qwen-cloud` 被选中时读取。
