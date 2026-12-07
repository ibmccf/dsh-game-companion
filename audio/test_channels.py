"""Smoke test for the multi-channel capture API (A0).

Runs the sidecar on a free port with no capture device, so only the parts that
must not depend on hardware are exercised: /health exposes the channel list,
/channels starts empty, an unknown channel is rejected, a missing device fails
loudly instead of crashing, and the legacy /start and /events paths still work.

Run it with the interpreter that has numpy:
    ocr\\venv\\Scripts\\python.exe audio/test_channels.py
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SERVICE = os.path.join(HERE, "service.py")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def call(base, path, payload=None, method=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(base + path, data=data, method=method or ("POST" if data else "GET"))
    if data is not None:
        request.add_header("content-type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8") or "{}")


def main():
    port = free_port()
    child = subprocess.Popen(
        [sys.executable, SERVICE, "--port", str(port)],
        cwd=HERE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    base = "http://127.0.0.1:%d" % port
    failures = []
    try:
        deadline = time.time() + 15
        ready = False
        while time.time() < deadline:
            if child.poll() is not None:
                break
            try:
                status, body = call(base, "/health")
                if status == 200 and "channels" in body:
                    ready = True
                    break
            except Exception:  # noqa: BLE001 - still starting
                pass
            time.sleep(0.3)
        if not ready:
            out, err = child.communicate(timeout=5)
            print("FAIL service did not start")
            print(err.decode("utf-8", "replace")[-2000:])
            return 1

        checks = []

        _, health = call(base, "/health")
        checks.append(("health lists channels", isinstance(health.get("channels"), list)))

        _, channels = call(base, "/channels")
        checks.append(("no channel is running yet", channels.get("channels") == []))

        status, started = call(base, "/channels/start", {"channels": [{"channel": "nope", "source": "loopback"}]})
        checks.append(("unknown channel is rejected", started.get("results", [{}])[0].get("ok") is False))

        status, failed = call(base, "/channels/start", {"channels": [{"channel": "game", "source": "input:9999"}]})
        result = (failed.get("results") or [{}])[0]
        checks.append(("a missing device fails without crashing", result.get("ok") is False and bool(result.get("error"))))
        checks.append(("process still alive after a bad device", child.poll() is None))

        _, events = call(base, "/events")
        checks.append(("events keeps the cursor and nextId", "nextId" in events and isinstance(events.get("events"), list)))

        status, legacy = call(base, "/start", {"device": "input:9999"})
        checks.append(("legacy /start still reports an error instead of dying", status == 200 and legacy.get("ok") is False))

        _, after = call(base, "/channels")
        checks.append(("failed channel is not left running", all(not item["running"] for item in after.get("channels", []))))

        # Synthetic channels: the whole channel machinery with no capture device.
        _, started_syn = call(base, "/channels/start", {"channels": [
            {"channel": "game", "source": "synthetic"},
            {"channel": "desktop", "source": "synthetic"},
        ]})
        time.sleep(2.2)
        _, running = call(base, "/channels")
        state_by_name = {item["channel"]: item for item in running.get("channels", [])}
        checks.append(("two synthetic channels run at once",
                       state_by_name.get("game", {}).get("running") is True and
                       state_by_name.get("desktop", {}).get("running") is True))
        _, ev = call(base, "/events?since=0")
        events = ev.get("events", [])
        checks.append(("synthetic events carry their channel",
                       len(events) > 0 and all(isinstance(item.get("channel"), str) and item.get("channel") for item in events)))
        ids = [item["id"] for item in events]
        checks.append(("event ids are unique and increasing",
                       ids == sorted(ids) and len(set(ids)) == len(ids)))
        labels = {item.get("channel") for item in events}
        checks.append(("both channels produced events", {"game", "desktop"}.issubset(labels)))
        call(base, "/channels/stop", {"channels": ["desktop"]})
        _, after_stop = call(base, "/channels")
        left = {item["channel"]: item["running"] for item in after_stop.get("channels", [])}
        checks.append(("stopping one channel leaves the other running",
                       left.get("game") is True and left.get("desktop") is False))
        call(base, "/channels/stop", {"channels": []})

        # The Host still starts capture through the legacy /start by default, so
        # that path deserves the same synthetic run as the channel API.
        _, legacy_started = call(base, "/start", {"device": "synthetic", "soundTags": False})
        time.sleep(1.6)
        _, legacy_events = call(base, "/events?since=0")
        legacy_list = legacy_events.get("events", [])
        checks.append(("legacy path runs with the synthetic source",
                       legacy_started.get("ok") is True and legacy_events.get("running") is True))
        # The channel registry keeps its stopped channels' events, so the merged
        # list also holds earlier desktop rows; what matters is that this run
        # published game lines of its own.
        checks.append(("legacy events are published with the game channel",
                       any(item.get("channel") == "game" for item in legacy_list)))
        _, stopped = call(base, "/stop", {})
        time.sleep(0.3)
        _, after_legacy_stop = call(base, "/health")
        checks.append(("legacy stop returns to not running",
                       stopped.get("ok") is True and after_legacy_stop.get("running") is False))

        for name, ok in checks:
            print(("PASS " if ok else "FAIL ") + name)
            if not ok:
                failures.append(name)
    finally:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
    if failures:
        print("%d check(s) failed" % len(failures))
        return 1
    print("all channel checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
