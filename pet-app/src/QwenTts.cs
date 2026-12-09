using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;

namespace DshPet
{
    /// <summary>
    /// Alibaba Cloud Model Studio (百炼) Qwen-Audio TTS, non-streaming HTTP.
    ///
    /// One line costs two round trips: the POST returns JSON with a 24-hour audio
    /// URL, then the WAV is downloaded. The WAV is cached exactly like the Azure
    /// voice, so a repeated line ("嗯", "在呢") is free after the first ask.
    ///
    /// Qwen has no SSML `express-as`; the emotion is expressed through the
    /// free-style `instruction` field instead (see <see cref="InstructionFor"/>),
    /// so every caller above this class still only needs to pass an emotion word.
    /// </summary>
    internal static class QwenTts
    {
        public const string DefaultModel = "qwen-audio-3.1-tts-flash";
        /// <summary>叶知晴: light and natural, the voice picked for this pet.</summary>
        public const string DefaultVoice = "yezhiqing_v3.1";
        /// <summary>
        /// Default account endpoint. If the key belongs to a different workspace,
        /// paste that workspace's URL here (the console shows it as
        /// https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer).
        /// </summary>
        public const string DefaultEndpoint = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer";

        private const int MaxJsonBytes = 1024 * 1024;
        private const long MaxAudioBytes = 8L * 1024 * 1024;

        /// <summary>Map the pet's emotion word onto a Qwen instruction sentence.</summary>
        public static string InstructionFor(string emotion)
        {
            switch ((emotion ?? "").Trim().ToLowerInvariant())
            {
                case "happy": return "用轻快开心的语气说。";
                case "excited": return "用兴奋雀跃的语气说，语速稍快。";
                case "curious": return "用好奇的语气说。";
                case "surprised": return "用惊讶的语气说。";
                case "sad": return "用低落的语气说，语速稍慢。";
                case "angry": return "用有点生气的语气说。";
                case "calm": return "用温柔平静的语气说。";
                case "puzzled": return "用困惑的语气说。";
                default: return "用自然轻快的语气说。";
            }
        }

