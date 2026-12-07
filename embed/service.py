#!/usr/bin/env python3
"""
Embedding sidecar for semantic memory (M2) - optional and fail-open.

What it is
----------
A tiny loopback HTTP service that turns text into L2-normalized vectors with an
ONNX sentence-embedding model. The plugin uses the vectors for semantic
de-duplication and recall. The sidecar is a capability upgrade, never a
dependency: if it cannot load a model, the rest of the plugin keeps working.

Endpoints
---------
GET /health
    -> 200 {"ok": true, "model": "<name>" | null, "dim": 512 | 0}
GET /info
    -> 200 {"ok": true, "version": ..., "startedAt": ..., "modelPath": ...,
            "loadError": ..., ...}
POST /embed
    {"texts": ["...", ...]}
    -> 200 {"vectors": [[...], ...], "dim": 512, "model": "<name>"}
    -> 503 {"error": "no-model"}
    -> 400 for bad-json / bad-request / bad-body / too-many-texts

Model discovery order
---------------------
1. EMBED_MODEL_DIR environment variable
2. <this directory>/models/bge-small-zh-v1.5-int8
3. any <this directory>/models/<name> directory containing model.onnx

A model directory needs an ONNX file (model.onnx, model_quantized.onnx,
model_int8.onnx or model_fp16.onnx) and tokenizer.json. Nothing is downloaded
here, ever. Missing onnxruntime/tokenizers/numpy, missing weights or a broken
model all leave the service running with model:null, which is exactly the
fail-open signal the plugin expects.

The source is ASCII-only on purpose: the plugin runs on Windows consoles that
may use cp936, and an unprintable path in an error line must never be able to
turn a missing model into a crashed sidecar.

Usage
-----
    python embed/service.py [--port 8769] [--host 127.0.0.1]

Only the standard library is imported at startup; onnxruntime, tokenizers and
numpy are imported only when a model directory was found.
"""

import argparse
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8769
SERVICE_VERSION = "0.1.0"
MODEL_ENV = "EMBED_MODEL_DIR"
SERVICE_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(SERVICE_DIR, "models")
PREFERRED_MODEL_DIR = os.path.join(MODELS_DIR, "bge-small-zh-v1.5-int8")
ONNX_FILE_NAMES = ("model.onnx", "model_quantized.onnx", "model_int8.onnx", "model_fp16.onnx")
TARGET_DIM = 512
MAX_TEXT_CHARS = 512
MAX_TOKENS = 512
MAX_TEXTS = 256
MAX_BODY = 4 * 1024 * 1024
BATCH_SIZE = 16


def _describe(exc):
    """One ASCII-ish line for a log or JSON field, never a bare traceback."""
    text = str(exc)
    if not text:
        text = exc.__class__.__name__
    return exc.__class__.__name__ + ": " + text


