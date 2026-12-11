using System.Buffers.Binary;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

// Process-loopback remains at 48 kHz float stereo; the pipe only carries 16 kHz PCM.
internal sealed class PcmEncoder
{
    internal const int SampleRate = 16000;
    internal const int Channels = 1;
    internal const int BitsPerSample = 16;
    private const int Decimation = (int)CaptureFormat.SampleRate / SampleRate;
    // The process-loopback endpoint does not report a usable GetBufferSize. Allow up to
    // the five seconds of audio requested at Initialize without allocating from packet metadata.
    private const int MaxPacketFrames = (int)CaptureFormat.SampleRate * 5;
    private readonly byte[] output = new byte[(MaxPacketFrames / Decimation + 1) * sizeof(short)];
    private int count;
    private double sum;
    private int bytes;
    internal ReadOnlySpan<byte> Packet => output.AsSpan(0, bytes);

    internal unsafe void Encode(nint data, uint frames, uint flags)
    {
        bytes = 0;
        if (frames > MaxPacketFrames)
            throw new ProbeException("IAudioCaptureClient.GetBuffer", unchecked((int)0x80004005),
                "WASAPI returned more PCM frames than the capture buffer can hold.");
        bool silent = (flags & 2) != 0; // AUDCLNT_BUFFERFLAGS_SILENT; do not inspect its sample pointer.
        if (!silent && frames != 0 && data == 0)
            throw new ProbeException("IAudioCaptureClient.GetBuffer", unchecked((int)0x80004003),
                "WASAPI returned a non-silent packet with no sample pointer.");
        var samples = (float*)data;
        for (int i = 0; i < frames; ++i)
        {
            if (!silent)
            {
                float left = *samples++, right = *samples++;
                sum += ((float.IsFinite(left) ? (double)left : 0) + (float.IsFinite(right) ? (double)right : 0)) / 2;
            }
            // A box filter before 3:1 decimation smooths adjacent frames. Carry the phase across
            // packet boundaries, including WASAPI-supplied silence, so the frame count stays exact.
            if (++count != Decimation) continue;
            double sample = Math.Round(sum * (32768.0 / Decimation));
            BinaryPrimitives.WriteInt16LittleEndian(output.AsSpan(bytes),
                (short)Math.Clamp(sample, short.MinValue, short.MaxValue));
            bytes += sizeof(short);
            count = 0;
            sum = 0;
        }
    }
}

[SupportedOSPlatform("windows")]
internal sealed class PcmPipes
{
    private const uint FileTypePipe = 3;
    private const uint PipeNowait = 1;
    private const int WriteTimeoutMs = 1000;
    // At most 20 ms of PCM per write. No userland FIFO and no flushing/draining the kernel pipe.
    private const int BlockBytes = PcmEncoder.SampleRate * sizeof(short) / 50;
    // The music tap reuses this pipe plumbing with its own 20 ms block (48 kHz stereo
    // is 6x wider); the default keeps the 16 kHz --pcm path byte-for-byte identical.
    private readonly int blockBytes;
    private readonly nint stdin = NativeMethods.GetStdHandle(-10);
    private readonly nint stdout = NativeMethods.GetStdHandle(-11);
    private readonly nint stderr = NativeMethods.GetStdHandle(-12);
    private bool statusIsPipe;

    internal PcmPipes(int blockBytes = BlockBytes) => this.blockBytes = blockBytes;

    internal void ConfigureStatus()
    {
        statusIsPipe = NativeMethods.GetFileType(stderr) == FileTypePipe;
        if (statusIsPipe) ConfigureNonblocking(stderr, "stderr");
    }

    internal void ConfigureAudio()
    {
        if (NativeMethods.GetFileType(stdout) != FileTypePipe)
            throw new ProbeException("stdout", unchecked((int)0x80070057), "PCM mode requires stdout to be an anonymous or named pipe.");
        ConfigureNonblocking(stdout, "stdout");
    }

    private static void ConfigureNonblocking(nint pipe, string stage)
    {
        uint mode = PipeNowait;
        if (!NativeMethods.SetNamedPipeHandleState(pipe, in mode, 0, 0))
        {
            int error = Marshal.GetLastPInvokeError();
            if (IsClosed(error)) throw new ParentPipeClosedException();
            throw ProbeException.FromWin32(stage, error, $"Cannot configure {stage} as a nonblocking pipe.");
        }
    }

    internal bool ParentConnected()
    {
        // Python holds the writer end of stdin open and never sends data. A zero-byte output
        // write checks its peer without emitting data (including during a no-packet interval).
        return (NativeMethods.GetFileType(stdin) != FileTypePipe ||
            NativeMethods.PeekNamedPipe(stdin, 0, 0, 0, 0, 0) || !IsClosed(Marshal.GetLastPInvokeError())) &&
            OutputConnected(stdout) && (!statusIsPipe || OutputConnected(stderr));
    }

    private static unsafe bool OutputConnected(nint pipe) =>
        NativeMethods.WriteFile(pipe, null, 0, out _, 0) || !IsClosed(Marshal.GetLastPInvokeError());

    internal bool TryWriteStatus(string json)
    {
        try
        {
            if (statusIsPipe)
                Write(stderr, Encoding.UTF8.GetBytes(json + "\n"), "stderr", null);
            else
            {
                Console.Error.WriteLine(json);
                Console.Error.Flush();
            }
            return true;
        }
        catch (IOException) { return false; }
        catch (ProbeException) { return false; }
    }

    internal void WriteAudio(ReadOnlySpan<byte> pcm, Action checkRunning)
    {
        while (!pcm.IsEmpty)
        {
            int length = Math.Min(blockBytes, pcm.Length);
            Write(stdout, pcm[..length], "stdout", checkRunning);
            pcm = pcm[length..];
        }
    }

    private static unsafe void Write(nint pipe, ReadOnlySpan<byte> bytes, string stage, Action? checkRunning)
    {
        long start = Stopwatch.GetTimestamp();
        while (!bytes.IsEmpty)
        {
            checkRunning?.Invoke();
            int error;
            fixed (byte* buffer = bytes)
            {
                if (NativeMethods.WriteFile(pipe, buffer, (uint)bytes.Length, out uint written, 0))
                {
                    bytes = bytes[(int)written..];
                    if (bytes.IsEmpty) return;
                    error = 0; // A full byte pipe can return success with zero bytes written.
                }
                else error = Marshal.GetLastPInvokeError();
            }
            if (IsClosed(error)) throw new ParentPipeClosedException();
            if (error != 0)
                throw ProbeException.FromWin32(stage, error, $"Writing to {stage} failed.");
            if (Stopwatch.GetElapsedTime(start).TotalMilliseconds >= WriteTimeoutMs)
                throw new ProbeException(stage, unchecked((int)0x800705B4), $"The parent did not drain {stage} within {WriteTimeoutMs} ms.");
            Thread.Sleep(5);
        }
    }

    private static bool IsClosed(int error) => error is 6 or 109 or 232 or 233; // Invalid/disconnected/broken pipe.
}

internal sealed class ParentPipeClosedException : IOException;
