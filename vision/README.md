# vision/ – 小 VLM 侧车（骨架）

权重由用户自备，路径经环境变量 VISION_MODEL 传入，不下载任何东西。

- 放权重：模型文件或目录放在本机任意位置，把 VISION_MODEL 指向它；路径不存在等同于没配，改完环境变量要重启服务。
- 命名：变量是 VISION_MODEL（V-I-S-I-O-N）；早先说明里的 VISON_MODEL 是笔误，service 只读 VISION_MODEL。
- 开启：插件里打开「小 VLM」开关并填模型名；没填模型名时开关不生效，日志里是 missing-model。
- 降级：没配好时 /health 回 {"ok":true,"model":null}，/caption 回 503 no-model，旁白照旧走 OCR；本版未实现推理，路径配好也只回 501 not-implemented。

启动（127.0.0.1:8768）：

    $env:VISION_MODEL="C:\models\qwen2.5-vl-3b"; python vision/service.py

接口与请求形状见 service.py 顶部。