def _safe_stdio():
    """Never let an unprintable path kill the process on a cp936 console."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, OSError, ValueError):
            pass


def _log(message):
    try:
        sys.stderr.write("[embed] " + message + "\n")
        sys.stderr.flush()
    except (OSError, ValueError):
        pass


def _iso(timestamp):
    if not timestamp:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(timestamp))


def _pick_onnx(directory):
    """First known ONNX file name, else the only *.onnx in the directory."""
    for name in ONNX_FILE_NAMES:
        path = os.path.join(directory, name)
        if os.path.isfile(path):
            return path
    try:
        names = sorted(name for name in os.listdir(directory) if name.lower().endswith(".onnx"))
    except OSError:
        return None
    if len(names) == 1:
        return os.path.join(directory, names[0])
    return None


def _model_candidates():
    """(source, directory) pairs in the documented discovery order."""
    candidates = []
    env_dir = os.environ.get(MODEL_ENV, "").strip().strip('"')
    if env_dir:
        candidates.append(("env", env_dir))
    candidates.append(("default", PREFERRED_MODEL_DIR))
    try:
        names = sorted(os.listdir(MODELS_DIR))
    except OSError:
        names = []
    for name in names:
        directory = os.path.join(MODELS_DIR, name)
        if os.path.isdir(directory) and os.path.isfile(os.path.join(directory, "model.onnx")):
            candidates.append(("wildcard", directory))
    return candidates


def discover_model():
    """Return (found-or-None, tried descriptions).

    A model directory is usable only when it has both an ONNX file and
    tokenizer.json. Half a download is treated as no model, not as an error
    that stops the service.
    """
    found = None
    tried = []
    seen = set()
    for source, directory in _model_candidates():
        try:
            key = os.path.normcase(os.path.abspath(directory))
        except OSError:
            key = directory
        if key in seen:
            continue
        seen.add(key)
        onnx_path = _pick_onnx(directory)
        if onnx_path is None:
            tried.append(directory + " (no onnx file)")
            continue
        tokenizer_path = os.path.join(directory, "tokenizer.json")
        if not os.path.isfile(tokenizer_path):
            tried.append(directory + " (no tokenizer.json)")
            continue
        found = {
            "source": source,
            "dir": os.path.abspath(directory),
            "onnx": os.path.abspath(onnx_path),
            "tokenizer": os.path.abspath(tokenizer_path),
        }
        break
    return found, tried


def _import_dependencies():
    """Import the optional runtime stack, naming the first missing piece."""
    try:
        import numpy
    except Exception as exc:  # pragma: no cover - depends on the machine
        raise RuntimeError("numpy is not installed (" + _describe(exc) + ")")
    try:
        import onnxruntime
    except Exception as exc:  # pragma: no cover
        raise RuntimeError("onnxruntime is not installed (" + _describe(exc) + ")")
    try:
        import tokenizers
    except Exception as exc:  # pragma: no cover
        raise RuntimeError("tokenizers is not installed (" + _describe(exc) + ")")
    return numpy, onnxruntime, tokenizers


class Embedder:
    """One loaded ONNX session plus its tokenizer; read-only after construction."""

    def __init__(self, numpy_module, onnxruntime_module, tokenizers_module, found):
        self.np = numpy_module
        self.ort = onnxruntime_module
        self.tokenizers_module = tokenizers_module
        self.model_dir = found["dir"]
        self.onnx_path = found["onnx"]
        self.source = found["source"]

        self.tokenizer = tokenizers_module.Tokenizer.from_file(found["tokenizer"])
        self.tokenizer.enable_truncation(max_length=MAX_TOKENS)
        try:
            self.tokenizer.no_padding()
        except AttributeError:
            pass

        options = self.ort.SessionOptions()
        options.graph_optimization_level = self.ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = self.ort.InferenceSession(
            found["onnx"],
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )

        self.input_names = [item.name for item in self.session.get_inputs()]
        self.output_names = [item.name for item in self.session.get_outputs()]
        self.output_index = 0
        for index, name in enumerate(self.output_names):
            if "last_hidden_state" in name:
                self.output_index = index
                break
        self.dim = self._read_dim()
        self.versions = {
            "onnxruntime": str(getattr(self.ort, "__version__", "")),
            "tokenizers": str(getattr(self.tokenizers_module, "__version__", "")),
            "numpy": str(getattr(self.np, "__version__", "")),
        }

    def _read_dim(self):
        """Declared hidden size when the graph fixes it, else the target size."""
        try:
            shape = self.session.get_outputs()[self.output_index].shape
        except (IndexError, AttributeError):
            return TARGET_DIM
        if isinstance(shape, (list, tuple)) and len(shape) >= 2:
            last = shape[-1]
            if isinstance(last, int) and last > 0:
                return last
        return TARGET_DIM

    def _encode_one(self, text):
        encoding = self.tokenizer.encode(text)
        ids = list(encoding.ids)[:MAX_TOKENS]
        mask = list(encoding.attention_mask)[:MAX_TOKENS]
        types = list(encoding.type_ids)[:MAX_TOKENS]
        if not ids:
            ids = [0]
            mask = [1]
            types = [0]
        return ids, mask, types

    def _embed_batch(self, texts):
        np = self.np
        encodings = [self._encode_one(text) for text in texts]
        length = max(len(item[0]) for item in encodings) if encodings else 1
        length = max(1, length)
        input_ids = np.zeros((len(encodings), length), dtype=np.int64)
        attention = np.zeros((len(encodings), length), dtype=np.int64)
        type_ids = np.zeros((len(encodings), length), dtype=np.int64)
        for row, (ids, mask, types) in enumerate(encodings):
            count = min(len(ids), length)
            input_ids[row, :count] = ids[:count]
            attention[row, :count] = mask[:count]
            type_ids[row, :count] = types[:count]

        available = {
            "input_ids": input_ids,
            "attention_mask": attention,
            "token_type_ids": type_ids,
        }
        feeds = {}
        for name in self.input_names:
            if name not in available:
                raise RuntimeError("unsupported model input: " + name)
            feeds[name] = available[name]

        outputs = self.session.run([self.output_names[self.output_index]], feeds)
        hidden = np.asarray(outputs[0])
        if hidden.ndim == 3:
            pooled = hidden[:, 0, :]
        elif hidden.ndim == 2:
            pooled = hidden
        else:
            raise RuntimeError("unexpected embedding output rank " + str(hidden.ndim))

        pooled = pooled.astype(np.float32, copy=False)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        norms = np.where(norms == 0.0, 1.0, norms)
        normalized = np.round(pooled / norms, 6)
        if normalized.shape[1] != self.dim:
            self.dim = int(normalized.shape[1])
        return normalized.tolist()

    def embed(self, texts):
        if not texts:
            return []
        vectors = []
        for start in range(0, len(texts), BATCH_SIZE):
            vectors.extend(self._embed_batch(texts[start:start + BATCH_SIZE]))
        return vectors


def load_embedder():
    """Load the discovered model or explain why the service runs without one."""
    found, tried = discover_model()
    if found is None:
        detail = "no model found"
        if tried:
            detail += " (tried: " + "; ".join(tried) + ")"
        return None, detail, None
    try:
        numpy_module, onnxruntime_module, tokenizers_module = _import_dependencies()
    except RuntimeError as exc:
        return None, str(exc) + " [model: " + found["dir"] + "]", found
    try:
        embedder = Embedder(numpy_module, onnxruntime_module, tokenizers_module, found)
    except Exception as exc:
        return None, "model load failed: " + _describe(exc) + " [model: " + found["onnx"] + "]", found
    return embedder, "", found


class Handler(BaseHTTPRequestHandler):
    """Three endpoints, JSON in and JSON out; every failure names a reason."""

    server_version = "embed-sidecar/" + SERVICE_VERSION
    protocol_version = "HTTP/1.0"

    embedder = None
    model_name = None
    model_dir = None
    model_path = None
    model_source = None
    load_error = ""
    started_at = 0.0
    loaded_at = 0.0
    versions = {}
    lock = threading.Lock()

    def log_message(self, fmt, *args):
        # The plugin polls /health; one line per poll would drown the log.
        pass

    def log_error(self, fmt, *args):
        # Handler errors are rare and worth one line.
        _log("http: " + (fmt % args))

    def _dim(self):
        return self.embedder.dim if self.embedder is not None else 0

    def _json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _info(self):
        now = time.time()
        return {
            "ok": True,
            "version": SERVICE_VERSION,
            "startedAt": _iso(self.started_at),
            "loadedAt": _iso(self.loaded_at),
            "uptimeSec": round(now - self.started_at, 3),
            "model": self.model_name,
            "dim": self._dim(),
            "modelPath": self.model_path,
            "modelDir": self.model_dir,
            "modelSource": self.model_source,
            "loadError": self.load_error or None,
            "python": sys.version.split()[0],
            "onnxruntime": self.versions.get("onnxruntime"),
            "tokenizers": self.versions.get("tokenizers"),
            "numpy": self.versions.get("numpy"),
        }

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            # ok is true even without a model: the service is healthy, it simply
            # has nothing to embed with, and model:null is the fail-open signal.
            self._json(200, {"ok": True, "model": self.model_name, "dim": self._dim()})
            return
        if path == "/info":
            self._json(200, self._info())
            return
        self._json(404, {"error": "unknown-path"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/embed":
            self._json(404, {"error": "unknown-path"})
            return
        if self.embedder is None:
            # Answer before reading the body: "there is no model" is true
            # whatever the caller sent. HTTP/1.0 closes the connection, so the
            # unread body cannot poison keep-alive.
            self._json(503, {"error": "no-model"})
            return
        try:
            length = int(self.headers.get("content-length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._json(400, {"error": "bad-body"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self._json(400, {"error": "bad-json"})
            return
        if not isinstance(payload, dict) or not isinstance(payload.get("texts"), list):
            self._json(400, {"error": "bad-request"})
            return
        texts = payload["texts"]
        if len(texts) > MAX_TEXTS:
            self._json(400, {"error": "too-many-texts"})
            return
        for text in texts:
            if not isinstance(text, str):
                self._json(400, {"error": "bad-request"})
                return
        clipped = [text[:MAX_TEXT_CHARS] for text in texts]
        try:
            with self.lock:
                vectors = self.embedder.embed(clipped)
        except Exception as exc:
            _log("inference failed: " + _describe(exc))
            self._json(500, {"error": "inference-failed"})
            return
        self._json(200, {
            "vectors": vectors,
            "dim": self.embedder.dim,
            "model": self.model_name,
        })


def main():
    parser = argparse.ArgumentParser(description="small embedding sidecar for the watch companion")
    parser.add_argument("--host", default=HOST)
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()

    _safe_stdio()
    Handler.started_at = time.time()
    embedder, error, found = load_embedder()
    Handler.embedder = embedder
    Handler.load_error = error
    if found is not None:
        Handler.model_dir = found["dir"]
        Handler.model_path = found["onnx"]
        Handler.model_source = found["source"]
    if embedder is not None:
        Handler.model_name = os.path.basename(embedder.model_dir.rstrip("\\/")) or embedder.model_dir
        Handler.versions = embedder.versions
        Handler.loaded_at = time.time()
        _log("model " + Handler.model_name + " loaded from " + embedder.onnx_path + " (dim " + str(embedder.dim) + ")")
    else:
        _log("no usable model: " + error)
        _log("serving with model:null; /embed answers 503 and the plugin stays fail-open")

    try:
        server = ThreadingHTTPServer((args.host, args.port), Handler)
    except OSError as exc:
        _log("cannot listen on " + args.host + ":" + str(args.port) + ": " + _describe(exc))
        return 2
    print("[embed] listening on http://" + args.host + ":" + str(args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