        private static string CachePath(string model, string voice, string instruction, string text, int volume)
        {
            string raw = "qwen|" + model + "|" + voice + "|" + instruction + "|" + volume.ToString(CultureInfo.InvariantCulture) + "|" + text;
            using (SHA1 sha = SHA1.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(raw));
                StringBuilder name = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++) name.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
                string directory = AzureTts.CacheDir();
                return directory == null ? null : Path.Combine(directory, "qwen-" + name.ToString() + ".wav");
            }
        }

        /// <summary>
        /// Render one line to a cached WAV. Returns false with an error tag on any
        /// failure; the caller then falls back to the local voice.
        /// </summary>
        public static bool Synthesize(string text, string model, string voice, string instruction,
            string endpoint, string key, int volume, int timeoutMs, out byte[] audio, out string error)
        {
            audio = null;
            error = null;
            if (text == null) text = "";
            if (text.Trim() == "") { error = "qwen-empty-text"; return false; }
            if (string.IsNullOrEmpty(key)) { error = "qwen-no-key"; return false; }
            if (string.IsNullOrEmpty(model)) model = DefaultModel;
            if (string.IsNullOrEmpty(voice)) voice = DefaultVoice;
            if (string.IsNullOrEmpty(endpoint)) endpoint = DefaultEndpoint;

            Uri uri;
            if (!Uri.TryCreate(endpoint, UriKind.Absolute, out uri) || uri.Scheme != "https")
            {
                error = "qwen-invalid-endpoint";
                return false;
            }

            string cached = CachePath(model, voice, instruction, text, volume);
            try
            {
                if (cached != null && File.Exists(cached) && new FileInfo(cached).Length <= MaxAudioBytes)
                {
                    audio = File.ReadAllBytes(cached);
                    if (AzureTts.DurationMs(audio) > 0) return true;
                }
            }
            catch { /* fall through to a fresh request */ }

            // .NET Framework defaults to SSL3|TLS1 on many machines; the service
            // only speaks TLS 1.2+.
            try { ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; } catch { }

            string body = BuildRequestJson(model, voice, instruction, text, volume);
            string audioUrl;
            error = PostSynth(uri, key, body, Math.Max(3000, timeoutMs), out audioUrl);
            if (error != null) return false;

            error = DownloadAudio(audioUrl, Math.Max(3000, timeoutMs), out audio);
            if (error != null) return false;

            // The service may send 0x7FFFFFFF-style placeholder lengths; fix them
            // before the bytes are measured, cached or handed to winmm.
            if (audio != null) AzureTts.NormalizeWavHeader(audio);
            if (audio == null || AzureTts.DurationMs(audio) <= 0)
            {
                audio = null;
                error = "qwen-invalid-audio";
                return false;
            }
            try
            {
                if (cached != null)
                using (FileStream file = new FileStream(cached, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    file.Write(audio, 0, audio.Length);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }

            return true;
        }

        private static string BuildRequestJson(string model, string voice, string instruction, string text, int volume)
        {
            Dictionary<string, object> input = new Dictionary<string, object>(StringComparer.Ordinal);
            input["text"] = text;
            input["voice"] = voice;
            input["format"] = "wav";
            input["sample_rate"] = 24000;
            input["volume"] = Math.Max(0, Math.Min(100, volume));
            if (!string.IsNullOrEmpty(instruction)) input["instruction"] = instruction;

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["model"] = model;
            payload["input"] = input;
            return Encoding.UTF8.GetString(Protocol.EncodeJson(payload));
        }

        /// <summary>POST the synthesis request; returns null on success and fills the audio URL.</summary>
        private static string PostSynth(Uri uri, string key, string body, int timeoutMs, out string audioUrl)
        {
            audioUrl = null;
            HttpWebRequest request = null;
            try
            {
                request = (HttpWebRequest)WebRequest.Create(uri);
                request.Method = "POST";
                request.Proxy = null;
                request.Timeout = timeoutMs;
                request.ReadWriteTimeout = timeoutMs;
                request.ContentType = "application/json; charset=utf-8";
                request.UserAgent = AppInfo.UserAgent;
                request.Headers["Authorization"] = "Bearer " + key;
                byte[] bytes = Encoding.UTF8.GetBytes(body);
                request.ContentLength = bytes.Length;
                using (Stream stream = request.GetRequestStream())
                {
                    stream.Write(bytes, 0, bytes.Length);
                }
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    int status = (int)response.StatusCode;
                    if (status < 200 || status >= 300)
                    {
                        Log.Warn("speech", "qwen http-" + status + " request=" + DescribeRequest(body));
                        return HttpError(status);
                    }
                    string json;
                    using (Stream rs = response.GetResponseStream())
                        json = ReadText(rs, MaxJsonBytes);
                    return ParseAudioUrl(json, out audioUrl);
                }
            }
            catch (WebException ex)
            {
                HttpWebResponse failed = ex.Response as HttpWebResponse;
                if (failed == null)
                {
                    Log.Warn("speech", "qwen network: " + ex.Status.ToString());
                    return "qwen-network";
                }
                int status = (int)failed.StatusCode;
                DumpFailedRequest(body);
                try
                {
                    // The body names the exact problem (InvalidParameter, voice/
                    // model mismatch, quota) and is worth keeping in the log.
                    string detail = ReadText(failed.GetResponseStream(), 4096);
                    if (!string.IsNullOrEmpty(detail)) Log.Warn("speech", "qwen http-" + status + ": " + detail);
                    else Log.Warn("speech", "qwen http-" + status + " (empty body)");
                }
                catch (Exception readError)
                {
                    Log.Warn("speech", "qwen http-" + status + " body unreadable: " + readError.GetType().Name);
                }
                try { failed.Close(); } catch { }
                return HttpError(status);
            }
            catch (Exception ex)
            {
                Log.Warn("speech", "qwen failed: " + ex.GetType().Name);
                return "qwen-exception";
            }
        }

        private static string ParseAudioUrl(string json, out string audioUrl)
        {
            audioUrl = null;
            object parsed;
            string parseError;
            if (!Json.TryParse(json, out parsed, out parseError))
            {
                Log.Warn("speech", "qwen json: " + parseError);
                return "qwen-bad-json";
            }
            IDictionary<string, object> root = Json.AsObject(parsed);
            if (root == null) return "qwen-bad-json";
            object outputRaw;
            if (!Json.TryGet(root, "output", out outputRaw)) return "qwen-no-output";
            IDictionary<string, object> output = Json.AsObject(outputRaw);
            if (output == null) return "qwen-no-output";
            object audioRaw;
            if (!Json.TryGet(output, "audio", out audioRaw)) return "qwen-no-audio";
            IDictionary<string, object> audio = Json.AsObject(audioRaw);
            if (audio == null) return "qwen-no-audio";
            audioUrl = Json.GetString(audio, "url", "");
            if (string.IsNullOrEmpty(audioUrl)) return "qwen-no-url";
            return null;
        }

        private static string DownloadAudio(string url, int timeoutMs, out byte[] audio)
        {
            audio = null;
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return "qwen-bad-audio-url";
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(uri);
                request.Method = "GET";
                request.Proxy = null;
                request.Timeout = timeoutMs;
                request.ReadWriteTimeout = timeoutMs;
                request.UserAgent = AppInfo.UserAgent;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    int status = (int)response.StatusCode;
                    if (status < 200 || status >= 300) return "qwen-audio-http-" + status.ToString(CultureInfo.InvariantCulture);
                    using (Stream rs = response.GetResponseStream())
                    using (MemoryStream buffer = new MemoryStream())
                    {
                        byte[] chunk = new byte[16384];
                        int count;
                        while (rs != null && (count = rs.Read(chunk, 0, chunk.Length)) > 0)
                        {
                            if (buffer.Length + count > MaxAudioBytes) return "qwen-audio-too-large";
                            buffer.Write(chunk, 0, count);
                        }
                        audio = buffer.ToArray();
                    }
                }
                return null;
            }
            catch (WebException ex)
            {
                HttpWebResponse failed = ex.Response as HttpWebResponse;
                if (failed != null)
                {
                    int status = (int)failed.StatusCode;
                    try { failed.Close(); } catch { }
                    return "qwen-audio-http-" + status.ToString(CultureInfo.InvariantCulture);
                }
                Log.Warn("speech", "qwen audio network: " + ex.Status.ToString());
                return "qwen-audio-network";
            }
            catch (Exception ex)
            {
                Log.Warn("speech", "qwen audio failed: " + ex.GetType().Name);
                return "qwen-audio-exception";
            }
        }

        private static string HttpError(int status)
        {
            return "qwen-http-" + status.ToString(CultureInfo.InvariantCulture);
        }

        private static void DumpFailedRequest(string body)
        {
            // Opt-in only: the body carries the spoken line, so it is written to a
            // file solely while diagnosing with DSH_PET_TTS_DEBUG=1.
            try
            {
                if (Environment.GetEnvironmentVariable("DSH_PET_TTS_DEBUG") != "1") return;
                string dir = AzureTts.CacheDir();
                if (string.IsNullOrEmpty(dir)) return;
                string path = Path.Combine(dir, "qwen-request-debug.json");
                if (File.Exists(path)) return;
                File.WriteAllText(path, body, Encoding.UTF8);
            }
            catch { }
        }

        /// <summary>The request parameters that shaped a failed call; the text is deliberately left out.</summary>
        private static string DescribeRequest(string body)
        {
            try
            {
                object parsed;
                string parseError;
                if (!Json.TryParse(body, out parsed, out parseError)) return "(unparsed)";
                IDictionary<string, object> root = Json.AsObject(parsed);
                if (root == null) return "(unparsed)";
                object inputRaw;
                IDictionary<string, object> input = Json.TryGet(root, "input", out inputRaw) ? Json.AsObject(inputRaw) : null;
                if (input == null) return "(no input)";
                return "model=" + Json.GetString(root, "model", "")
                    + " voice=" + Json.GetString(input, "voice", "")
                    + " format=" + Json.GetString(input, "format", "")
                    + " sampleRate=" + Json.GetLong(input, "sample_rate", 0).ToString(CultureInfo.InvariantCulture)
                    + " volume=" + Json.GetLong(input, "volume", 0).ToString(CultureInfo.InvariantCulture)
                    + " instruction=" + Json.GetString(input, "instruction", "");
            }
            catch
            {
                return "(unparsed)";
            }
        }

        /// <summary>Read at most `cap` bytes of UTF-8 text; never throws on a short read.</summary>
        private static string ReadText(Stream stream, int cap)
        {
            if (stream == null) return "";
            using (MemoryStream buffer = new MemoryStream())
            {
                byte[] chunk = new byte[8192];
                int count;
                while ((count = stream.Read(chunk, 0, chunk.Length)) > 0)
                {
                    if (buffer.Length + count > cap) break;
                    buffer.Write(chunk, 0, count);
                }
                return Encoding.UTF8.GetString(buffer.ToArray());
            }
        }
    }
}
