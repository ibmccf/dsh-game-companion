using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace DshPet
{
    /// <summary>
    /// The "boing" a click makes. Synthesized once, cached next to the TTS lines:
    /// a short falling sine with an exponential tail reads as a soft squash, and
    /// it costs no asset and no license question.
    /// </summary>
    internal static class ClickSound
    {
        private static readonly byte[] Audio = BuildWav();
        private static int _playing;
        private static bool _warned;

        internal static bool PlayTest()
        {
            GCHandle pin = GCHandle.Alloc(Audio, GCHandleType.Pinned);
            try { return AzureTts.PlayClick(pin.AddrOfPinnedObject()); }
            finally { pin.Free(); }
        }

        public static void Play()
        {
            if (Interlocked.Exchange(ref _playing, 1) != 0) return;
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    if (!PlayTest() && !_warned)
                    {
                        _warned = true;
                        Log.Warn("sound", "click playback declined by Windows (output unavailable or another sound is playing)");
                    }
                }
                finally
                {
                    Interlocked.Exchange(ref _playing, 0);
                }
            });
        }

        /// <summary>220 ms, 24 kHz mono 16-bit, 1100 Hz falling to 320 Hz.</summary>
        private static byte[] BuildWav()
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
            byte[] wav = new byte[header.Length + pcm.Length];
            Buffer.BlockCopy(header, 0, wav, 0, header.Length);
            Buffer.BlockCopy(pcm, 0, wav, header.Length, pcm.Length);
            return wav;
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
