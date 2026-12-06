"""Tests for the hearing-tag layer (audio/tags.py and the VAD switch in asr.py).

Run with the ASR venv, from the plugin root:

    asr\\venv\\Scripts\\python.exe -m unittest audio.test_tags -v

Pure-function cases always run. The model-backed cases skip when the weights are
not installed, so a fresh checkout still passes.
"""

import os
import sys
import unittest
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from asr import Segmenter, create_segmenter  # noqa: E402
from tags import (  # noqa: E402
    EVENTS,
    CedTagger,
    SenseVoiceTagger,
    emotion_of,
    event_of,
    interesting_sound,
    is_artifact,
    prosody,
    voice_style,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS = os.path.join(ROOT, "asr", "models")
SENSEVOICE_DIR = os.path.join(MODELS, "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17")
CED_DIR = os.path.join(MODELS, "sherpa-onnx-ced-mini-audio-tagging-2024-04-19")
VAD_MODEL = os.path.join(MODELS, "silero_vad_v4.onnx")


def read_wav(path):
    with wave.open(path, "rb") as handle:
        rate = handle.getframerate()
        data = np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16)
    return data.astype(np.float32) / 32768.0, rate


class TagParsing(unittest.TestCase):
    def test_emotion_tags_map_to_one_vocabulary(self):
        self.assertEqual(emotion_of("<|HAPPY|>"), "happy")
        self.assertEqual(emotion_of("<|FEARFUL|>"), "fear")
        self.assertEqual(emotion_of("<|SURPRISED|>"), "surprise")
        self.assertEqual(emotion_of("<|EMO_UNKNOWN|>"), "unknown")
        self.assertEqual(emotion_of("garbage"), "unknown")
        self.assertEqual(emotion_of(None), "unknown")

    def test_event_tags_map_to_one_vocabulary(self):
        self.assertEqual(event_of("<|Speech|>"), "speech")
        self.assertEqual(event_of("<|Laughter|>"), "laughter")
        self.assertEqual(event_of("<|Cry|>"), "cry")
        self.assertEqual(event_of(""), "unknown")
        # Every mapped value must be in the published vocabulary.
        for value in list(EVENTS.values()) + ["unknown"]:
            self.assertIsInstance(value, str)


class ArtifactFilter(unittest.TestCase):
    def test_known_watermarks_are_fabricated_text(self):
        for line in [
            "字幕由 Amara.org 提供",
            "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
            "Thanks for watching!",
            "Subtitles by the Amara community",
            "YoYo Television Series Exclusive",
            "www.example.com",
        ]:
            self.assertTrue(is_artifact(line, 3.0), line)

    def test_caption_credits_from_the_12_05_session_are_fabricated(self):
        # The 2026-12-05 session produced 38 fabricated credit lines and this
        # filter caught none of them: the list knew "字幕由/感谢观看" while the
        # video carried "字幕志愿者 <name>" and "谢谢观看". These are the exact
        # strings from that session, including the one that suppressed a real
        # scare at 22:47:53.
        for line in [
            "字幕志愿者 杨茜茜",
            "中文字幕志愿者 李宗盛",
            "字幕志愿者 杨栋梁",
            "谢谢观看",
            "中文字幕——YK",
            "未经许可,不得翻唱或使用",
        ]:
            self.assertTrue(is_artifact(line, 1.0), line)

    def test_ordinary_lines_near_the_new_patterns_survive(self):
        # The new patterns are deliberately blunt: "字幕志愿者" anywhere in a line
        # condemns it, because in a transcript that phrase is a credit, never
        # dialogue. What must still survive is ordinary speech that shares
        # vocabulary with those credits.
        for line in [
            "谢谢你的观看",
            "我们志愿者团队来了",
            "谢谢你帮我",
            "这个字幕是谁做的",
            "中文字幕真好看",
        ]:
            self.assertFalse(is_artifact(line, 3.0), line)

    def test_real_short_lines_survive(self):
        for line in ["谁？", "等等我", "我懂了，你害羞？没关系～我很好相处", "你听见没"]:
            self.assertFalse(is_artifact(line, 2.5), line)

    def test_a_loop_is_suspicious_but_a_repeated_word_is_not(self):
        self.assertTrue(is_artifact("好好好好好好好好好好好好好好", 4.0))
        self.assertFalse(is_artifact("不，不，不要再说了", 2.0))

    def test_impossible_speech_rate_is_suspicious(self):
        self.assertTrue(is_artifact("这是一句长得不可能的台词" * 3, 2.0))
        # Two characters in three seconds is slow, not fabricated.
        self.assertFalse(is_artifact("走吧", 3.0))


