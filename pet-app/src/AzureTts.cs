using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace DshPet
{
    /// <summary>
    /// Azure Speech synthesis (SSML) with an on-disk WAV cache, plus playback.
    ///
    /// The cache is what makes a cloud voice usable for a pet: the same short line
    /// ("嗯", "在呢") comes back in ~600 ms on the first ask and in ~0 ms after
    /// that. The emotion the plugin already sends is translated into an Azure
    /// `express-as` style here, so nothing above this class needs to know about
    /// SSML.
    /// </summary>
    internal static class AzureTts
    {
        /** Defaults chosen with zh-CN-XiaoyiNeural: a touch faster and brighter. */
        public const string DefaultRate = "+12%";
        public const string DefaultPitch = "+4Hz";
        public const string DefaultRegion = "eastasia";
        private const string OutputFormat = "riff-24khz-16bit-mono-pcm";

        private const int SND_ASYNC = 0x0001;
        private const int SND_NODEFAULT = 0x0002;
        private const int SND_MEMORY = 0x0004;
        private const int SND_NOSTOP = 0x0010;
        private static GCHandle _voiceBuffer;
        private static readonly object PlaybackGate = new object();

        [DllImport("winmm.dll", EntryPoint = "PlaySoundW")]
        private static extern bool PlaySoundBuffer(IntPtr sound, IntPtr module, int flags);

        internal static bool PlayClick(IntPtr data)
        {
            try { return PlaySoundBuffer(data, IntPtr.Zero, SND_MEMORY | SND_NODEFAULT | SND_NOSTOP); }
            catch { return false; }
        }

        internal static bool PlayVoice(byte[] wav)
        {
            lock (PlaybackGate)
            {
                StopVoiceBuffer();
                GCHandle pin = GCHandle.Alloc(wav, GCHandleType.Pinned);
                try
                {
                    if (!PlaySoundBuffer(pin.AddrOfPinnedObject(), IntPtr.Zero, SND_MEMORY | SND_ASYNC | SND_NODEFAULT)) return false;
                    _voiceBuffer = pin;
                    return true;
                }
                finally { if (!_voiceBuffer.IsAllocated) pin.Free(); }
            }
        }

        private static void StopVoiceBuffer()
        {
            if (!_voiceBuffer.IsAllocated) return;
            PlaySoundBuffer(IntPtr.Zero, IntPtr.Zero, 0);
            _voiceBuffer.Free();
        }

        public static void StopPlayback()
        {
            lock (PlaybackGate) { StopVoiceBuffer(); }
        }

        internal static string DataDir;

        /// <summary>Optional cache under the active profile.</summary>
        public static string CacheDir()
        {
            // DSH_PET_TTS_CACHE exists for tests and CI: a sandboxed run cannot
            // create folders under %LOCALAPPDATA%, and the cache must still work.
            string overrideDir = Environment.GetEnvironmentVariable("DSH_PET_TTS_CACHE");
            if (!string.IsNullOrEmpty(overrideDir) && AppPaths.Writable(overrideDir)) return overrideDir;

            if (string.IsNullOrEmpty(DataDir)) return null;
            string dir = Path.Combine(DataDir, "tts-cache");
            return AppPaths.Writable(dir) ? dir : null;
        }

        /// <summary>Map the pet's emotion word onto an Azure style, degree and pitch.</summary>
        public static void StyleFor(string emotion, out string style, out string degree, out string pitch)
        {
            switch ((emotion ?? "").Trim().ToLowerInvariant())
            {
                case "happy": style = "cheerful"; degree = "1.4"; pitch = "+4Hz"; return;
                case "excited": style = "cheerful"; degree = "1.9"; pitch = "+5Hz"; return;
                case "curious": style = "cheerful"; degree = "1.1"; pitch = "+3Hz"; return;
                case "surprised": style = "cheerful"; degree = "1.8"; pitch = "+7Hz"; return;
                case "sad": style = "sad"; degree = "1.3"; pitch = "+2Hz"; return;
                case "angry": style = "angry"; degree = "1.2"; pitch = "+3Hz"; return;
                case "calm": style = "gentle"; degree = "0.8"; pitch = "+3Hz"; return;
                case "puzzled": style = "serious"; degree = "0.9"; pitch = "+3Hz"; return;
                default: style = "gentle"; degree = "1.0"; pitch = DefaultPitch; return;
            }
        }

        private static string CachePath(string voice, string style, string degree, string pitch, string text)
        {
            string raw = voice + "|" + style + "|" + degree + "|" + DefaultRate + "|" + pitch + "|" + text;
            using (SHA1 sha = SHA1.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(raw));
                StringBuilder name = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++) name.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
                string directory = CacheDir();
                return directory == null ? null : Path.Combine(directory, name.ToString() + ".wav");
            }
        }

        /// <summary>
        /// Render one line to a cached WAV. Returns false with an error tag on any
        /// failure; the caller then falls back to the local voice.
        /// </summary>
        public static bool Synthesize(string text, string voice, string style, string degree, string pitch,
            string key, string region, int timeoutMs, out byte[] audio, out string error)
        {
            audio = null;
            error = null;
            if (text == null) text = "";
            if (text.Trim() == "")
            {
                error = "empty-text";
                return false;
            }
            if (string.IsNullOrEmpty(key))
            {
                error = "no-key";
                return false;
            }
            region = string.IsNullOrWhiteSpace(region) ? DefaultRegion : region.Trim().ToLowerInvariant();
            if (!System.Text.RegularExpressions.Regex.IsMatch(region, "\\A[a-z][a-z0-9]{0,31}\\z"))
            {
                error = "azure-invalid-region";
                return false;
            }

            string cached = CachePath(voice, style, degree, pitch, text);
            try
            {
                if (File.Exists(cached) && new FileInfo(cached).Length <= 8L * 1024 * 1024)
                {
                    audio = File.ReadAllBytes(cached);
                    if (DurationMs(audio) > 0) return true;
                }
            }
            catch { /* fall through to a fresh request */ }

            // .NET Framework's default is SSL3|TLS1 on many machines; Azure only speaks 1.2+.
            try
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            }
            catch { }
            string ssml = BuildSsml(text, voice, style, degree, pitch);
            string url = "https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1";
            HttpWebRequest request = null;
            try
            {
                request = (HttpWebRequest)WebRequest.Create(url);
                request.Method = "POST";
                request.Proxy = null;
                request.Timeout = Math.Max(3000, timeoutMs);
                request.ReadWriteTimeout = Math.Max(3000, timeoutMs);
                request.ContentType = "application/ssml+xml";
                request.UserAgent = AppInfo.UserAgent;
                request.Headers["Ocp-Apim-Subscription-Key"] = key;
                request.Headers["X-Microsoft-OutputFormat"] = OutputFormat;
                byte[] body = Encoding.UTF8.GetBytes(ssml);
                request.ContentLength = body.Length;
                using (Stream stream = request.GetRequestStream())
                {
                    stream.Write(body, 0, body.Length);
                }
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    int status = (int)response.StatusCode;
                    if (status < 200 || status >= 300)
                    {
                        error = "azure-http-" + status.ToString(CultureInfo.InvariantCulture);
                        return false;
                    }
                    using (Stream rs = response.GetResponseStream())
                    using (MemoryStream buffer = new MemoryStream())
                    {
                        byte[] chunk = new byte[16384];
                        int count;
                        while (rs != null && (count = rs.Read(chunk, 0, chunk.Length)) > 0)
                        {
                            if (buffer.Length + count > 8L * 1024 * 1024)
                            {
                                error = "azure-audio-too-large";
                                return false;
                            }
                            buffer.Write(chunk, 0, count);
                        }
                        audio = buffer.ToArray();
                    }
                    if (DurationMs(audio) <= 0)
                    {
                        error = "azure-invalid-audio";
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
            }
            catch (WebException ex)
            {
                HttpWebResponse failed = ex.Response as HttpWebResponse;
                if (failed != null)
                {
                    int status = (int)failed.StatusCode;
                    try { failed.Close(); } catch { }
                    error = "azure-http-" + status.ToString(CultureInfo.InvariantCulture);
                }
                else
                {
                    Log.Warn("speech", "azure network: " + ex.Status.ToString());
                    error = "azure-network";
                }
                return false;
            }
            catch (Exception ex)
            {
                Log.Warn("speech", "azure failed: " + ex.GetType().Name);
                error = "azure-exception";
                return false;
            }
        }

        private static string BuildSsml(string text, string voice, string style, string degree, string pitch)
        {
            StringBuilder ssml = new StringBuilder();
            ssml.Append("<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xmlns:mstts=\"https://www.w3.org/2001/mstts\" xml:lang=\"zh-CN\">");
            ssml.Append("<voice name=\"").Append(Escape(voice)).Append("\">");
            ssml.Append("<mstts:express-as style=\"").Append(Escape(style)).Append("\" styledegree=\"").Append(Escape(degree)).Append("\">");
            ssml.Append("<prosody rate=\"").Append(DefaultRate).Append("\" pitch=\"").Append(Escape(pitch)).Append("\">");
            ssml.Append(Escape(text));
            ssml.Append("</prosody></mstts:express-as></voice></speak>");
            return ssml.ToString();
        }

        private static string Escape(string value)
        {
            if (string.IsNullOrEmpty(value)) return "";
            return value.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");
        }

        /// <summary>
        /// Rewrite the RIFF/data lengths from the real byte count.
        ///
        /// Streaming WAV writers (the Qwen service does this) leave 0x7FFFFFFF-style
        /// placeholders in both headers. winmm and `DurationMs` then either stop
        /// early or reject the file outright, so a downloaded WAV is normalised
        /// once, before it is cached or played.
        /// </summary>
        public static bool NormalizeWavHeader(byte[] audio)
        {
            if (audio == null || audio.Length < 44) return false;
            if (Encoding.ASCII.GetString(audio, 0, 4) != "RIFF") return false;
            if (Encoding.ASCII.GetString(audio, 8, 4) != "WAVE") return false;
            long dataStart = -1;
            long dataBytes = 0;
            int position = 12;
            while (position + 8 <= audio.Length)
            {
                string id = Encoding.ASCII.GetString(audio, position, 4);
                long size = BitConverter.ToUInt32(audio, position + 4);
                long body = position + 8;
                if (id == "data")
                {
                    long remaining = audio.Length - body;
                    // A placeholder (or a zero) is replaced by what is actually there;
                    // a plausible value is kept as is.
                    dataStart = body;
                    dataBytes = size > 0 && size <= remaining ? size : remaining;
                    break;
                }
                // Chunks are word aligned: an odd payload carries one pad byte.
                position = (int)(body + size + (size % 2));
            }
            if (dataStart < 0 || dataBytes <= 0) return false;
            WriteUInt32(audio, 4, (uint)(audio.Length - 8));
            WriteUInt32(audio, (int)(dataStart - 4), (uint)dataBytes);
            return true;
        }

        private static void WriteUInt32(byte[] buffer, int offset, uint value)
        {
            buffer[offset] = (byte)(value & 0xFF);
            buffer[offset + 1] = (byte)((value >> 8) & 0xFF);
            buffer[offset + 2] = (byte)((value >> 16) & 0xFF);
            buffer[offset + 3] = (byte)((value >> 24) & 0xFF);
        }

        /// <summary>Length of a PCM WAV in milliseconds; 0 when the header is not readable.</summary>
        public static long DurationMs(byte[] audio)
        {
            try
            {
                using (MemoryStream fs = new MemoryStream(audio, false))
                using (BinaryReader reader = new BinaryReader(fs))
                {
                    if (fs.Length < 44) return 0;
                    if (new string(reader.ReadChars(4)) != "RIFF") return 0;
                    reader.ReadInt32();
                    if (new string(reader.ReadChars(4)) != "WAVE") return 0;
                    int byteRate = 0;
                    long dataSize = 0;
                    while (fs.Position + 8 <= fs.Length)
                    {
                        string id = new string(reader.ReadChars(4));
                        int size = reader.ReadInt32();
                        long chunkStart = fs.Position;
                        if (id == "data")
                        {
                            // A streaming header may announce more bytes than the
                            // file holds; the real payload is what remains.
                            long remaining = fs.Length - chunkStart;
                            dataSize = size > 0 && size <= remaining ? size : remaining;
                            break;
                        }
                        if (size < 0 || size > fs.Length - chunkStart) return 0;
                        if (id == "fmt " && size >= 16)
                        {
                            reader.ReadInt16();          // audio format
                            reader.ReadInt16();          // channels
                            reader.ReadInt32();          // sample rate
                            byteRate = reader.ReadInt32(); // byte rate
                        }
                        // Chunks are word aligned: every chunk starts at an even
                        // offset, so an odd payload carries one pad byte.
                        fs.Position = chunkStart + size + (size % 2);
                    }
                    if (byteRate <= 0 || dataSize <= 0) return 0;
                    return dataSize * 1000L / byteRate;
                }
            }
            catch
            {
                return 0;
            }
        }
    }
}
