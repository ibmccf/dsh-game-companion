"""离线文件源：把 WAV 或视频音轨读成 48 kHz 立体声 s16le 帧。

为什么侧车要支持 file 源（契约 2.2 明确要求）：
- 可复现测试：同一段音频离线跑和在线跑，必须得到同样的窗和同样的特征；
- 离线评测：B/C 两组对照要能直接跑在视频音轨上，而不是只靠实时抓取。

解码规则：视频走 PyAV（可选依赖，缺失时报错而不是静默返回空音频）；WAV 走标准库
wave。原始采样率/声道一律重采样到 48 kHz 立体声，和 music tap 一致——这样侧车
内部只有一种音频格式。
"""

import os
import wave

import numpy as np

from music_features import resample, to_mono

RATE = 48000
CHANNELS = 2
DEFAULT_CHUNK = 4800  # 100 ms


class FileAudioSource:
    def __init__(self, path, track=0, chunk_frames=DEFAULT_CHUNK):
        self.path = str(path)
        self.track = int(track or 0)
        self.chunk_frames = max(1, int(chunk_frames))
        self.info = {}
        self.error = ""
        self._wave = None
        self._container = None
        self._stream = None
        self._resampler = None
        self._decoder = None
        self._pending = np.zeros((0, CHANNELS), dtype=np.int16)
        self._wav_rate = 0
        self._wav_channels = 0

    # ---- 打开 ---------------------------------------------------------
    def open(self):
        if not os.path.exists(self.path):
            raise RuntimeError("音频文件不存在：%s" % self.path)
        if self.path.lower().endswith(".wav"):
            self._open_wave()
        else:
            self._open_media()
        return dict(self.info)

    def _open_wave(self):
        handle = wave.open(self.path, "rb")
        if handle.getnchannels() < 1 or handle.getsampwidth() != 2:
            handle.close()
            raise RuntimeError("只支持 16-bit PCM WAV：%s" % self.path)
        self._wave = handle
        self._wav_rate = handle.getframerate()
        self._wav_channels = handle.getnchannels()
        self.info = {
            "kind": "wav", "path": self.path, "track": 0,
            "sourceRate": self._wav_rate, "sourceChannels": self._wav_channels,
            "durationSec": round(handle.getnframes() / float(self._wav_rate), 3),
        }

    def _open_media(self):
        try:
            import av  # noqa: PLC0415 - 可选依赖
        except Exception as error:  # noqa: BLE001
            raise RuntimeError("读取视频音轨需要 PyAV：%s" % error) from error
        container = av.open(self.path)
        streams = list(container.streams.audio)
        if not streams:
            container.close()
            raise RuntimeError("这个文件没有音频流：%s" % self.path)
        if self.track < 0 or self.track >= len(streams):
            count = len(streams)
            container.close()
            raise RuntimeError("音轨序号 %d 超出范围（共 %d 条）" % (self.track, count))
        stream = streams[self.track]
        self._container = container
        self._stream = stream
        self._resampler = av.AudioResampler(format="s16", layout="stereo", rate=RATE)
        self._decoder = container.decode(stream)
        self.info = {
            "kind": "media", "path": self.path, "track": self.track,
            "sourceRate": int(stream.rate or 0), "sourceChannels": int(stream.channels or 0),
            "codec": stream.codec_context.name,
            "durationSec": None if stream.duration is None else round(stream.duration / 1e6, 3),
        }

    # ---- 读取 ---------------------------------------------------------
    def read(self, frames=None):
        """返回 (n, 2) int16；n 通常等于请求帧数，EOF 时返回空数组。"""
        want = max(1, int(frames or self.chunk_frames))
        if self._wave is not None:
            return self._read_wave(want)
        return self._read_media(want)

    def _read_wave(self, want):
        raw = self._wave.readframes(want)
        if not raw:
            return np.zeros((0, CHANNELS), dtype=np.int16)
        data = np.frombuffer(raw, dtype="<i2").reshape(-1, self._wav_channels)
        return self._to_48k_stereo(data, self._wav_rate)

    def _read_media(self, want):
        parts = [self._pending] if self._pending.size else []
        have = sum(part.shape[0] for part in parts)
        while have < want:
            try:
                frame = next(self._decoder)
            except StopIteration:
                break
            converted = self._resampler.resample(frame)
            for item in converted or []:
                array = item.to_ndarray()  # (channels, samples) int16
                if array.ndim == 1:
                    array = array.reshape(1, -1)
                block = array.T.astype(np.int16)
                if block.shape[1] != CHANNELS:
                    block = np.repeat(block[:, :1], CHANNELS, axis=1)
                parts.append(block)
                have += block.shape[0]
        if not parts:
            self._pending = np.zeros((0, CHANNELS), dtype=np.int16)
            return np.zeros((0, CHANNELS), dtype=np.int16)
        merged = np.concatenate(parts, axis=0) if len(parts) > 1 else parts[0]
        take = min(want, merged.shape[0])
        result = merged[:take].copy()
        self._pending = merged[take:].copy()
        return result

    # ---- 转换 ---------------------------------------------------------
    def _to_48k_stereo(self, data, rate):
        """(n, ch) int16 @rate -> (n, 2) int16 @48 kHz。"""
        if rate == RATE and data.shape[1] == CHANNELS:
            return data.astype(np.int16)
        mono = to_mono(data)
        if rate != RATE:
            mono = resample(mono, rate, RATE)
        scaled = np.clip(np.round(mono * 32767.0), -32768, 32767).astype(np.int16)
        return np.repeat(scaled[:, None], CHANNELS, axis=1)

    def close(self):
        if self._wave is not None:
            self._wave.close()
            self._wave = None
        if self._container is not None:
            self._container.close()
            self._container = None
        self._decoder = None
        self._stream = None
        self._resampler = None