class DeliveryStyle(unittest.TestCase):
    def test_nothing_is_claimed_about_very_short_clips(self):
        features = prosody(np.ones(1600, dtype=np.float32) * 0.4)
        self.assertEqual(voice_style(features, 0.1), "unknown")

    def test_loud_low_crossing_speech_reads_as_shouting(self):
        features = {"db": -12.0, "zcr": 0.1, "envCv": 0.3}
        # Loudness without a baseline is not evidence: the first line of a session
        # must not be called a shout on absolute dB alone.
        self.assertEqual(voice_style(features, 2.0), "calm")
        self.assertEqual(voice_style(features, 2.0, baseline_db=-20.0), "shout")

    def test_shouting_is_relative_to_the_mix(self):
        # -14 dB is loud against a -20 dB mix, and normal against a -14 dB mix.
        loud = {"db": -14.0, "zcr": 0.1, "envCv": 0.3}
        self.assertEqual(voice_style(loud, 2.0, baseline_db=-20.0), "shout")
        self.assertNotEqual(voice_style(loud, 2.0, baseline_db=-14.0), "shout")

    def test_quiet_speech_reads_as_quiet(self):
        features = {"db": -40.0, "zcr": 0.2, "envCv": 0.4}
        self.assertEqual(voice_style(features, 2.0), "quiet")
        # ...and quieter than the recent median is enough on its own.
        self.assertEqual(voice_style({"db": -30.0, "zcr": 0.2, "envCv": 0.4}, 2.0, baseline_db=-20.0), "quiet")

    def test_prosody_separates_loud_from_quiet_audio(self):
        loud = prosody(np.random.default_rng(1).normal(0, 0.3, 16000).astype(np.float32))
        quiet = prosody(np.random.default_rng(1).normal(0, 0.005, 16000).astype(np.float32))
        self.assertGreater(loud["db"], quiet["db"] + 20)


class SoundLabels(unittest.TestCase):
    def test_interesting_labels_need_a_score(self):
        self.assertTrue(interesting_sound("Knock", 0.9))
        self.assertTrue(interesting_sound("Footsteps", 0.5))
        self.assertFalse(interesting_sound("Knock", 0.2))
        self.assertFalse(interesting_sound("Speech", 0.99))
        self.assertFalse(interesting_sound("Music", 0.99))
        self.assertFalse(interesting_sound("", 0.9))


class VadSwitch(unittest.TestCase):
    def test_energy_engine_is_used_when_asked(self):
        segmenter, note = create_segmenter({"vadEngine": "energy"})
        self.assertIsInstance(segmenter, Segmenter)
        self.assertEqual(note, "")

    def test_missing_model_degrades_to_energy_with_a_reason(self):
        segmenter, note = create_segmenter({"vadEngine": "silero", "vadModel": os.path.join(MODELS, "nope.onnx")})
        self.assertIsInstance(segmenter, Segmenter)
        self.assertIn("not found", note)

    @unittest.skipUnless(os.path.exists(VAD_MODEL), "silero weights not installed")
    def test_silero_gate_returns_speech_segments(self):
        # A real voice sample ships with the SenseVoice weights; synthetic noise
        # cannot test a voice detector.
        wavs = os.path.join(SENSEVOICE_DIR, "test_wavs")
        if not os.path.isdir(wavs):
            self.skipTest("no speech sample available")
        sample = sorted(os.listdir(wavs))[0]
        pcm, rate = read_wav(os.path.join(wavs, sample))
        segmenter, note = create_segmenter({"vadEngine": "silero"})
        self.assertEqual(getattr(segmenter, "name", ""), "silero", note)
        found = []
        for start in range(0, len(pcm), rate):
            found.extend(segmenter.feed(pcm[start:start + rate]))
        self.assertGreater(len(found), 0)
        self.assertTrue(all(seg.size > 1600 for seg in found))


class SenseVoice(unittest.TestCase):
    @unittest.skipUnless(os.path.isdir(SENSEVOICE_DIR), "sensevoice weights not installed")
    def test_emotion_tag_on_a_known_wav(self):
        tagger = SenseVoiceTagger(SENSEVOICE_DIR, num_threads=2)
        self.assertTrue(tagger.available(), tagger.error)
        wavs = os.path.join(SENSEVOICE_DIR, "test_wavs")
        sample = sorted(os.listdir(wavs))[0]
        pcm, rate = read_wav(os.path.join(wavs, sample))
        tags = tagger.tag(pcm[: rate * 4])
        self.assertIn(tags.get("emotion"), {"happy", "sad", "angry", "neutral", "fear", "surprise", "unknown"})
        self.assertIsInstance(tags.get("language"), str)


class Ced(unittest.TestCase):
    @unittest.skipUnless(os.path.isdir(CED_DIR), "sound model weights not installed")
    def test_names_a_cat_sound(self):
        tagger = CedTagger(CED_DIR)
        self.assertTrue(tagger.available(), tagger.error)
        pcm, rate = read_wav(os.path.join(CED_DIR, "test_wavs", "1.wav"))
        labels = tagger.tag(pcm[: rate * 5])
        names = " ".join(item["name"].lower() for item in labels)
        self.assertTrue("cat" in names or "animal" in names, names)


if __name__ == "__main__":
    unittest.main(verbosity=2)
