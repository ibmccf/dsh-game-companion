"""音乐支路的廉价特征（B 组）与「可听音乐存在性」启发式。

为什么单独一个文件：
- 计划里的 B 组要用 MFCC、频谱统计和节奏统计做「同条件的廉价对照」，这些特征
  必须和 C 组（MERT）吃同一段音频、同一套窗长，所以两边共用这里的代码；
- 契约要求 probe 模式（没有训练标签）只输出 musicPresent 与特征摘要，标签集为空。
  这里的 musicPresent 是**启发式**、不是校准概率，来源字段必须写明，不能让人
  把它当成模型分数；
- 只用 numpy：侧车在没有 torch/transformers 的解释器上也要能降级运行，离线评测
  和在线推理走同一段代码，每条规则都能单测。

音频约定：music tap 给的是 48 kHz 立体声 s16le；这里统一先降成单声道 float32
（[-1, 1]），再按权重要求重采样到 24 kHz（MERT-v1 用 24 kHz 权重）。
"""

import math

import numpy as np

SAMPLE_RATE = 48000          # music tap 的原始采样率
MODEL_RATE = 24000           # MERT-v1-95M 权重要求的采样率
FEATURE_RATE = 24000         # 特征统一在这个采样率上算，B/C 两组口径一致

# 帧参数（故意写死，评测和在线不能各调一套）
FRAME_MS = 25
HOP_MS = 10

# 音乐存在性启发式的常数：先取定，再报告效果；不在测试视频上回头调参。
SILENCE_DB = -45.0
# 「调性」用能量集中度判定，而不是谱平坦度：25 ms 帧上纯双音的平均平坦度
# 0.25、噪声 0.84，两者之间还夹着人声（0.55），阈值不好放；而前 5 个峰附近
# 的能量占比在纯音 0.55、噪声 0.05，界限清楚得多（数值见实施记录）。
TONAL_CONCENTRATION = 0.35
TONAL_PEAKS = 5
PITCH_MIN_HZ = 60.0
PITCH_MAX_HZ = 1000.0
PITCH_CONFIDENCE = 0.5
PITCH_STABLE_RATIO = 0.03
PRESENT_THRESHOLD = 0.35

# 特征摘要用的固定投影（种子写死，跨进程可复现）。
_SUMMARY_SEED = 20261211
_SUMMARY_DIM = 8
_summary_cache = {}


def to_mono(samples):
    """(n,) 或 (n, channels) 的 int16/float -> (n,) float32，[-1, 1]。

    先记下原始 dtype 再求均值：int16 立体声求均值后是 float，如果按结果 dtype
    判断就会漏掉 1/32768 的缩放（这条曾经把 -13 dB 的音乐算成 +74 dB）。
    """
    data = np.asarray(samples)
    if data.size == 0:
        return np.zeros(0, dtype=np.float32)
    original = data.dtype
    if data.ndim == 2:
        if data.shape[1] < 1:
            return np.zeros(0, dtype=np.float32)
        data = data.astype(np.float64).mean(axis=1)
    else:
        data = data.astype(np.float64)
    if original == np.int16:
        return (data / 32768.0).astype(np.float32)
    if original == np.int32:
        return (data / 2147483648.0).astype(np.float32)
    return data.astype(np.float32)


