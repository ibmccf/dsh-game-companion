"""Opt-in Windows smoke test: play a generated tone and probe only our child processes.

No desktop loopback, screen capture, ASR, downloaded media, or voice samples.
The tone may be audible on the default playback device. Temporary metadata is
cleaned up automatically. Requires Python 3 on Windows and a built probe.
"""

import argparse
import ctypes
from ctypes import wintypes
import io
import json
import math
from pathlib import Path
from queue import Empty, Queue
import struct
import subprocess
import sys
import tempfile
from threading import Thread
import time
import wave


def tone_wav():
    rate = 48_000
    frames = struct.pack('<' + 'h' * rate, *(
        int(32767 * 0.09 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(rate)
    ))
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wav:
        wav.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        wav.writeframes(frames)
    return buf.getvalue()


def worker(ready_path, play):
    import winsound

    user32 = ctypes.WinDLL('user32', use_last_error=True)
    create = user32.CreateWindowExW
    create.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                       ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                       wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID]
    create.restype = wintypes.HWND
    # Built-in STATIC class; hidden top-level window, no player UI interaction.
    hwnd = create(0, 'STATIC', 'Window audio probe synthetic fixture', 0,
                  0, 0, 0, 0, None, None, None, None)
    if not hwnd:
        raise ctypes.WinError(ctypes.get_last_error())
    ready_path.write_text(hex(hwnd), encoding='ascii')
    if not play:
        destroy = user32.DestroyWindow
        destroy.argtypes = [wintypes.HWND]
        destroy.restype = wintypes.BOOL
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            if hwnd and ready_path.with_suffix('.destroy').exists():
                if not destroy(hwnd):
                    raise ctypes.WinError(ctypes.get_last_error())
                hwnd = None
            time.sleep(0.05)
        return
    data = tone_wav()
    for _ in range(40):
        winsound.PlaySound(data, winsound.SND_MEMORY | winsound.SND_NODEFAULT)


def wait_handle(p, path):
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        if p.poll() is not None:
            raise RuntimeError(f'Fixture exited before ready: {p.returncode}')
        if path.exists():
            raw = path.read_text(encoding='ascii').strip()
            if raw.startswith('0x') and len(raw) > 2:
                return raw
        time.sleep(0.05)
    raise TimeoutError('Fixture window did not become ready')


def probe_command(probe):
    return [str(probe)] if probe.suffix.lower() != '.dll' else ['dotnet', str(probe)]


def collect(probe, selector, value, output):
    with output.open('w', encoding='utf-8') as handle:
        result = subprocess.run([*probe_command(probe), selector, str(value), '--interval-ms', '500', '--measurements', '4'],
                                stdout=handle, timeout=15, check=False)
    raw = output.read_text(encoding='utf-8-sig')
    rows = [json.loads(line) for line in raw.splitlines() if line.strip()]
    if result.returncode != 0 or not any(row['type'] == 'ready' for row in rows):
        raise RuntimeError(f'Probe did not start ({selector}, exit {result.returncode}): {raw.strip()}')
    measures = [row for row in rows if row['type'] == 'measurement']
    if len(measures) != 4:
        raise RuntimeError(f'Missing measurements ({selector}): {raw.strip()}')
    return measures


