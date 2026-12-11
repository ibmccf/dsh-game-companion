"""5 秒环形缓冲与 stride 取窗（契约 2.2 的最小可测单元）。

两个东西分开测：
- MusicRing：只保留最近 capacity 帧的立体声 PCM，负责「窗还在不在缓冲里」；
  推理跟不上时窗会被新数据挤掉，这时必须返回 None 让上层记缺口，而不是拿
  半截数据去推理。
- WindowPlanner：按音频帧（不是墙上时钟）决定「该不该提名一个窗」。用帧计数
  当时间轴的好处是：采集断流时消费端补零、文件源快速喂入，两种情况下窗长和
  步长都不会漂。

reset 语义：清空缓冲、把总帧数归零；配合 servcie 层的 epoch++，迟到的结果一律
丢弃。
"""

import numpy as np


class MusicRing:
    """定长环形缓冲，元素是 (frames, channels) 的 int16 帧。"""

    def __init__(self, capacity_frames, channels=2):
        self.capacity = max(1, int(capacity_frames))
        self.channels = max(1, int(channels))
        self._buffer = np.zeros((self.capacity, self.channels), dtype=np.int16)
        self._write = 0
        self.total = 0  # 本次 reset 以来写入的总帧数（流内时钟）

    def reset(self):
        self._buffer[:] = 0
        self._write = 0
        self.total = 0

    def append(self, chunk):
        """写入 (n, channels) int16；返回实际写入的帧数。"""
        data = np.asarray(chunk)
        if data.ndim == 1:
            data = data.reshape(-1, self.channels)
        if data.size == 0:
            return 0
        if data.shape[1] != self.channels:
            raise ValueError("channel mismatch: %d != %d" % (data.shape[1], self.channels))
        if data.dtype != np.int16:
            data = data.astype(np.int16)
        count = data.shape[0]
        if count >= self.capacity:
            # 一次写的比整个环还长：只留最后 capacity 帧，防止把旧数据当成新数据。
            self._buffer[:] = data[-self.capacity:]
            self._write = 0
            self.total += count
            return count
        first = min(count, self.capacity - self._write)
        self._buffer[self._write:self._write + first] = data[:first]
        if first < count:
            self._buffer[:count - first] = data[first:]
        self._write = (self._write + count) % self.capacity
        self.total += count
        return count

    def retained(self):
        """当前可完整取回的帧数（最多 capacity）。"""
        return min(self.total, self.capacity)

    def window(self, end_frame, frames):
        """取以 end_frame 结尾、长度 frames 的窗；窗不全在缓冲里时返回 None。"""
        frames = int(frames)
        end_frame = int(end_frame)
        if frames <= 0 or end_frame <= 0 or end_frame > self.total:
            return None
        if end_frame - frames < 0:
            return None
        if self.total - end_frame + frames > self.capacity:
            return None
        start = (self._write - (self.total - (end_frame - frames))) % self.capacity
        if start + frames <= self.capacity:
            return self._buffer[start:start + frames].copy()
        head = self.capacity - start
        return np.concatenate([self._buffer[start:], self._buffer[:frames - head]]).copy()


class WindowPlanner:
    """按音频帧数提名窗口：先填满 window_frames，之后每 stride_frames 一个。"""

    def __init__(self, window_frames, stride_frames):
        self.window_frames = max(1, int(window_frames))
        self.stride_frames = max(1, int(stride_frames))
        self.last_end = 0

    def reset(self):
        self.last_end = 0

    def due(self, total):
        """现在该提名的窗尾帧；还不到时候返回 None。"""
        total = int(total)
        if total < self.window_frames:
            return None
        end = total - (total - self.window_frames) % self.stride_frames
        if end <= self.last_end:
            return None
        return end

    def mark(self, end):
        self.last_end = int(end)

    def skipped(self, total):
        """距离上一个窗已经过了多少帧；用来记时间缺口。"""
        return max(0, int(total) - self.last_end)
