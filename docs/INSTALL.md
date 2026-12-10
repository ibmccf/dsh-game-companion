# 安装说明

插件本体是纯 JS，不需要构建；只有 **OCR** 和 **语音转写** 两个可选功能各自需要一个 Python sidecar。
两个 sidecar 都是按需起停的常驻进程，**不装也能用**——只是没有了屏幕文字识别和语音转写，
`game_look` / `game_watch` 的截图、帧、事件流依然工作。

## 环境要求

| 项 | 要求 | 说明 |
|---|---|---|
| 系统 | Windows 10/11 x64 | 截图走 koffi + GDI BitBlt，只用 Windows |
| Node | ≥ 20 | 插件以 ESM 加载 |
| Python | 3.9 x64 | 两个 sidecar 的 venv 都用它；3.10+ 没测过 |
| GPU | 可选 | 有 NVIDIA 显卡时可让 faster-whisper 跑 CUDA，否则 CPU |
| DSH 语音输入 bundle | 仅 `asrEngine: dsh-speech` 需要 | 官方实验插件 `@deepseek-ai/dsh-experimental-voice-input-bundle`；启用并下完约 239 MB 模型后，这一档不需要 Python/GPU |

## 运行时目录约定

代码里写死了这几个相对位置（相对于插件目录），缺文件会直接报错：

| 路径 | 用途 | 缺失时的报错 |
|---|---|---|
| `ocr/venv/Scripts/python.exe` | RapidOCR + 音频采集 sidecar | `RapidOCR venv is missing` |
| `asr/venv/Scripts/python.exe` | faster-whisper sidecar（+ 听觉标签) | `audio sidecar venv is missing` |
| `asr/models/faster-whisper-large-v3-turbo/` | 本地模型 | 首次请求时加载失败 |
| `asr/models/sherpa-onnx-sense-voice-…/` | 情绪 + 声学事件（可选） | 只是没有情绪标签 |
| `asr/models/sherpa-onnx-ced-mini-audio-tagging-…/` | 声音事件（可选） | 只是没有「响声」 |
| `asr/models/silero_vad_v4.onnx` | 人声判定（可选） | 退回能量阈值 |

这几个目录都在 `.gitignore` 里，需要每台机器自己装。

## 1. OCR / 音频 sidecar

```powershell
cd <插件目录>
python -m venv ocr/venv
ocr\venv\Scripts\python.exe -m pip install -U pip
ocr\venv\Scripts\python.exe -m pip install -r docs/requirements-ocr.txt
```

`rapidocr` 提供屏幕文字识别，`pyaudiowpatch` 提供 WASAPI 回环录音（录游戏声音）。
检自检：

```powershell
ocr\venv\Scripts\python.exe ocr\test_ocr.py
```

配置页里 `ocrEngine` 选 `rapidocr`（默认端口 8765）。不想装 Python 的话，把 `ocrEngine` 换成
`windows`，走系统自带 OCR，零安装、识别率略低。

### 高精度 OCR（可选）

在插件目录运行以下命令，下载并核对 RapidAI 发布的 PP-OCRv6 Medium ONNX 识别权重（约 77 MB）。下载后推理完全在本机 CPU，不与 ASR 抢显存。

```powershell
ocr\venv\Scripts\python.exe ocr\setup_high_model.py
```

在 **肥鱼实况 → 字幕识别** 选择 **RapidOCR → OCR 识别精度 → 高精度 OCR**，保存并重新开关盯屏。标准档保留原有 Small 检测 + Small 识别；高精度档沿用 Small 检测，仅切换 Medium 识别。加载失败会在环境自检显示，不会悄悄降成标准档。

### Xiaomi-OCR-0（可选，实时字幕）

