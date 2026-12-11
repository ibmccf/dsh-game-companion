using System.Runtime.InteropServices;
using System.Runtime.Versioning;

internal static class CaptureFormat
{
    internal const ushort Channels = 2;
    internal const uint SampleRate = 48000;
    internal const uint ChannelMask = 3; // front left | front right
}

[SupportedOSPlatform("windows")]
internal sealed class ProcessLoopback : IDisposable
{
    private const string VirtualProcessDevice = @"VAD\Process_Loopback";
    private const uint Loopback = 0x00020000;
    private const uint EventCallback = 0x00040000;
    private static readonly Guid AudioClientId = typeof(IAudioClient).GUID;
    private static readonly Guid AudioCaptureClientId = typeof(IAudioCaptureClient).GUID;

    private readonly IAudioClient client;
    private readonly IAudioCaptureClient capture;
    private bool started;
    internal AutoResetEvent SamplesReady { get; }

    private ProcessLoopback(IAudioClient client, IAudioCaptureClient capture, AutoResetEvent samplesReady)
    {
        this.client = client;
        this.capture = capture;
        SamplesReady = samplesReady;
    }

    internal static ProcessLoopback Open(uint pid, CancellationToken stop, Action? checkRunning = null)
    {
        IAudioClient client = Activate(pid, stop, checkRunning);
        object? service = null;
        AutoResetEvent? samplesReady = null;
        try
        {
            const ushort bits = 32;
            const ushort align = CaptureFormat.Channels * (bits / 8);
            var format = new WaveFormatExtensible
            {
                FormatTag = 0xFFFE, // WAVE_FORMAT_EXTENSIBLE
                Channels = CaptureFormat.Channels,
                SampleRate = CaptureFormat.SampleRate,
                AverageBytesPerSecond = CaptureFormat.SampleRate * align,
                BlockAlign = align,
                BitsPerSample = bits,
                ExtraBytes = 22,
                ValidBitsPerSample = bits,
                ChannelMask = CaptureFormat.ChannelMask,
                SubFormat = new Guid("00000003-0000-0010-8000-00aa00389b71") // IEEE float
            };
            ProbeException.Check(client.Initialize(0, Loopback | EventCallback, 50_000_000, 0, in format, 0),
                "IAudioClient.Initialize");
            ProbeException.Check(client.GetService(in AudioCaptureClientId, out service), "IAudioClient.GetService");
            var capture = (IAudioCaptureClient?)service ?? throw ProbeException.NoInterface("IAudioClient.GetService");
            samplesReady = new AutoResetEvent(false);
            ProbeException.Check(client.SetEventHandle(samplesReady.SafeWaitHandle.DangerousGetHandle()), "IAudioClient.SetEventHandle");
            return new ProcessLoopback(client, capture, samplesReady);
        }
        catch
        {
            Release(service);
            Release(client);
            samplesReady?.Dispose();
            throw;
        }
    }

    private static unsafe IAudioClient Activate(uint pid, CancellationToken stop, Action? checkRunning)
    {
        // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK and PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE.
        var parameters = new ActivationParams { ActivationType = 1, TargetProcessId = pid, ProcessLoopbackMode = 0 };
        var variant = new PropVariant
        {
            Type = 65, // VT_BLOB
            Data = new PropVariant.Blob { Size = (uint)sizeof(ActivationParams), Bytes = &parameters }
        };
        var callback = new ActivationCompletion();
        IActivationOperation? operation = null;
        object? activated = null;
        try
        {
            ProbeException.Check(NativeMethods.ActivateAudioInterfaceAsync(VirtualProcessDevice, in AudioClientId,
                &variant, callback, out operation), "ActivateAudioInterfaceAsync");
            if (operation is null)
                throw ProbeException.NoInterface("ActivateAudioInterfaceAsync");
            if (checkRunning is null)
            {
                if (!callback.Completed.Task.Wait(TimeSpan.FromSeconds(10), stop)) throw ActivationTimeout();
            }
            else
            {
                var clock = System.Diagnostics.Stopwatch.StartNew();
                while (!callback.Completed.Task.Wait(50, stop))
                {
                    checkRunning();
                    if (clock.ElapsedMilliseconds >= 10_000) throw ActivationTimeout();
                }
                checkRunning();
            }
            ProbeException.Check(operation.GetActivateResult(out int result, out activated), "GetActivateResult");
            ProbeException.Check(result, "ActivateAudioInterfaceAsync.result");
            return (IAudioClient?)activated ?? throw ProbeException.NoInterface("ActivateAudioInterfaceAsync.result");
        }
        catch (EntryPointNotFoundException)
        {
            throw new ProbeException("ActivateAudioInterfaceAsync", unchecked((int)0x8007007F),
                "This Windows installation does not export ActivateAudioInterfaceAsync.");
        }
        catch (DllNotFoundException)
        {
            throw new ProbeException("ActivateAudioInterfaceAsync", unchecked((int)0x8007007E),
                "This Windows installation is missing mmdevapi.dll.");
        }
        catch
        {
            Release(activated);
            throw;
        }
        finally
        {
            Release(operation);
            GC.KeepAlive(callback); // Windows owns its COM reference until the async operation completes.
        }
    }

