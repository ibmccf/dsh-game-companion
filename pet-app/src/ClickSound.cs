using System;
using System.Globalization;
using System.IO;

namespace DshPet
{
    /// <summary>
    /// The "boing" a click makes. Synthesized once, cached next to the TTS lines:
    /// a short falling sine with an exponential tail reads as a soft squash, and
    /// it costs no asset and no license question.
    /// </summary>
    internal static class ClickSound
    {
        private static string _path;
        private static bool _failed;
        private static bool _warned;
        /// <summary>Render the wav up front so the first click is not silent.</summary>
        public static void Warmup()
        {
            if (_failed) return;
            if (_path == null)
            {
                _path = EnsureFile();
                if (_path == null)
                {
                    _failed = true;
                    Log.Warn("sound", "click.wav unavailable: " + (AzureTts.CacheDir() ?? "no cache dir"));
                }
            }
        }

        public static void Play()
        {
            try
            {
                if (_failed) return;
                if (_path == null || !File.Exists(_path))
                {
                    _path = EnsureFile();
                    if (_path == null)
                    {
                        _failed = true;
                        return;
                    }
                }
                if (!AzureTts.Play(_path) && !_warned)
                {
                    _warned = true;
                    Log.Warn("sound", "click.wav did not play (no audio output device?)");
                }
            }
            catch
            {
                _failed = true;
            }
        }

        private static string EnsureFile()
        {
            try
            {
                string dir = AzureTts.CacheDir();
                string path = Path.Combine(dir, "click.wav");
                if (File.Exists(path) && new FileInfo(path).Length > 1024) return path;
                WriteWav(path);
                return File.Exists(path) ? path : null;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>220 ms, 24 kHz mono 16-bit, 1100 Hz falling to 320 Hz.</summary>
        private static void WriteWav(string path)
        {
            const int rate = 24000;
            const double seconds = 0.22;
            int samples = (int)(rate * seconds);
            int dataSize = samples * 2;
            byte[] header = new byte[44];
            WriteAscii(header, 0, "RIFF");
            WriteInt(header, 4, 36 + dataSize);
            WriteAscii(header, 8, "WAVEfmt ");
            WriteInt(header, 16, 16);
            WriteShort(header, 20, 1);
            WriteShort(header, 22, 1);
            WriteInt(header, 24, rate);
            WriteInt(header, 28, rate * 2);
            WriteShort(header, 32, 2);
            WriteShort(header, 34, 16);
            WriteAscii(header, 36, "data");
            WriteInt(header, 40, dataSize);

            byte[] pcm = new byte[dataSize];
            double phase = 0;
            for (int i = 0; i < samples; i++)
            {
                double t = (double)i / rate;
                double progress = t / seconds;
                double freq = 1100 - 780 * progress;
                phase += 2 * Math.PI * freq / rate;
                double envelope = Math.Exp(-9.0 * progress) * (1.0 - Math.Exp(-60.0 * t));
                double value = Math.Sin(phase) * envelope * 0.42;
                short sample = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, value * short.MaxValue));
                pcm[i * 2] = (byte)(sample & 0xFF);
                pcm[i * 2 + 1] = (byte)((sample >> 8) & 0xFF);
            }
            string temp = path + ".tmp";
            using (FileStream fs = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                fs.Write(header, 0, header.Length);
                fs.Write(pcm, 0, pcm.Length);
            }
            try { if (File.Exists(path)) File.Delete(path); } catch { }
            File.Move(temp, path);
            Log.Info("sound", "click.wav written " + new FileInfo(path).Length.ToString(CultureInfo.InvariantCulture) + " B");
        }

        private static void WriteAscii(byte[] buffer, int offset, string text)
        {
            for (int i = 0; i < text.Length; i++) buffer[offset + i] = (byte)text[i];
        }

        private static void WriteInt(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)(value & 0xFF);
            buffer[offset + 1] = (byte)((value >> 8) & 0xFF);
            buffer[offset + 2] = (byte)((value >> 16) & 0xFF);
            buffer[offset + 3] = (byte)((value >> 24) & 0xFF);
        }

        private static void WriteShort(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)(value & 0xFF);
            buffer[offset + 1] = (byte)((value >> 8) & 0xFF);
        }
    }
}