在目标电脑安装并启动 [Ollama](https://ollama.com/download)（建议 0.35.0 或更新版本），在普通 PowerShell 预下载约 1.8 GB 的[实验 BF16 模型](https://ollama.com/longwayxu/xiaomi-ocr-0:bf16)：

```powershell
ollama pull longwayxu/xiaomi-ocr-0:bf16
```

在 **肥鱼实况 → 画面与字幕 → 字幕识别 → 识别引擎** 选择 **Xiaomi OCR（本机 Ollama）**。插件只连接 `127.0.0.1`，端口默认 `11434`；不自动下载权重，也不往远程服务上传字幕截图。保存后重新开关盯屏；在「环境自检」检查 Ollama 和模型是否可用。推理实际使用 CPU、GPU 或混合卸载由 Ollama 决定，可在推理后用 `ollama ps` 查看。

自动识别用已有的字幕带裁剪，一次只处理一张新图，不积压旧帧；繁忙时可能漏过很短的字幕。尝试从 8 GB 显存的电脑上单独跑起，再测与游戏、CUDA ASR 同时运行的显存和延迟。输出是生成式文本，只作字幕/对话上下文，不自动校正 ASR 或写入线索；解谜区域 OCR 和 HUD 仍用 RapidOCR。[小米 Ollama 兼容说明](https://github.com/xiaomi-research/Xiaomi-OCR-0/blob/main/OLLAMA.md)

## 2. 语音转写 sidecar（faster-whisper）

```powershell
python -m venv asr/venv
asr\venv\Scripts\python.exe -m pip install -U pip
asr\venv\Scripts\python.exe -m pip install -r docs/requirements-asr.txt
```

`docs/requirements-asr.txt` 里那三行 `nvidia-*` 只有上 GPU 才需要，纯 CPU 装的时候可以删掉，
配置里把 `asrDevice` 设成 `cpu`。

### 下载模型

用的是 CTranslate2 格式的 large-v3-turbo，把它放到 `asr/models/faster-whisper-large-v3-turbo/`，
目录里应当有 `model.bin`、`config.json`、`tokenizer.json`、`preprocessor_config.json`、
`vocabulary.json`：

```powershell
pip install huggingface-hub
huggingface-cli download mobiuslabsgmbh/faster-whisper-large-v3-turbo --local-dir asr/models/faster-whisper-large-v3-turbo
```

也可以用任意同格式的小模型，把 `asrModel` 指向那个目录即可。

### 可选：本地 Qwen3-ASR-0.6B

这是一项额外的转写引擎，不替换 Whisper。建议用 Windows x64 CPython 3.12、新建独立环境，不要把 PyTorch 装进 Whisper 的 venv。下面以 CPU 和当前用户的本地应用数据目录为例；仅权重约 1.88 GB，建议目标盘预留至少 6 GB。若要用 CUDA，请按 [PyTorch 安装页](https://pytorch.org/get-started/locally/) 安装与你的驱动匹配的 CUDA 版 PyTorch，替换下面的 CPU 安装命令。

先安装 [Windows x64 CPython 3.12](https://www.python.org/downloads/release/python-31210/)（`py -3.12 --version` 应能找到它），再从普通 PowerShell 在插件目录执行：

```powershell
$root = Join-Path $env:LOCALAPPDATA 'dsh-qwen-asr'
$tmp = New-Item -ItemType Directory -Path "$root\tmp" -Force
$env:TEMP = $tmp.FullName
$env:TMP = $tmp.FullName
py -3.12 -m venv "$root\venv"
$python = "$root\venv\Scripts\python.exe"
& $python -m pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu 'torch==2.8.0+cpu'
& $python -m pip install --no-cache-dir -r docs/requirements-qwen-asr.txt
$env:HF_HOME = "$root\hf-cache"
& "$root\venv\Scripts\hf.exe" download Qwen/Qwen3-ASR-0.6B --local-dir "$root\Qwen3-ASR-0.6B"
```

在 **肥鱼实况 → 语音转写 → 转写引擎** 选择 **本地 Qwen3-ASR-0.6B**，运行设备先选 CPU，填写上面的 Python 可执行文件和模型目录，保存后重新开关盯屏。也可把运行时和模型放到插件内的 `asr/qwen-venv` 和 `asr/models/Qwen3-ASR-0.6B`，此时两个路径可留空。在「自检」或 `game_speech status` 查看模型加载及转写状态。模型预先下载，转写不联网；热词作为提示传入，不输出逐句置信度。

#### 给已安装的 Qwen 启用 NVIDIA CUDA

无需重新下载权重，也无需修改 faster-whisper。以下以支持 CUDA 12.8 的 NVIDIA 驱动为例；Windows CUDA 版 PyTorch 下载约 3.46 GB，安装时还需额外磁盘空间。使用普通 PowerShell：

```powershell
$root = Join-Path $env:LOCALAPPDATA 'dsh-qwen-asr'
$env:TEMP = "$root\tmp"
$env:TMP = $env:TEMP
$python = "$root\venv\Scripts\python.exe"
& $python -m pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cu128 'torch==2.8.0+cu128'
& $python -c "import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0)); print(torch.ones(1, device='cuda').item())"
```

验证成功后，把 **Qwen 运行设备** 改成 **CUDA**，保存并重新开关盯屏。CUDA 版 PyTorch 也可以跑 CPU；如果模型加载时显存不足，关闭占显存的应用重试，或直接把设置改回 CPU，不用重装 PyTorch。

### 听觉标签（可选，推荐）

三个小模型，共约 **215 MB**，都走 `sherpa-onnx`（CPU，自带 onnxruntime），不占显存：

| 模型 | 体积 | 作用 | 放这里 |
|---|---|---|---|
| `sense-voice-…-int8` | 163 MB | 每句的情绪（开心/难过/生气/害怕/惊讶/平静）+ 声学事件（说话/笑声/哭声/BGM）+ 语种 | `asr/models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/` |
| `ced-mini-audio-tagging` | 48 MB | AudioSet 声音事件（敲门/脚步/警报/玻璃碎…） | `asr/models/sherpa-onnx-ced-mini-audio-tagging-2024-04-19/` |
| `silero_vad_v4.onnx` | 1.8 MB | 判断"这是人声吗"，把音乐和音效挡在转写之外 | `asr/models/silero_vad_v4.onnx` |

```powershell
asr\venv\Scripts\python.exe -m pip install sherpa-onnx
# 三个权重从 sherpa-onnx 的 release 拉：
#   .../releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2
#   .../releases/download/asr-models/silero_vad_v4.onnx
#   .../releases/download/audio-tagging-models/sherpa-onnx-ced-mini-audio-tagging-2024-04-19.tar.bz2
```

**注意版本**：`sherpa-onnx` 从 1.12 起改为链接外部 onnxruntime，在 Python 3.9 + 旧 onnxruntime 上
会报 `DLL load failed`；**1.10.46 是自带的**，本机验证可用。装不上时先 `pip install sherpa-onnx==1.10.46`。

三个模型全都**可选**，缺哪个就少哪种能力，绝不会影响转写本身：

| 缺什么 | 表现 |
|---|---|
| SenseVoice | `game_speech status` 显示「情绪打标：不可用」，语音照常转写，只是没有情绪标签 |
| CED | 没有「响声」事件，声学层仍给「低频轰鸣 / 突发音效」这类粗标签 |
| Silero | 自动退回能量阈值（`vad: energy`），并说明原因 |

自检：

```powershell
asr\venv\Scripts\python.exe -m unittest audio.test_tags -v
```

模型类的用例在权重缺失时会 skip，所以新环境跑过也能通过。

## 3. 接进 DSH

在应用里 **插件 → 添加插件** 指向本目录，或者写进 profile 的 patch 层：

```yaml
- insert:
    - id: game-companion
      name: 'dsh-game-companion'
      config:
        captureMode: window
        processName: 'YourGame.exe'
```

装好后左侧栏出现 **盯屏** 开关，开它才会开始采样。

## 4. 自检

```powershell
node --test
```

覆盖事件队列、宠物后端、字幕/语音融合，以及客户端配置表单的渲染。

## 常见问题

- **截图全黑**：游戏是独占全屏，改成无边框窗口。
- **OCR 一直空白**：先跑 `ocr\test_ocr.py`；端口 8765 被占用时在配置里改 `ocrServicePort`。
- **语音识别很慢**：确认 `asrDevice=cuda`、`asrComputeType=int8_float16`；CPU 上 large-v3-turbo 基本不可用，
  换 small 模型或改用 `http-api` 引擎。
- **没有声音可录**：`audioSource` 留空表示系统默认输出设备；WASAPI 回环需要游戏确实在出声。

## 5. 可选：Z3 求解侧车（复杂约束）

Node 自带七类确定性求解器（排列/组合/算术/数列/进制/古典密码/滑块），**不装任何东西**就能用。
只有 `kind='smt'` 的复杂逻辑题需要 Z3：

```powershell
# 任选一个装了 z3 的 Python；端口默认 8767（puzzleSolverPort）
python -m pip install -r requirements-solver.txt
```

插件**懒启动**这个侧车：第一次 `game_puzzle action=solve` 且 Node 解不了时才拉起
`solver/service.py --port 8767`，只绑 `127.0.0.1`。没装 z3 时 `/health` 会回 `z3:false`，
求解器自动降级为 `unavailable`，主链路（陪看、线索、提示）不受影响。
端口被占用时在配置里改 `puzzleSolverPort`（或 `game_config set puzzleSolverPort=…`）。
