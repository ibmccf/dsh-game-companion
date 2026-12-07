#!/usr/bin/env python3
"""
Smoke test for embed/service.py that needs no model weights and no network.

What it proves
--------------
- the service starts even when no weights (and possibly no onnxruntime,
  tokenizers or numpy) are installed
- GET /health answers 200 with model:null and dim:0
- GET /info still reports startup time, paths and version fields
- POST /embed answers 503 {"error": "no-model"}
- the process is still alive between requests, i.e. a missing model is a
  supported state rather than a crash

How it isolates itself
----------------------
The service discovers weights relative to the directory of service.py, so this
test copies service.py into a fresh temporary directory with no models/ folder
and runs that copy with EMBED_MODEL_DIR removed. A real embed/models directory
in the repository can therefore neither satisfy nor break this test.

Run
---
    python embed/test_service.py

Standard library only. Exit code 0 means every check passed.
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "service.py")
STARTUP_TIMEOUT_SEC = 20.0
REQUEST_TIMEOUT_SEC = 5.0


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def free_port():
    """Ask the OS for a loopback port, then release it for the child."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]
    finally:
        sock.close()


def request_json(url, method="GET", payload=None, timeout=REQUEST_TIMEOUT_SEC):
    """HTTP request that returns JSON error bodies instead of raising."""
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["content-type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace")
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = {"raw": body}
        return error.code, parsed


def read_log(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return handle.read().strip() or "(empty log)"
    except OSError:
        return "(no log)"


def wait_for_health(base_url, process, log_path):
    """Poll /health until the child answers or startup times out."""
    deadline = time.time() + STARTUP_TIMEOUT_SEC
    last_error = "no answer"
    while time.time() < deadline:
        if process.poll() is not None:
            raise AssertionError(
                "service exited before /health answered (code "
                + str(process.returncode) + "); log:\n" + read_log(log_path)
            )
        try:
            status, body = request_json(base_url + "/health", timeout=2.0)
        except (urllib.error.URLError, OSError, ValueError) as error:
            last_error = str(error)
            time.sleep(0.2)
            continue
        if status == 200:
            return body
        last_error = "HTTP " + str(status)
        time.sleep(0.2)
    raise AssertionError(
        "service did not answer /health within "
        + str(STARTUP_TIMEOUT_SEC) + "s (" + last_error + "); log:\n" + read_log(log_path)
    )


def main():
    if not os.path.isfile(SOURCE):
        print("FAIL: cannot find service.py at " + SOURCE)
        return 1
    port = free_port()
    base_url = "http://127.0.0.1:" + str(port)
    failure = None
    log_text = "(no log)"
    with tempfile.TemporaryDirectory(prefix="embed-smoke-") as temp_dir:
        service_copy = os.path.join(temp_dir, "service.py")
        shutil.copyfile(SOURCE, service_copy)
        log_path = os.path.join(temp_dir, "service.log")
        environment = dict(os.environ)
        environment.pop("EMBED_MODEL_DIR", None)
        environment["PYTHONIOENCODING"] = "utf-8"
        with open(log_path, "wb") as log_handle:
            process = subprocess.Popen(
                [sys.executable, service_copy, "--port", str(port)],
                cwd=temp_dir,
                env=environment,
                stdout=log_handle,
                stderr=subprocess.STDOUT,
            )
        try:
            health = wait_for_health(base_url, process, log_path)
            check(health.get("ok") is True, "health.ok should be true, got: " + repr(health))
            check(health.get("model") is None, "health.model should be null, got: " + repr(health.get("model")))
            check(health.get("dim") == 0, "health.dim should be 0, got: " + repr(health.get("dim")))

            status, info = request_json(base_url + "/info")
            check(status == 200, "/info status should be 200, got: " + str(status))
            check(isinstance(info.get("version"), str) and info["version"], "/info.version is missing")
            check(isinstance(info.get("startedAt"), str) and info["startedAt"], "/info.startedAt is missing")
            check("modelPath" in info, "/info.modelPath is missing")
            check(
                isinstance(info.get("loadError"), str) and info["loadError"],
                "/info.loadError should explain the missing model",
            )

            status, embed = request_json(base_url + "/embed", method="POST", payload={"texts": ["hello"]})
            check(status == 503, "/embed without a model should answer 503, got: " + str(status))
            check(embed.get("error") == "no-model", "/embed error should be no-model, got: " + repr(embed))
            check(process.poll() is None, "service process exited during the smoke test")

            print("PASS /health  -> " + json.dumps(health, ensure_ascii=True, sort_keys=True))
            print("PASS /info    -> version=" + str(info.get("version"))
                  + " startedAt=" + str(info.get("startedAt")))
            print("PASS /embed   -> HTTP 503 " + json.dumps(embed, ensure_ascii=True, sort_keys=True))
            print("PASS process still running (missing model is a supported state)")
        except Exception as exc:
            failure = exc
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
            log_text = read_log(log_path)
    if failure is not None:
        print("FAIL: " + str(failure))
        print("--- service log ---")
        print(log_text)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
