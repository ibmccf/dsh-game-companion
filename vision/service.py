#!/usr/bin/env python3
"""
Small VLM sidecar for the watch companion - skeleton only.

Weights are user-provided: the path to the model comes in through the
VISION_MODEL environment variable (V-I-S-I-O-N). An early draft of this batch
misspelled it VISON_MODEL; that spelling is a typo and is not read, so only
VISION_MODEL works. Nothing is downloaded here, ever, and the service never
calls out to the network.

Why a separate process: the plugin is installed as a link: bundle, so pnpm does
not install its npm dependencies, and a local vision runtime is a Python affair.
The Node side only needs a tiny loopback HTTP contract:

  GET  /health
       -> {"ok": true, "model": "<path>" | null}

  POST /caption   {"image": "<local path>", "mime": "image/png",
                   "prompt": "<question>", "maxTokens": 120}
       -> 503 {"ok": false, "reason": "no-model"} when nothing is configured
       -> 501 {"ok": false, "reason": "not-implemented"} once a model exists

Inference is deliberately not implemented in this batch. Only the switch, the
gate, the request shape and the degradation path are fixed here; a configured
model is reported honestly in /health and still answers 501, so the Node side
can wire the gate without waiting for weights. Only 127.0.0.1 is bound, and
nothing outside the standard library is imported.
"""

import argparse
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8768
MAX_BODY = 1_000_000
MODEL_ENV = "VISION_MODEL"


def resolve_model():
    """Path to the user-supplied weights, or None when there is nothing to load.

    A path that does not exist is treated exactly like an empty one: a
    half-configured model must never turn into a hang, a retry storm or a guess.
    The skeleton can only prove that the path exists; whether it holds usable
    weights is the inference implementation's business.
    """
    raw = os.environ.get(MODEL_ENV, "").strip()
    if not raw:
        return None
    try:
        return raw if os.path.exists(raw) else None
    except OSError:
        return None


class Handler(BaseHTTPRequestHandler):
    """Two endpoints, JSON in and JSON out; every failure names a reason."""

    model = None

    def log_message(self, fmt, *args):
        # The plugin polls /health, and one line per poll would drown the log the
        # player actually reads, so ordinary requests stay silent.
        pass

    def log_error(self, fmt, *args):
        # A handler error is rare and worth one line: without it, a broken
        # request would look exactly like a model that is merely slow.
        sys.stderr.write("[vision] " + (fmt % args) + "\n")

    def _json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/health":
            # ok is true even without a model: the service is healthy, it simply
            # has nothing to look with, and model:null is what tells the caller so.
            self._json(200, {"ok": True, "model": Handler.model})
            return
        self._json(404, {"ok": False, "reason": "unknown-path"})

    def do_POST(self):
        if self.path.split("?", 1)[0] != "/caption":
            self._json(404, {"ok": False, "reason": "unknown-path"})
            return
        if not Handler.model:
            # Answer before reading the body: "there is no model" is true whatever
            # the caller sent, and it is the one answer worth logging. HTTP/1.0
            # closes the connection, so the unread body cannot poison keep-alive.
            self._json(503, {"ok": False, "reason": "no-model"})
            return
        try:
            length = int(self.headers.get("content-length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._json(400, {"ok": False, "reason": "bad-body"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self._json(400, {"ok": False, "reason": "bad-json"})
            return
        if (not isinstance(payload, dict)
                or not isinstance(payload.get("image"), str)
                or not payload.get("image").strip()
                or not isinstance(payload.get("prompt"), str)):
            self._json(400, {"ok": False, "reason": "bad-request"})
            return
        self._json(501, {"ok": False, "reason": "not-implemented"})


def main():
    parser = argparse.ArgumentParser(description="small VLM sidecar for the watch companion")
    parser.add_argument("--host", default=HOST)
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()

    # A weight path can carry characters the console codec cannot print, and a
    # startup line must never be able to kill the server.
    try:
        sys.stdout.reconfigure(errors="replace")
    except (AttributeError, OSError):
        pass

    Handler.model = resolve_model()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    if Handler.model:
        print("[vision] model configured at " + Handler.model + " (inference not implemented yet)", flush=True)
    else:
        print("[vision] no model configured (" + MODEL_ENV + " unset or its path is missing); /caption answers 503", flush=True)
    print("[vision] listening on http://" + args.host + ":" + str(args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