def resample(x, src_rate, dst_rate):
    """采样率转换。整数倍用盒式平均（48k->24k 正好 2:1），其余线性插值。"""
    data = np.asarray(x, dtype=np.float32).reshape(-1)
    if data.size == 0 or src_rate == dst_rate:
        return data.astype(np.float32)
    if dst_rate <= 0 or src_rate <= 0:
        raise ValueError("sample rate must be positive")
    if src_rate % dst_rate == 0:
        factor = int(src_rate // dst_rate)
        usable = data.size // factor * factor
        if usable == 0:
            return np.zeros(0, dtype=np.float32)
        return data[:usable].reshape(-1, factor).mean(axis=1).astype(np.float32)
    duration = data.size / float(src_rate)
    target = max(1, int(round(duration * dst_rate)))
    source_positions = np.linspace(0.0, duration, num=data.size, endpoint=False)
    target_positions = np.linspace(0.0, duration, num=target, endpoint=False)
    return np.interp(target_positions, source_positions, data).astype(np.float32)


def frame_count(size, frame_len, hop):
    if size < frame_len:
        return 0
    return 1 + (size - frame_len) // hop


def frames(x, frame_len, hop):
    """(n, frame_len) 视图副本；不足一帧返回空矩阵。"""
    size = frame_count(x.size, frame_len, hop)
    if size <= 0:
        return np.zeros((0, frame_len), dtype=np.float32)
    offsets = np.arange(frame_len)[None, :] + hop * np.arange(size)[:, None]
    return x[offsets]


def mel_filterbank(sr, n_fft, n_mels, fmin=30.0, fmax=None):
    fmax = sr / 2.0 if fmax is None else float(fmax)

    def hz_to_mel(f):
        return 2595.0 * math.log10(1.0 + np.asarray(f, dtype=np.float64) / 700.0)

    def mel_to_hz(m):
        return 700.0 * (10.0 ** (np.asarray(m, dtype=np.float64) / 2595.0) - 1.0)

    edges = mel_to_hz(np.linspace(hz_to_mel(fmin), hz_to_mel(fmax), n_mels + 2))
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    bank = np.zeros((n_mels, freqs.size), dtype=np.float32)
    for index in range(n_mels):
        low, middle, high = edges[index], edges[index + 1], edges[index + 2]
        left = (freqs - low) / max(1e-9, middle - low)
        right = (high - freqs) / max(1e-9, high - middle)
        bank[index] = np.clip(np.minimum(left, right), 0.0, None)
    return bank


def dct_matrix(n_in, n_out):
    """正交 DCT-II 矩阵（和 librosa/HTK 的 cepstral 口径一致）。"""
    k = np.arange(n_out)[:, None]
    n = np.arange(n_in)[None, :]
    matrix = np.cos(np.pi * k * (2 * n + 1) / (2.0 * n_in)) * math.sqrt(2.0 / n_in)
    matrix[0, :] = matrix[0, :] * math.sqrt(0.5)
    return matrix.astype(np.float32)


def mfcc(x, sr=FEATURE_RATE, n_mfcc=20, n_fft=512, n_mels=40):
    """返回 (frames, n_mfcc) 的 MFCC；窗太短时返回空矩阵（调用方当「无特征」）。"""
    data = np.asarray(x, dtype=np.float32).reshape(-1)
    frame_len = int(sr * FRAME_MS / 1000)
    hop = int(sr * HOP_MS / 1000)
    if data.size < frame_len:
        return np.zeros((0, n_mfcc), dtype=np.float32)
    emphasized = np.append(data[0], data[1:] - 0.97 * data[:-1]).astype(np.float32)
    blocks = frames(emphasized, frame_len, hop) * np.hanning(frame_len).astype(np.float32)
    spectrum = np.fft.rfft(blocks, n=n_fft, axis=1)
    power = (spectrum.real ** 2 + spectrum.imag ** 2).astype(np.float32)
    mel = power @ mel_filterbank(sr, n_fft, n_mels).T
    logmel = np.log(np.maximum(mel, 1e-10))
    ceps = logmel @ dct_matrix(n_mels, n_mfcc).T
    return ceps.astype(np.float32)


def deltas(feature, width=2):
    """标准回归差分；帧数不够时补零，保持输出长度不变。"""
    data = np.asarray(feature, dtype=np.float32)
    if data.ndim != 2 or data.shape[0] == 0:
        return np.zeros_like(data if data.ndim == 2 else np.zeros((0, 0), np.float32))
    if data.shape[0] < 2 * width + 1:
        return np.zeros_like(data)
    padded = np.pad(data, ((width, width), (0, 0)), mode="edge")
    out = np.zeros_like(data)
    denominator = 2.0 * sum(index * index for index in range(1, width + 1))
    for index in range(1, width + 1):
        out += index * (padded[width + index: width + index + data.shape[0]]
                        - padded[width - index: width - index + data.shape[0]])
    return (out / denominator).astype(np.float32)


def _frame_energy_db(blocks):
    rms = np.sqrt(np.mean(blocks.astype(np.float64) ** 2, axis=1) + 1e-12)
    return 20.0 * np.log10(np.maximum(rms, 1e-12))


def _spectral_flatness(blocks):
    spectrum = np.abs(np.fft.rfft(blocks, axis=1)) + 1e-12
    geometric = np.exp(np.mean(np.log(spectrum), axis=1))
    return (geometric / np.mean(spectrum, axis=1)).astype(np.float32)


def peak_concentration(blocks, peaks=TONAL_PEAKS, half=1, n_fft=1024):
    """逐帧：最强的几个谱峰附近占了多少能量（0..1）。噪声≈0，调性音≈0.5 以上。"""
    spectrum = np.abs(np.fft.rfft(blocks, n=n_fft, axis=1)) + 1e-12
    total = spectrum.sum(axis=1) + 1e-12
    result = np.zeros(spectrum.shape[0], dtype=np.float32)
    for index in range(spectrum.shape[0]):
        row = spectrum[index]
        if row.size <= peaks:
            result[index] = 1.0
            continue
        top = np.argpartition(row, -peaks)[-peaks:]
        mask = np.zeros(row.size, dtype=bool)
        for position in top:
            mask[max(0, position - half):position + half + 1] = True
        result[index] = float(row[mask].sum() / total[index])
    return result


def _autocorrelation_pitch(blocks, sr):
    """逐帧基频（自相关峰）与置信度；没有可信峰时返回 (0, 0)。"""
    count = blocks.shape[0]
    pitch = np.zeros(count, dtype=np.float32)
    confidence = np.zeros(count, dtype=np.float32)
    min_lag = max(1, int(sr / PITCH_MAX_HZ))
    max_lag = min(blocks.shape[1] - 1, int(sr / PITCH_MIN_HZ))
    if max_lag <= min_lag:
        return pitch, confidence
    for index in range(count):
        block = blocks[index].astype(np.float64)
        block = block - block.mean()
        energy = float(np.dot(block, block))
        if energy <= 1e-9:
            continue
        correlation = np.correlate(block, block, mode="full")[block.size - 1:]
        norm = correlation[: max_lag + 1] / energy
        candidates = norm[min_lag: max_lag + 1]
        if candidates.size == 0:
            continue
        best = int(np.argmax(candidates))
        confidence[index] = float(np.clip(candidates[best], 0.0, 1.0))
        pitch[index] = sr / float(best + min_lag)
    return pitch, confidence


def spectral_stats(x, sr=FEATURE_RATE):
    """一窗的频谱/节奏统计（标量字典）。"""
    data = np.asarray(x, dtype=np.float32).reshape(-1)
    frame_len = int(sr * FRAME_MS / 1000)
    hop = int(sr * HOP_MS / 1000)
    blocks = frames(data, frame_len, hop)
    result = {
        "db": -90.0, "centroid": 0.0, "bandwidth": 0.0, "rolloff": 0.0, "flatness": 0.0,
        "flux": 0.0, "zcr": 0.0, "low": 0.0, "mid": 0.0, "high": 0.0,
        "onsetRate": 0.0, "voicedRatio": 0.0, "pitchStability": 0.0, "tonalRatio": 0.0,
    }
    if blocks.shape[0] == 0:
        return result
    magnitudes = np.abs(np.fft.rfft(blocks, axis=1)) + 1e-12
    freqs = np.fft.rfftfreq(frame_len, 1.0 / sr)
    energy = magnitudes.sum(axis=1) + 1e-12
    # 整窗能量用 RMS 算（不是逐帧 dB 的均值：后者会被静音帧拉到 -100 dB 以下）。
    rms = float(np.sqrt(np.mean(data.astype(np.float64) ** 2) + 1e-12))
    result["db"] = float(20.0 * math.log10(max(rms, 1e-12)))
    db = _frame_energy_db(blocks)
    centroid = (magnitudes * freqs).sum(axis=1) / energy
    result["centroid"] = float(np.mean(centroid))
    result["bandwidth"] = float(np.mean(np.sqrt((magnitudes * (freqs - centroid[:, None]) ** 2).sum(axis=1) / energy)))
    cumulative = np.cumsum(magnitudes, axis=1)
    rolloff = freqs[np.argmax(cumulative >= 0.85 * cumulative[:, -1:], axis=1)]
    result["rolloff"] = float(np.mean(rolloff))
    result["flatness"] = float(np.mean(_spectral_flatness(blocks)))
    normalized = magnitudes / energy[:, None]
    result["flux"] = float(np.mean(np.abs(np.diff(normalized, axis=0)).sum(axis=1))) if blocks.shape[0] > 1 else 0.0
    signs = np.signbit(blocks)
    result["zcr"] = float(np.mean(signs[:, 1:] != signs[:, :-1])) if blocks.shape[1] > 1 else 0.0
    total = float(magnitudes.sum()) + 1e-12
    result["low"] = float(magnitudes[:, freqs < 250].sum() / total)
    result["mid"] = float(magnitudes[:, (freqs >= 300) & (freqs <= 3000)].sum() / total)
    result["high"] = float(magnitudes[:, freqs > 4000].sum() / total)
    audible = db > SILENCE_DB
    if audible.any():
        onset = np.maximum(0.0, np.diff(db, prepend=db[0]))
        threshold = max(3.0, float(np.percentile(onset[audible], 75)) if audible.sum() > 4 else 3.0)
        onsets = int(np.sum(onset > threshold))
        result["onsetRate"] = float(onsets / (blocks.shape[0] * hop / float(sr)))
    result["tonalRatio"] = float(np.mean(peak_concentration(blocks) >= TONAL_CONCENTRATION))
    pitch, confidence = _autocorrelation_pitch(blocks, sr)
    voiced = confidence >= PITCH_CONFIDENCE
    result["voicedRatio"] = float(np.mean(voiced))
    if voiced.sum() >= 2:
        ratios = np.abs(np.log2(np.maximum(pitch[1:], 1e-6) / np.maximum(pitch[:-1], 1e-6)))
        pairs = voiced[1:] & voiced[:-1]
        if pairs.any():
            result["pitchStability"] = float(np.mean(ratios[pairs] < PITCH_STABLE_RATIO))
    return result


def music_presence(x, sr=FEATURE_RATE):
    """可听音乐存在性（启发式 0..1）。返回 (score, detail)。

    规则（全部可解释）：只有「有能量」「能量集中在少数谱峰（调性）」「基频稳定」
    同时成立时分数才高。纯打击乐的音乐会被低估——这是已知缺陷，写在这里而不是
    靠调参藏起来。
    """
    data = np.asarray(x, dtype=np.float32).reshape(-1)
    frame_len = int(sr * FRAME_MS / 1000)
    hop = int(sr * HOP_MS / 1000)
    blocks = frames(data, frame_len, hop)
    detail = {"activeShare": 0.0, "tonalShare": 0.0, "pitchStableShare": 0.0,
              "peakConcentration": 0.0, "db": -90.0}
    if blocks.shape[0] == 0:
        return 0.0, detail
    rms = float(np.sqrt(np.mean(data.astype(np.float64) ** 2) + 1e-12))
    detail["db"] = float(20.0 * math.log10(max(rms, 1e-12)))
    db = _frame_energy_db(blocks)
    active = db > SILENCE_DB
    detail["activeShare"] = float(np.mean(active))
    if not active.any():
        return 0.0, detail
    concentration = peak_concentration(blocks)
    detail["peakConcentration"] = float(np.mean(concentration))
    tonal = active & (concentration >= TONAL_CONCENTRATION)
    detail["tonalShare"] = float(np.mean(tonal))
    if not tonal.any():
        return 0.0, detail
    pitch, confidence = _autocorrelation_pitch(blocks, sr)
    voiced = tonal & (confidence >= PITCH_CONFIDENCE)
    stable = 0.0
    pairs = voiced[1:] & voiced[:-1]
    if pairs.any():
        ratios = np.abs(np.log2(np.maximum(pitch[1:], 1e-6) / np.maximum(pitch[:-1], 1e-6)))
        stable = float(np.mean(ratios[pairs] < PITCH_STABLE_RATIO))
        detail["pitchStableShare"] = stable
    score = detail["activeShare"] * detail["tonalShare"] * (0.4 + 0.6 * stable)
    return float(np.clip(score, 0.0, 1.0)), detail


def baseline_features(x, sr=FEATURE_RATE):
    """B 组特征向量：MFCC 均值/标准差 + 一阶差分均值 + 频谱与节奏统计。

    返回 (vector, names)。所有维度都写进 names，报告里能对上具体含义。
    """
    data = np.asarray(x, dtype=np.float32).reshape(-1)
    coefficients = mfcc(data, sr=sr)
    if coefficients.shape[0] == 0:
        coefficients = np.zeros((1, 20), dtype=np.float32)
    diffs = deltas(coefficients)
    stats = spectral_stats(data, sr=sr)
    values = np.concatenate([
        coefficients.mean(axis=0),
        coefficients.std(axis=0),
        diffs.mean(axis=0),
        np.asarray([
            stats["db"], stats["centroid"] / 1000.0, stats["bandwidth"] / 1000.0, stats["rolloff"] / 1000.0,
            stats["flatness"], stats["flux"], stats["zcr"], stats["low"], stats["mid"], stats["high"],
            stats["onsetRate"], stats["voicedRatio"], stats["pitchStability"],
        ], dtype=np.float32),
    ]).astype(np.float32)
    names = (
        ["mfccMean%d" % index for index in range(coefficients.shape[1])]
        + ["mfccStd%d" % index for index in range(coefficients.shape[1])]
        + ["mfccDeltaMean%d" % index for index in range(coefficients.shape[1])]
        + ["db", "centroidK", "bandwidthK", "rolloffK", "flatness", "flux", "zcr",
           "ratioLow", "ratioMid", "ratioHigh", "onsetRate", "voicedRatio", "pitchStability"]
    )
    return values, names


def summary_projection(dim):
    """固定随机投影矩阵：摘要只保留少量可复现的投影值。"""
    key = int(dim)
    if key not in _summary_cache:
        rng = np.random.default_rng(_SUMMARY_SEED + key)
        _summary_cache[key] = rng.standard_normal((_SUMMARY_DIM, key)).astype(np.float32) / math.sqrt(max(1, key))
    return _summary_cache[key]


def feature_summary(vector, extra=None):
    """把一维特征压成可进日志的小摘要（不写全量向量）。"""
    data = np.asarray(vector, dtype=np.float32).reshape(-1)
    if data.size == 0:
        summary = {"dim": 0, "l2": 0.0, "mean": 0.0, "std": 0.0, "proj": []}
    else:
        l2 = float(np.linalg.norm(data))
        projected = summary_projection(data.size) @ data
        summary = {
            "dim": int(data.size),
            "l2": round(l2, 4),
            "mean": round(float(data.mean()), 4),
            "std": round(float(data.std()), 4),
            "proj": [round(float(value), 4) for value in projected],
        }
    if extra:
        summary.update(extra)
    return summary
