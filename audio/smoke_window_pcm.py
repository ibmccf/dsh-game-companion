"""Opt-in Windows sidecar smoke: bind only generated hidden-window tone/quiet fixtures.

Usage: asr\\venv\\Scripts\\python.exe audio/smoke_window_pcm.py path/to/WindowAudioProbe.dll
The generated tone may be audible. No user windows, microphone, remote ASR, or models.
"""

import argparse
import base64
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import wave

from test_channels import call, free_port

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "tools" / "test-window-audio-probe.py"


def tone_worker(marker):
    """Use the native fixture's hidden window and alternate its tone and silence."""
    import importlib.util
    import winsound

    spec = importlib.util.spec_from_file_location("probe_fixture", WORKER)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    play_sound = winsound.PlaySound

    def pulsed(sound, flags):
        play_sound(sound, flags)
        time.sleep(1)

    winsound.PlaySound = pulsed
    fixture.worker(marker, True)


def wait_until(query, description):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        try:
            if result := query():
                return result
        except urllib.error.URLError:
            pass
        time.sleep(0.05)
    raise RuntimeError(f"timed out waiting for {description}")


def stop(process):
    if process.poll() is None:
        process.kill()
    process.wait(timeout=4)


def run(dll):
    import numpy as np

    with tempfile.TemporaryDirectory(prefix="dsh-sidecar-window-") as folder:
        root = Path(folder)
        children = []
        port = free_port()
        base = f"http://127.0.0.1:{port}"

        token = secrets.token_hex(24)

        def request(path, payload=None, headers=None):
            status, result = call(base, path, payload, headers=headers)
            assert status == 200, (path, result)
            return result

        def route():
            return next((row for row in request("/channels")["channels"] if row["channel"] == "game"), {})

        try:
            targets = {}
            for name in ("tone", "quiet"):
                marker = root / f"{name}.ready"
                # Windows virtualenv has a launcher PID which is not the
                # Python worker PID owning the window. Workers are stdlib-only.
                command = ([str(Path(__file__).resolve()), "--tone-worker", str(marker)] if name == "tone"
                           else [str(WORKER), "--worker", str(marker), name])
                child = subprocess.Popen([sys._base_executable, *command])
                children.append(child)
                hwnd = wait_until(lambda: marker.read_text(encoding="ascii").strip() if marker.is_file() else None,
                                  f"{name} fixture window")
                targets[name] = dict(hwnd=hwnd, pid=child.pid, bindingId=f"synthetic-{name}")
            host = subprocess.Popen([sys._base_executable, "-c", "import time; time.sleep(60)"])
            children.append(host)
            service = subprocess.Popen([sys.executable, "-B", str(ROOT / "audio" / "service.py"), "--port", str(port),
                                        "--window-audio-helper", str(dll), "--parent-pid", str(host.pid)],
                                       env=dict(os.environ, FGC_WINDOW_AUDIO_TOKEN=token))
            children.append(service)
            wait_until(lambda: request("/health")["ok"], "sidecar")
            assert request("/asr/start", {"engine": "dsh-speech", "vadEngine": "energy", "channels": ["game"],
                                          "vadHangoverMs": 100})["ok"]

            def bind(name):
                identity = targets[name]
                result, = request("/channels/start", dict(channel="game", source="window", enabled=True, **identity),
                                  headers={"x-fgc-window-audio-token": token})["results"]
                assert result["ok"], result
                assert all(result[key] == value for key, value in identity.items()), result

            def level(floor, ceiling):
                row = request("/level")["level"]
                return row if row and floor <= row["db"] <= ceiling else None

            bind("quiet")
            quiet_db = wait_until(lambda: level(-200, -65), "isolated quiet level while the tone child is playing")["db"]
            assert request("/asr/segments")["segments"] == []
            request("/channels/stop", {"channels": ["game"]})
            bind("tone")
            tone_db = wait_until(lambda: level(-55, 0), "isolated tone level")["db"]
            segment = wait_until(lambda: request("/asr/segments")["segments"], "deferred tone WAV")[0]
            assert all(segment[key] == value for key, value in targets["tone"].items()), segment.keys()
            with wave.open(io.BytesIO(base64.b64decode(segment["wav"])), "rb") as wav:
                assert (wav.getframerate(), wav.getsampwidth(), wav.getnchannels()) == (16000, 2, 1)
                pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
            hz = int(np.count_nonzero((pcm[:-1] < 0) & (pcm[1:] >= 0)) * 16000 / pcm.size)
            assert 380 <= hz <= 500, hz
            assert segment["captureEndMs"] > segment["captureStartMs"]
            children[0].terminate()
            row = wait_until(lambda: (row if (row := route()).get("phase") == "error" else None), "target loss")
            assert "target-exited" in row["lastError"] or "target-window-lost" in row["lastError"], row
            assert request("/events")["events"] == [] and request("/asr/segments")["segments"] == []
            bind("quiet")  # active helper should lose its stdin lease when the Host exits
            stop(host)
            assert service.wait(timeout=5) == 0
            print(json.dumps(dict(quietDb=quiet_db, toneDb=tone_db, toneAsrWavHz=hz, terminal=row["lastError"],
                                  hostExitStopsSidecar=True)))
        finally:
            for child in reversed(children):
                stop(child)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--tone-worker":
        tone_worker(Path(sys.argv[2]))
        sys.exit(0)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dll", type=Path)
    args = parser.parse_args()
    if sys.platform != "win32":
        sys.exit("This smoke test requires Windows.")
    run(args.dll.resolve(strict=True))
