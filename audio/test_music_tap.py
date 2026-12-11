"""Windows 冒烟测试：WindowAudioProbe --music-tap 的 48 kHz 立体声二进制流。

它只验证「我们自己那一段」：ready 里的格式、逐 packet 写出的字节、帧对齐、
stdin EOF 退出、以及 --pcm 与 --music-tap 互斥。素材是本进程生成的品牌无关短音，
不读写任何用户媒体文件；短音可能从默认播放设备听到。

    ml\venv\Scripts\python.exe audio\test_music_tap.py
    ml\venv\Scripts\python.exe audio\test_music_tap.py --probe <WindowAudioProbe.dll>

没有 Windows、没有 dotnet 或没有构建产物时跳过（退出码 0，打印 skip 原因）。
"""

import argparse
import ctypes
from ctypes import wintypes
import io
import json
import math
import os
import pathlib
import struct
import subprocess
import sys
import tempfile
from threading import Thread
import time
import wave
from queue import Empty, Queue

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CANDIDATES = [
    os.path.join(ROOT, "tools", "window-audio-probe", "bin", "Release", "net8.0", "WindowAudioProbe.dll"),
    os.path.join(ROOT, "tools", "window-audio-probe", "bin", "Debug", "net8.0", "WindowAudioProbe.dll"),
    os.path.join(ROOT, "audio", "window-audio-helper", "WindowAudioProbe.dll"),
]
RATE = 48000
CHANNELS = 2
FRAME_BYTES = 2 * CHANNELS
BLOCK_SECONDS = 0.02  # 探针每 20 ms 写一块


def tone_wav(seconds=1.0, rate=RATE):
    samples = [int(32767 * 0.09 * math.sin(2 * math.pi * 440 * index / rate))
               for index in range(rate * int(seconds))]
    frames = struct.pack("<" + "h" * len(samples), *samples)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        handle.writeframes(frames)
    return buffer.getvalue()


def worker(ready_path):
    import winsound

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    create = user32.CreateWindowExW
    create.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                       ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                       wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID]
    create.restype = wintypes.HWND
    hwnd = create(0, "STATIC", "music tap synthetic fixture", 0, 0, 0, 0, 0, None, None, None, None)
    if not hwnd:
        raise ctypes.WinError(ctypes.get_last_error())
    ready_path.write_text(hex(hwnd), encoding="ascii")
    data = tone_wav(1.0)
    for _ in range(40):
        winsound.PlaySound(data, winsound.SND_MEMORY | winsound.SND_NODEFAULT)
        time.sleep(0.9)


