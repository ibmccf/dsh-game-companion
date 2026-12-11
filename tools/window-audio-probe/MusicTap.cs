using System.Buffers.Binary;
using System.Runtime.Versioning;

// 音乐旁路用的第二路编码器：契约要求 stdout 直接是原始 s16le 48 kHz 立体声，
// 逐 packet 写出，不重采样、不整流、不归一化。16 kHz 单声道的 PcmEncoder 继续
// 只服务原来的 --pcm 路，两条路径互不共用输出缓冲，也就不会互相阻塞。
[SupportedOSPlatform("windows")]
internal sealed class MusicTapEncoder
{
    internal const int SampleRate = (int)CaptureFormat.SampleRate; // 48000，端点本来就是 48k
    internal const int Channels = (int)CaptureFormat.Channels;      // 2（front left | front right）
    internal const int BitsPerSample = 16;
    // 每次写 pipen 的最大块：20 ms 的 48 kHz 立体声 PCM（3840 字节）。
    internal const int BlockBytes = SampleRate * Channels * sizeof(short) / 50;
    // 进程回环端点不报告可用的 GetBufferSize，按 Initialize 申请的 5 秒上限分配。
    private const int MaxPacketFrames = SampleRate * 5;
    private readonly byte[] output = new byte[MaxPacketFrames * Channels * sizeof(short)];
    private int bytes;

    internal ReadOnlySpan<byte> Packet => output.AsSpan(0, bytes);

    internal unsafe void Encode(nint data, uint frames, uint flags)
    {
        bytes = 0;
        if (frames > MaxPacketFrames)
            throw new ProbeException("IAudioCaptureClient.GetBuffer", unchecked((int)0x80004005),
                "WASAPI returned more PCM frames than the music tap buffer can hold.");
        bool silent = (flags & 2) != 0; // AUDCLNT_BUFFERFLAGS_SILENT；此时不能读它的样本指针。
        if (!silent && frames != 0 && data == 0)
            throw new ProbeException("IAudioCaptureClient.GetBuffer", unchecked((int)0x80004003),
                "WASAPI returned a non-silent packet with no sample pointer.");
        int samples = checked((int)frames * Channels);
        var target = output.AsSpan(0, samples * sizeof(short));
        // 静音包也要写零：消费端的样本时钟必须与采集时钟一致，不能靠「少写」表达静音。
        var source = (float*)data;
        for (int i = 0; i < samples; ++i)
        {
            float value = silent ? 0f : source[i];
            double sample = Math.Round((float.IsFinite(value) ? (double)value : 0) * 32768.0);
            BinaryPrimitives.WriteInt16LittleEndian(target.Slice(i * sizeof(short)),
                (short)Math.Clamp(sample, short.MinValue, short.MaxValue));
        }
        bytes = samples * sizeof(short);
    }
}
