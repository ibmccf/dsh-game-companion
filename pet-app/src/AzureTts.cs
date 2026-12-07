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
        private const int SND_FILENAME = 0x00020000;
        private const int SND_PURGE = 0x0040;

        [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
        private static extern bool PlaySound(string sound, IntPtr module, int flags);

        /// <summary>Hard-stop whatever PlaySound is currently playing.</summary>
        public static void StopPlayback()
        {
            try { PlaySound(null, IntPtr.Zero, SND_PURGE); } catch { }
        }

        /// <summary>Play a WAV asynchronously; StopPlayback or the next Play ends it.</summary>
        public static bool Play(string path)
        {
            try { return PlaySound(path, IntPtr.Zero, SND_FILENAME | SND_ASYNC | SND_NODEFAULT); }
            catch { return false; }
        }

        /// <summary>Where rendered lines are kept between runs.</summary>
        public static string CacheDir()
        {
            // DSH_PET_TTS_CACHE exists for tests and CI: a sandboxed run cannot
            // create folders under %LOCALAPPDATA%, and the cache must still work.
            string overrideDir = Environment.GetEnvironmentVariable("DSH_PET_TTS_CACHE");
            if (!string.IsNullOrEmpty(overrideDir) && Usable(overrideDir)) return overrideDir;

            string root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrEmpty(root))
            {
                string dir = Path.Combine(Path.Combine(root, "dsh-standalone-pet"), "tts-cache");
                if (Usable(dir)) return dir;
            }
            // A locked-down profile can refuse %LOCALAPPDATA%; the temp folder is
            // the next best thing and keeps the click sound working.
            string fallback = Path.Combine(Path.GetTempPath(), "dsh-standalone-pet-tts-cache");
            Usable(fallback);
            return fallback;
        }

        /// <summary>True when a probe file can actually be written there.</summary>
        private static bool Usable(string dir)
        {
            try
            {
                Directory.CreateDirectory(dir);
                string probe = Path.Combine(dir, ".probe");
                using (FileStream fs = new FileStream(probe, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    fs.WriteByte(0);
                }
                File.Delete(probe);
                return true;
            }
            catch
            {
                return false;
            }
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
                return Path.Combine(CacheDir(), name.ToString() + ".wav");
            }
        }

        /// <summary>
        /// Render one line to a cached WAV. Returns false with an error tag on any
        /// failure; the caller then falls back to the local voice.
        /// </summary>
        public static bool Synthesize(string text, string voice, string style, string degree, string pitch,
            string key, string region, int timeoutMs, out string path, out string error)
        {
            path = null;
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
            if (string.IsNullOrEmpty(region)) region = DefaultRegion;

            string cached = CachePath(voice, style, degree, pitch, text);
            try
            {
                if (File.Exists(cached) && new FileInfo(cached).Length > 1024)
                {
                    path = cached;
                    return true;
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
                    string tmp = cached + ".part";
                    using (Stream rs = response.GetResponseStream())
                    using (FileStream fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        byte[] buffer = new byte[16384];
                        int read;
                        while (rs != null && (read = rs.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            fs.Write(buffer, 0, read);
                            if (fs.Length > 8L * 1024L * 1024L) break;
                        }
                    }
                    if (new FileInfo(tmp).Length < 1024)
                    {
                        try { File.Delete(tmp); } catch { }
                        error = "azure-empty-audio";
                        return false;
                    }
                    try { if (File.Exists(cached)) File.Delete(cached); } catch { }
                    File.Move(tmp, cached);
                    path = cached;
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

        /// <summary>Length of a PCM WAV in milliseconds; 0 when the header is not readable.</summary>
        public static long DurationMs(string path)
        {
            try
            {
                using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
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
                        if (id == "fmt ")
                        {
                            reader.ReadInt16();          // audio format
                            reader.ReadInt16();          // channels
                            reader.ReadInt32();          // sample rate
                            byteRate = reader.ReadInt32(); // byte rate
                        }
                        else if (id == "data")
                        {
                            dataSize = size;
                            break;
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
