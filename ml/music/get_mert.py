"""钉版本下载 MERT-v1-95M 权重，并记录来源、大小与 sha256。

为什么单独一个脚本：计划里明确要求「不把远程模型代码作为运行时自动更新依赖」。
这里把模型仓固定到一个 commit，只取推理必需的文件，权重留在 Hugging Face
缓存目录。产出的 ml/music/weights.json 记录本机快照路径，供侧车和离线评测读取。

下载顺序：直连 huggingface.co 失败后，再用 https://hf-mirror.com 重试一次。
两次都失败就如实报错退出，不静默降级成一个「看起来装好了」的空目录。

用法（模型相关一律用 ml/venv 的解释器）：
    ml\venv\Scripts\python.exe ml\music\get_mert.py
    ml\venv\Scripts\python.exe ml\music\get_mert.py --mirror-only
"""

import argparse
import hashlib
import json
import os
import sys
import time

REPO = "m-a-p/MERT-v1-95M"
# 2026-12-11 查询到的 main commit；钉死，不跟随上游更新。
REVISION = "12af15fef9d0ac838c3f475bfbbf26d2060dd4f5"
DIRECT_ENDPOINT = "https://huggingface.co"
MIRROR_ENDPOINT = "https://hf-mirror.com"
# fairseq 权重与本任务无关（transformers 不读它），不下载。
ALLOW = [
    "config.json",
    "configuration_MERT.py",
    "modeling_MERT.py",
    "preprocessor_config.json",
    "pytorch_model.bin",
]
WEIGHTS_FILE = "pytorch_model.bin"
HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST = os.path.join(HERE, "weights.json")


def sha256_of(path, chunk=1 << 20):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            block = handle.read(chunk)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def download(endpoint):
    """只在调用时设置 HF_ENDPOINT 再导入 huggingface_hub（它在导入时读环境变量）。"""
    os.environ["HF_ENDPOINT"] = endpoint
    from huggingface_hub import snapshot_download

    return snapshot_download(repo_id=REPO, revision=REVISION, allow_patterns=ALLOW)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mirror-only", action="store_true", help="跳过直连，直接用 hf-mirror.com")
    parser.add_argument("--out", default=MANIFEST, help="manifest output path")
    args = parser.parse_args()

    attempts = [MIRROR_ENDPOINT] if args.mirror_only else [DIRECT_ENDPOINT, MIRROR_ENDPOINT]
    errors = []
    root = ""
    endpoint = ""
    for candidate in attempts:
        started = time.time()
        try:
            root = download(candidate)
            endpoint = candidate
            print("[mert] snapshot ready from %s in %.1fs: %s"
                  % (candidate, time.time() - started, root), flush=True)
            break
        except Exception as error:  # noqa: BLE001 - 换镜像重试，最终如实报错
            errors.append("%s -> %s: %s" % (candidate, type(error).__name__, str(error)[:300]))
            print("[mert] download failed: %s" % errors[-1], flush=True)
    if not root:
        print("[mert] no endpoint worked; nothing was installed.", file=sys.stderr)
        for line in errors:
            print("  " + line, file=sys.stderr)
        return 1

    files = []
    for name in ALLOW:
        path = os.path.join(root, name)
        if not os.path.exists(path):
            print("[mert] missing expected file after download: %s" % name, file=sys.stderr)
            return 1
        files.append({
            "name": name,
            "size": os.path.getsize(path),
            "sha256": sha256_of(path),
        })
    weights = next(item for item in files if item["name"] == WEIGHTS_FILE)
    manifest = {
        "repo": REPO,
        "revision": REVISION,
        "endpoint": endpoint,
        "downloadedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "snapshotDir": root,
        "weights": WEIGHTS_FILE,
        "modelHash": "sha256:" + weights["sha256"],
        "weightsBytes": weights["size"],
        "files": files,
        "attempts": errors,
        "note": "权重在本机 HF 缓存目录，不在仓库内；提交的只有这份 manifest。",
    }
    with open(args.out, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print("[mert] modelHash %s (%d bytes) -> %s"
          % (manifest["modelHash"], weights["size"], args.out), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