class PcmRun:
    def __init__(self, probe, hwnd, pid):
        target = ['--hwnd', hwnd, '--expect-pid', str(pid)] if hwnd else ['--pid', str(pid)]
        self.process = subprocess.Popen([*probe_command(probe), '--pcm', *target],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.status = Queue()
        self.stderr_thread = Thread(target=self.read_status, daemon=True)
        self.stderr_thread.start()
        self.blocks = Queue()
        self.stdout_thread = None

    def read_status(self):
        try:
            for line in self.process.stderr:
                self.status.put(json.loads(line))
        except (OSError, ValueError) as ex:
            self.status.put(ex)
        finally:
            self.status.put(None)

    def expect(self, kind, timeout=12):
        try:
            row = self.status.get(timeout=timeout)
        except Empty:
            raise RuntimeError(f'Timed out waiting for native status {kind!r}') from None
        if not isinstance(row, dict) or row.get('type') != kind:
            raise RuntimeError(f'Expected native status {kind!r}, received {row!r}')
        return row

    def ready(self, hwnd, pid):
        row = self.expect('ready')
        actual_hwnd = row['target']['hwnd']
        assert row['target']['pid'] == pid, row
        assert (int(actual_hwnd, 16) if actual_hwnd else None) == (int(hwnd, 16) if hwnd else None), row
        assert row['format'] == {'encoding': 'pcm_s16le', 'sampleRate': 16000, 'channels': 1, 'bitsPerSample': 16}, row

    def read_pcm(self):
        with self.process.stdout as raw:
            while True:
                block = raw.read(640)
                self.blocks.put(block)
                if not block:
                    break

    def start_reading(self):
        self.stdout_thread = Thread(target=self.read_pcm, daemon=True)
        self.stdout_thread.start()

    def sample(self, blocks):
        try:
            pcm = b''.join(self.blocks.get(timeout=2) for _ in range(blocks))
        except Empty:
            raise RuntimeError('No prompt PCM stream after ready') from None
        assert len(pcm) == 640 * blocks, len(pcm)
        assert not pcm.startswith(b'RIFF'), 'Unexpected WAV header'
        return struct.unpack('<' + 'h' * (len(pcm) // 2), pcm)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(timeout=4)
        self.stderr_thread.join(timeout=4)
        if self.stdout_thread:
            self.stdout_thread.join(timeout=4)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            stream.close()


def check_pcm(probe, tone, quiet, tone_hwnd, quiet_hwnd, quiet_marker):
    # A mismatch fails before audio activation and leaves stdout empty.
    with PcmRun(probe, tone_hwnd, quiet.pid) as run:
        row = run.expect('error')
        assert row['stage'] == 'target-pid-mismatch' and row['target']['pid'] == tone.pid, row
        assert run.process.wait(timeout=2) != 0
        assert run.process.stdout.read() == b''

    command = [*probe_command(probe), '--pcm', '--pid', str(tone.pid), '--expect-pid', str(tone.pid)]
    invalid = subprocess.run(command, capture_output=True, check=False, timeout=4)
    assert invalid.returncode == 2 and invalid.stdout == b'', invalid
    assert json.loads(invalid.stderr)['stage'] == 'arguments', invalid

    with PcmRun(probe, tone_hwnd, tone.pid) as run:
        run.ready(tone_hwnd, tone.pid)
        run.start_reading()
        tone_pcm = run.sample(30)
        rms = math.sqrt(sum(sample * sample for sample in tone_pcm) / len(tone_pcm)) / 32768
        crossings = sum(a < 0 <= b for a, b in zip(tone_pcm, tone_pcm[1:]))
        frequency = (crossings * 16000) / len(tone_pcm)
        assert 0.005 < rms < 0.15 and 380 < frequency < 500, (rms, frequency)
        run.process.stdin.close()
        assert run.expect('stopped', 2)['reason'] == 'parent-pipe-closed'
        assert run.process.wait(timeout=2) == 0

    # No stdout reads: 32 KB/s fills a normal anonymous pipe quickly. Backpressure must
    # terminate rather than block WriteFile indefinitely, even when the target is active.
    with PcmRun(probe, tone_hwnd, tone.pid) as run:
        run.ready(tone_hwnd, tone.pid)
        row = run.expect('error', 4)
        assert row['stage'] == 'stdout' and row['hr'] == '0x800705B4', row
        assert run.process.wait(timeout=2) != 0

    with PcmRun(probe, tone_hwnd, tone.pid) as run:
        run.ready(tone_hwnd, tone.pid)
        time.sleep(0.35)  # Fill the ordinary anonymous pipe without draining stdout.
        run.process.stdin.close()
        assert run.expect('stopped', 2)['reason'] == 'parent-pipe-closed'
        assert run.process.wait(timeout=2) == 0

    with PcmRun(probe, quiet_hwnd, quiet.pid) as run:
        run.ready(quiet_hwnd, quiet.pid)
        # Closing only the read end of stdout must stop even an idle/silent target.
        run.process.stdout.close()
        assert run.expect('stopped', 2)['reason'] == 'parent-pipe-closed'
        assert run.process.wait(timeout=2) == 0

    with PcmRun(probe, quiet_hwnd, quiet.pid) as run:
        run.ready(quiet_hwnd, quiet.pid)
        run.start_reading()
        quiet_pcm = run.sample(10)
        assert max(map(abs, quiet_pcm)) <= 6, 'Quiet target picked up separately playing tone'
        quiet_marker.with_suffix('.destroy').touch()
        run.expect('target-window-lost', 2)
        assert quiet.poll() is None
        assert run.process.wait(timeout=2) == 0

    # Use PID only here: Windows can destroy an HWND before signposting process exit.
    with PcmRun(probe, None, tone.pid) as run:
        run.ready(None, tone.pid)
        run.start_reading()
        tone.terminate()
        run.expect('target-exited', 2)
        assert run.process.wait(timeout=2) == 0

    print(json.dumps({'pcmToneRms': rms, 'pcmToneHz': frequency, 'pcmQuietPeak': max(map(abs, quiet_pcm)),
                      'pcmPipeClosure': True, 'pcmBackpressureBounded': True,
                      'pcmExpectedPidGuard': True, 'pcmTargetLifecycle': True}))


def run(probe):
    with tempfile.TemporaryDirectory(prefix='dsh-window-audio-') as tmp:
        root = Path(tmp)
        children = []
        try:
            handles = []
            for name in ['tone', 'quiet']:
                marker = root / f'{name}.ready'
                p = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--worker', str(marker), name])
                children.append(p)
                handles.append(wait_handle(p, marker))
            tone, quiet = children
            # Keep the non-target tone playing throughout both measurements.
            quiet_rows = collect(probe, '--pid', quiet.pid, root / 'quiet.jsonl')
            tone_rows = collect(probe, '--hwnd', handles[0], root / 'tone.jsonl')
            quiet_peak = max(row['peak'] for row in quiet_rows)
            tone_rms = max(row['rms'] for row in tone_rows)
            print(json.dumps({'quietTargetPeakWhileOtherProcessPlays': quiet_peak,
                              'toneTargetRms': tone_rms, 'toneFrames': tone_rows[-1]['totalFrames']}))
            if tone.poll() is not None or tone_rms < 0.005 or quiet_peak > 0.0002:
                raise RuntimeError('Synthetic audio isolation did not meet the fixture thresholds')
            check_pcm(probe, tone, quiet, *handles, root / 'quiet.ready')
        finally:
            for p in children:
                if p.poll() is None:
                    p.terminate()
            for p in children:
                p.wait(timeout=4)


if __name__ == '__main__':
    if sys.platform != 'win32':
        sys.exit('This test requires Windows.')
    if len(sys.argv) == 4 and sys.argv[1] == '--worker':
        worker(Path(sys.argv[2]), sys.argv[3] == 'tone')
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument('probe', type=Path, help='Path to the built probe DLL or EXE')
        args = parser.parse_args()
        try:
            run(args.probe.resolve(strict=True))
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            sys.exit(str(error))