    private static ProbeException ActivationTimeout() => new("ActivateAudioInterfaceAsync.wait", unchecked((int)0x800705B4),
        "WASAPI did not complete process-loopback activation within 10 seconds.");

    internal bool ReadPcmPacket(PcmEncoder encoder, out uint frames) => ReadPacket(encoder.Encode, out frames);

    // Same packet lifecycle for any encoder: the 48 kHz stereo music tap only differs
    // in how one packet's float samples are turned into bytes.
    internal bool ReadPacket(Action<nint, uint, uint> encode, out uint frames)
    {
        frames = 0;
        ProbeException.Check(capture.GetNextPacketSize(out uint available), "IAudioCaptureClient.GetNextPacketSize");
        if (available == 0) return false;
        var hr = capture.GetBuffer(out nint data, out frames, out uint flags, out _, out _);
        ProbeException.Check(hr, "IAudioCaptureClient.GetBuffer");
        if (hr == 0x08890001) return false; // AUDCLNT_S_BUFFER_EMPTY
        try
        {
            encode(data, frames, flags);
        }
        finally
        {
            ProbeException.Check(capture.ReleaseBuffer(frames), "IAudioCaptureClient.ReleaseBuffer");
        }
        return true;
    }

    internal void Start()
    {
        ProbeException.Check(client.Start(), "IAudioClient.Start");
        started = true;
    }

    internal void Drain(ref Levels levels)
    {
        while (true)
        {
            ProbeException.Check(capture.GetNextPacketSize(out uint available), "IAudioCaptureClient.GetNextPacketSize");
            if (available == 0)
                return;
            var hr = capture.GetBuffer(out nint data, out uint frames, out uint flags, out _, out _);
            ProbeException.Check(hr, "IAudioCaptureClient.GetBuffer");
            if (hr == 0x08890001) // AUDCLNT_S_BUFFER_EMPTY; there is no buffer to release.
                return;
            try
            {
                levels.AddPacket(data, frames, flags);
            }
            finally
            {
                ProbeException.Check(capture.ReleaseBuffer(frames), "IAudioCaptureClient.ReleaseBuffer");
            }
        }
    }

    public void Dispose()
    {
        if (started)
            _ = client.Stop();
        Release(capture);
        Release(client);
        SamplesReady.Dispose();
    }

    private static void Release(object? wrapper)
    {
        // Each wrapper is local to this probe, which makes a single deterministic release appropriate.
        if (wrapper is not null)
            _ = Marshal.ReleaseComObject(wrapper);
    }
}

[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
public sealed class ActivationCompletion : IActivationCompletionHandler, IAgileObject
{
    internal TaskCompletionSource<bool> Completed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public int ActivateCompleted(nint operation)
    {
        // The caller holds the operation, and both threads are in the COM MTA.
        Completed.TrySetResult(true);
        return 0;
    }
}

internal struct Levels
{
    internal long Packets, Frames, SilentPackets, DiscontinuityPackets, TimestampErrorPackets, InvalidSamples;
    internal double Peak;
    private double sumOfSquares;
    internal readonly double Rms => Frames == 0 ? 0 : Math.Sqrt(sumOfSquares / (Frames * (double)CaptureFormat.Channels));

    internal unsafe void AddPacket(nint data, uint frames, uint flags)
    {
        ++Packets;
        Frames += frames;
        if ((flags & 1) != 0) ++DiscontinuityPackets;
        if ((flags & 4) != 0) ++TimestampErrorPackets;
        if ((flags & 2) != 0)
        {
            ++SilentPackets;
            return;
        }
        if (frames != 0 && data == 0)
            throw new ProbeException("IAudioCaptureClient.GetBuffer", unchecked((int)0x80004003),
                "WASAPI returned a non-silent packet with no sample pointer.");
        // Do not copy, emit, or retain sample data; the span is valid only until ReleaseBuffer.
        var samples = new ReadOnlySpan<float>((void*)data, checked((int)(frames * CaptureFormat.Channels)));
        foreach (var sample in samples)
        {
            if (!float.IsFinite(sample))
            {
                ++InvalidSamples; // Count as zero so corrupt data cannot produce non-finite JSON.
                continue;
            }
            var value = (double)sample;
            Peak = Math.Max(Peak, Math.Abs(value));
            sumOfSquares += value * value;
        }
    }
}
