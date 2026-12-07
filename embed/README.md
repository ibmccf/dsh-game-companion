# embed sidecar

语义去重与召回用的嵌入服务。**仓库不带权重**，没有模型时服务照常启动并报
`model:null`，插件据此关闭功能（fail-open），主链路不受影响。

## 1. 模型放哪

两种方式，任选其一：

```
embed/models/bge-small-zh-v1.5-int8/model.onnx
embed/models/bge-small-zh-v1.5-int8/tokenizer.json
```

或者任意目录，起服务时用 `--model <dir>` 指过去（也认环境变量 `EMBED_MODEL_DIR`）。
文件候选名：`model.onnx` / `model_quantized.onnx` / `model_int8.onnx` / `model_fp16.onnx`。

下载（需要网络）：

```powershell
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1
# 官方站不可达时
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1 -Mirror
```

bge-small-zh-v1.5 的代码与权重均为 MIT 许可。模型不随本仓库分发。

## 2. 依赖

```powershell
pip install -r embed/requirements.txt
```

缺 `onnxruntime` / `tokenizers` / `numpy` 时服务仍会启动，只是 `/health` 报 `model:null`。

## 3. 启动与自检

```powershell
python embed/service.py --port 8769
curl http://127.0.0.1:8769/health   # {"ok":true,"model":null,"dim":0} 表示无模型但服务正常
curl http://127.0.0.1:8769/info     # 载入路径、依赖版本、启动时间
python embed/test_service.py        # 无权重时的降级冒烟
```

接口：

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/health` | `{ok, model, dim}`，无模型时 `model:null, dim:0` |
| GET | `/info` | 版本、启动时间、模型路径与来源、依赖版本 |
| POST | `/embed` | `{vectors, dim, model}`；无模型时 503 `{"error":"no-model"}` |

## 4. 与插件的关系

插件侧的 `lib/embed-client.js` 负责超时（默认 300ms）、连续 3 次失败熔断 60 秒与
LRU 缓存；`index.js` 只有在 `semanticEnabled=true` 时才启动本服务。