def wait_handle(process, path, timeout=8.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("fixture exited before ready: %s" % process.returncode)
        if path.exists():
            raw = path.read_text(encoding="ascii").strip()
            if raw.startswith("0x") and len(raw) > 2:
                return raw
        time.sleep(0.05)
    raise TimeoutError("fixture window did not become ready")


def probe_command(probe):
    return ["dotnet", str(probe)]


class MusicTapRun:
    def __init__(self, probe, hwnd=None, pid=None):
        target = ["--hwnd", hwnd, "--expect-pid", str(pid)] if hwnd else ["--pid", str(pid)]
        self.process = subprocess.Popen([*probe_command(probe), "--music-tap", *target],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.status = Queue()
        self.blocks = Queue()
        self.reader = Thread(target=self._read_status, daemon=True)
        self.reader.start()

    def _read_status(self):
        try:
            for line in self.process.stderr:
                self.status.put(json.loads(line))
        except (OSError, ValueError) as error:
            self.status.put(error)
        finally:
            self.status.put(None)

    def expect(self, kind, timeout=15):
        try:
            row = self.status.get(timeout=timeout)
        except Empty:
            raise AssertionError("timed out waiting for %r" % kind) from None
        if not isinstance(row, dict) or row.get("type") != kind:
            raise AssertionError("expected %r, received %r" % (kind, row))
        return row

    def read_pcm(self):
        block = RATE * FRAME_BYTES // 50
        with self.process.stdout as raw:
            while True:
                data = raw.read(block)
                self.blocks.put(data)
                if not data:
                    break

    def start_reading(self):
        Thread(target=self.read_pcm, daemon=True).start()

    def sample(self, blocks=25):
        collected = []
        try:
            for _ in range(blocks):
                collected.append(self.blocks.get(timeout=3))
        except Empty:
            raise AssertionError("no PCM after ready") from None
        return b"".join(collected)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(timeout=5)
        self.reader.join(timeout=5)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            stream.close()


def check_mutual_exclusion(probe):
    result = subprocess.run([*probe_command(probe), "--pcm", "--music-tap", "--pid", "1234"],
                            capture_output=True, timeout=20)
    assert result.returncode == 2, result
    assert result.stdout == b"", result
    row = json.loads(result.stderr)
    assert row["type"] == "error" and row["stage"] == "arguments", row


def check_backpressure(probe, hwnd, pid):
    with MusicTapRun(probe, hwnd, pid) as run:
        row = run.expect("ready")
        assert row["format"]["sampleRate"] == RATE and row["format"]["channels"] == CHANNELS, row
        # 不读 stdout：192 KB/s 很快灌满匿名管道，写入必须在 1 秒内报错而不是无限阻塞。
        row = run.expect("error", 20)
        assert row["stage"] == "stdout" and row["hr"] == "0x800705B4", row
        assert run.process.wait(timeout=5) != 0


def run(probe):
    check_mutual_exclusion(probe)
    with tempfile.TemporaryDirectory(prefix="music-tap-") as tmp:
        marker = os.path.join(tmp, "fixture.ready")
        child = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--worker", marker])
        try:
            hwnd = wait_handle(child, pathlib.Path(marker))
            with MusicTapRun(probe, hwnd, child.pid) as run:
                ready = run.expect("ready")
                assert ready["format"] == {"encoding": "pcm_s16le", "sampleRate": RATE,
                                           "channels": CHANNELS, "bitsPerSample": 16}, ready
                assert ready["mode"] == "music-tap", ready
                run.start_reading()
                raw = run.sample(25)  # 0.5 秒
                assert len(raw) % FRAME_BYTES == 0, len(raw)
                assert not raw.startswith(b"RIFF"), "unexpected WAV header"
                samples = struct.unpack("<" + "h" * (len(raw) // 2), raw)
                left = samples[0::2]
                right = samples[1::2]
                rms = math.sqrt(sum(value * value for value in left) / len(left)) / 32768.0
                crossings = sum(1 for a, b in zip(left, left[1:]) if a < 0 <= b)
                frequency = crossings * RATE / len(left)
                stereo_delta = max(abs(a - b) for a, b in zip(left, right))
                assert 0.002 < rms < 0.2, rms
                assert 380 < frequency < 500, frequency
                # 单声道音源播放到立体声设备：两声道应当一致（允许一点量化差）。
                assert stereo_delta <= 8, stereo_delta
                run.process.stdin.close()
                stopped = run.expect("stopped", 5)
                assert stopped["reason"] == "parent-pipe-closed", stopped
                assert run.process.wait(timeout=5) == 0
            check_backpressure(probe, hwnd, child.pid)
        finally:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
    print(json.dumps({"musicTapReadyFormat": "pcm_s16le/48000/2", "musicTapRms": round(rms, 4),
                      "musicTapHz": round(frequency, 1), "stereoMaxDelta": stereo_delta,
                      "stdinEofStops": True, "mutuallyExclusiveWithPcm": True,
                      "backpressureBounded": True}, ensure_ascii=False))


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        worker(__import__("pathlib").Path(sys.argv[2]))
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", help="WindowAudioProbe.dll 路径（默认在构建产物里找）")
    args = parser.parse_args()
    if sys.platform != "win32":
        print("skip: 需要 Windows 的 WASAPI 进程回环")
        return 0
    probe = args.probe or next((path for path in CANDIDATES if os.path.exists(path)), None)
    if not probe:
        print("skip: 没找到 WindowAudioProbe.dll，先 dotnet build -c Release tools/window-audio-probe")
        return 0
    if subprocess.run(["dotnet", "--version"], capture_output=True).returncode != 0:
        print("skip: 没有 dotnet")
        return 0
    run(os.path.abspath(probe))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
