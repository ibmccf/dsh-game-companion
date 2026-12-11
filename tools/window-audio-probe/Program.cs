using Microsoft.Win32.SafeHandles;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

internal static class Program
{
    private const string Usage = "Usage: WindowAudioProbe (--pid <decimal> | --hwnd <0xHEX-or-decimal>) [--interval-ms <250..60000>] [--measurements <positive-count>]";
    private const string PcmUsage = "Usage: WindowAudioProbe --pcm (--hwnd <0xHEX-or-decimal> [--expect-pid <decimal>] | --pid <decimal>)";
    private const string MusicTapUsage = "Usage: WindowAudioProbe --music-tap (--hwnd <0xHEX-or-decimal> [--expect-pid <decimal>] | --pid <decimal>)";
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    internal static int Main(string[] args)
    {
        // Keep the measurement parser and --pcm stdout protocol unchanged. Even malformed
        // PCM invocations never send JSON (or anything else except PCM) to stdout.
        // The music tap is a second, independent binary mode (48 kHz stereo s16le); it
        // must never share one stdout with --pcm, so asking for both is an error.
        if (args.Contains("--pcm", StringComparer.Ordinal) && args.Contains("--music-tap", StringComparer.Ordinal))
        {
            try
            {
                Console.Error.WriteLine(JsonSerializer.Serialize(ErrorRow(new ProbeException("arguments",
                    unchecked((int)0x80070057), $"--pcm and --music-tap have different stdout formats; run two processes. {PcmUsage} {MusicTapUsage}")), JsonOptions));
            }
            catch (IOException) { }
            return 2;
        }
        if (args.Contains("--music-tap", StringComparer.Ordinal)) return StartMusicTap(args);
        if (args.Contains("--pcm", StringComparer.Ordinal)) return StartPcm(args);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args is ["--help"] or ["-h"])
        {
            Console.WriteLine(Usage);
            Console.WriteLine("Capture the selected process and its descendants. Default: a measurement every 1000 ms until Ctrl+C or target exit.");
            Console.WriteLine("Stdout is newline-delimited JSON with aggregate levels only; no raw audio is recorded or sent.");
            Console.WriteLine(PcmUsage);
            Console.WriteLine("PCM mode requires piped stdout: raw signed little-endian 16-bit mono at 16000 Hz; lifecycle NDJSON goes to stderr.");
            Console.WriteLine(MusicTapUsage);
            Console.WriteLine("Music tap mode requires piped stdout: raw signed little-endian 16-bit stereo at 48000 Hz, written packet by packet (no resampling, gain or normalisation); lifecycle NDJSON goes to stderr.");
            return 0;
        }
        if (!TryParse(args, out var options, out var issue))
        {
            EmitError(new ProbeException("arguments", unchecked((int)0x80070057), $"{issue} {Usage}"));
            return 2;
        }
        if (!OperatingSystem.IsWindows())
        {
            EmitError(new ProbeException("platform", unchecked((int)0x80070032), "WASAPI process loopback requires Windows."));
            return 1;
        }
        using var stop = new CancellationTokenSource();
        ConsoleCancelEventHandler cancel = (_, e) => { e.Cancel = true; stop.Cancel(); };
        Console.CancelKeyPress += cancel;
        try
        {
            return Run(options, stop.Token);
        }
        finally
        {
            Console.CancelKeyPress -= cancel;
        }
    }

    private static int StartPcm(string[] args)
    {
        if (!OperatingSystem.IsWindows())
        {
            Console.Error.WriteLine(JsonSerializer.Serialize(ErrorRow(new ProbeException("platform",
                unchecked((int)0x80070032), "WASAPI process loopback requires Windows.")), JsonOptions));
            return 1;
        }
        return StartPcmOnWindows(args);
    }

    [SupportedOSPlatform("windows")]
    private static int StartPcmOnWindows(string[] args)
    {
        var pipes = new PcmPipes();
        try { pipes.ConfigureStatus(); }
        catch (ParentPipeClosedException) { return 0; }
        // Do not fall back to a synchronous write if stderr is a pipe we could not configure.
        catch (ProbeException) { return 1; }
        void Status(object row)
        {
            if (!pipes.TryWriteStatus(JsonSerializer.Serialize(row, JsonOptions))) throw new ParentPipeClosedException();
        }
        if (!TryParsePcm(args, out var options, out var issue))
        {
            try { Status(ErrorRow(new ProbeException("arguments", unchecked((int)0x80070057), $"{issue} {PcmUsage}"))); }
            catch (ParentPipeClosedException) { }
            return 2;
        }
        using var stop = new CancellationTokenSource();
        ConsoleCancelEventHandler cancel = (_, e) => { e.Cancel = true; stop.Cancel(); };
        Console.CancelKeyPress += cancel;
        try { return RunPcm(options, stop.Token, pipes, Status); }
        finally { Console.CancelKeyPress -= cancel; }
    }

    private static int StartMusicTap(string[] args)
    {
        if (!OperatingSystem.IsWindows())
        {
            try
            {
                Console.Error.WriteLine(JsonSerializer.Serialize(ErrorRow(new ProbeException("platform",
                    unchecked((int)0x80070032), "WASAPI process loopback requires Windows.")), JsonOptions));
            }
            catch (IOException) { }
            return 1;
        }
        return StartMusicTapOnWindows(args);
    }

    [SupportedOSPlatform("windows")]
    private static int StartMusicTapOnWindows(string[] args)
    {
        // One 20 ms block of 48 kHz stereo per write keeps backpressure granularity
        // equal to the 16 kHz path without touching it.
        var pipes = new PcmPipes(MusicTapEncoder.BlockBytes);
        try { pipes.ConfigureStatus(); }
        catch (ParentPipeClosedException) { return 0; }
        catch (ProbeException) { return 1; }
        void Status(object row)
        {
            if (!pipes.TryWriteStatus(JsonSerializer.Serialize(row, JsonOptions))) throw new ParentPipeClosedException();
        }
        if (!TryParseMusicTap(args, out var options, out var issue))
        {
            try { Status(ErrorRow(new ProbeException("arguments", unchecked((int)0x80070057), $"{issue} {MusicTapUsage}"))); }
            catch (ParentPipeClosedException) { }
            return 2;
        }
        using var stop = new CancellationTokenSource();
        ConsoleCancelEventHandler cancel = (_, e) => { e.Cancel = true; stop.Cancel(); };
        Console.CancelKeyPress += cancel;
        try { return RunMusicTap(options, stop.Token, pipes, Status); }
        finally { Console.CancelKeyPress -= cancel; }
    }

    [SupportedOSPlatform("windows")]
    private static int RunMusicTap(Options options, CancellationToken stop, PcmPipes pipes, Action<object> status)
    {
        Target? target = null;
        Totals totals = new();
        bool comInitialized = false;
        void CheckRunning()
        {
            stop.ThrowIfCancellationRequested();
            if (!pipes.ParentConnected()) throw new ParentPipeClosedException();
            if (target is not null && TargetEndRow(target, totals) is { } row) throw new TargetEndedException(row);
        }

        try
        {
            pipes.ConfigureAudio();
            CheckRunning();
            target = Target.Open(options);
            CheckRunning();
            ProbeException.Check(NativeMethods.CoInitializeEx(0, 0), "CoInitializeEx"); // COINIT_MULTITHREADED
            comInitialized = true;
            using var session = ProcessLoopback.Open(target.Info.Pid!.Value, stop, CheckRunning);
            var encoder = new MusicTapEncoder();
            CheckRunning();
            session.Start();
            CheckRunning();
            // The consumer must not assume a format: the tap announces its own.
            status(new
            {
                type = "ready", mode = "music-tap", hr = "0x00000000", target = target.Info, includeProcessTree = true,
                osVersion = Environment.OSVersion.Version.ToString(),
                format = new { encoding = "pcm_s16le", sampleRate = MusicTapEncoder.SampleRate,
                    channels = MusicTapEncoder.Channels, bitsPerSample = MusicTapEncoder.BitsPerSample }
            });

            WaitHandle[] handles = [stop.WaitHandle, target.ExitSignal, session.SamplesReady];
            while (true)
            {
                WaitHandle.WaitAny(handles, 50);
                CheckRunning();
                while (session.ReadPacket(encoder.Encode, out uint frames))
                {
                    totals.Packets++;
                    totals.Frames += frames;
                    pipes.WriteAudio(encoder.Packet, CheckRunning);
                    CheckRunning();
                }
            }
        }
        catch (ParentPipeClosedException)
        {
            End(StoppedRow("parent-pipe-closed", target?.Info, totals));
            return 0;
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            End(StoppedRow("interrupted", target?.Info, totals));
            return 0;
        }
        catch (TargetEndedException ex)
        {
            End(ex.Row);
            return 0;
        }
        catch (Exception ex)
        {
            if (target is not null && TargetEndRow(target, totals) is { } row)
            {
                End(row);
                return 0;
            }
            End(ErrorRow(ex, target?.Info, options));
            return 1;
        }
        finally
        {
            if (comInitialized) NativeMethods.CoUninitialize();
            target?.Dispose();
        }

        void End(object row)
        {
            try { status(row); }
            catch (ParentPipeClosedException) { }
        }
    }

    [SupportedOSPlatform("windows")]
    private static int RunPcm(Options options, CancellationToken stop, PcmPipes pipes, Action<object> status)
    {
        Target? target = null;
        Totals totals = new();
        bool comInitialized = false;
        void CheckRunning()
        {
            stop.ThrowIfCancellationRequested();
            if (!pipes.ParentConnected()) throw new ParentPipeClosedException();
            if (target is not null && TargetEndRow(target, totals) is { } row) throw new TargetEndedException(row);
        }

        try
        {
            pipes.ConfigureAudio();
            CheckRunning();
            target = Target.Open(options);
            CheckRunning();
            ProbeException.Check(NativeMethods.CoInitializeEx(0, 0), "CoInitializeEx"); // COINIT_MULTITHREADED
            comInitialized = true;
            using var session = ProcessLoopback.Open(target.Info.Pid!.Value, stop, CheckRunning);
            var encoder = new PcmEncoder();
            CheckRunning();
            session.Start();
            CheckRunning();
            status(new
            {
                type = "ready", hr = "0x00000000", target = target.Info, includeProcessTree = true,
                osVersion = Environment.OSVersion.Version.ToString(),
                format = new { encoding = "pcm_s16le", sampleRate = PcmEncoder.SampleRate,
                    channels = PcmEncoder.Channels, bitsPerSample = PcmEncoder.BitsPerSample }
            });

            WaitHandle[] handles = [stop.WaitHandle, target.ExitSignal, session.SamplesReady];
            while (true)
            {
                WaitHandle.WaitAny(handles, 50);
                CheckRunning();
                while (session.ReadPcmPacket(encoder, out uint frames))
                {
                    totals.Packets++;
                    totals.Frames += frames;
                    pipes.WriteAudio(encoder.Packet, CheckRunning);
                    CheckRunning();
                }
            }
        }
        catch (ParentPipeClosedException)
        {
            End(StoppedRow("parent-pipe-closed", target?.Info, totals));
            return 0;
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            End(StoppedRow("interrupted", target?.Info, totals));
            return 0;
        }
        catch (TargetEndedException ex)
        {
            End(ex.Row);
            return 0;
        }
        catch (Exception ex)
        {
            if (target is not null && TargetEndRow(target, totals) is { } row)
            {
                End(row);
                return 0;
            }
            End(ErrorRow(ex, target?.Info, options));
            return 1;
        }
        finally
        {
            if (comInitialized) NativeMethods.CoUninitialize();
            target?.Dispose();
        }

        void End(object row)
        {
            try { status(row); }
            catch (ParentPipeClosedException) { }
        }
    }

    [SupportedOSPlatform("windows")]
    private static int Run(Options options, CancellationToken stop)
    {
        Target? target = null;
        Totals totals = new();
        bool comInitialized = false;
        try
        {
            target = Target.Open(options);
            if (WriteTargetEnd(target, totals)) return 0;

            ProbeException.Check(NativeMethods.CoInitializeEx(0, 0), "CoInitializeEx"); // COINIT_MULTITHREADED
            comInitialized = true;
            using var session = ProcessLoopback.Open(target.Info.Pid!.Value, stop);
            if (WriteTargetEnd(target, totals)) return 0;
            stop.ThrowIfCancellationRequested();
            session.Start();
            var clock = Stopwatch.StartNew();

            Emit(new
            {
                type = "ready", hr = "0x00000000", target = target.Info, includeProcessTree = true,
                intervalMs = options.IntervalMs, osVersion = Environment.OSVersion.Version.ToString(),
                format = new
                {
                    encoding = "float32", sampleRate = CaptureFormat.SampleRate,
                    channels = CaptureFormat.Channels, channelMask = CaptureFormat.ChannelMask
                }
            });

            string reason = Measure(options, target, session, clock, stop, totals);
            if (reason != "target-ended") EmitStopped(reason, target.Info, totals);
            return 0;
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            EmitStopped("interrupted", target?.Info, totals);
            return 0;
        }
        catch (Exception ex)
        {
            if (target is not null && WriteTargetEnd(target, totals)) return 0;
            EmitError(ex, target?.Info, options);
            return 1;
        }
        finally
        {
            if (comInitialized) NativeMethods.CoUninitialize();
            target?.Dispose();
        }
    }

    [SupportedOSPlatform("windows")]
    private static string Measure(Options options, Target target, ProcessLoopback session, Stopwatch clock,
        CancellationToken stop, Totals totals)
    {
        WaitHandle[] handles = [stop.WaitHandle, target.ExitSignal, session.SamplesReady];
        long last = 0;
        long index = 0;
        Levels levels = default;
        while (true)
        {
            if (WriteTargetEnd(target, totals)) return "target-ended";
            if (stop.IsCancellationRequested) return "interrupted";

            // Drain on the audio event or a short polling deadline, still using only the process endpoint.
            long remaining = options.IntervalMs - (clock.ElapsedMilliseconds - last);
            WaitHandle.WaitAny(handles, (int)Math.Clamp(remaining, 0, 100));
            if (WriteTargetEnd(target, totals)) return "target-ended";
            if (stop.IsCancellationRequested) return "interrupted";

            long previousPackets = levels.Packets, previousFrames = levels.Frames;
            try
            {
                session.Drain(ref levels);
            }
            finally
            {
                totals.Packets += levels.Packets - previousPackets;
                totals.Frames += levels.Frames - previousFrames;
            }
            long now = clock.ElapsedMilliseconds;
            if (now - last < options.IntervalMs) continue;

            Emit(new
            {
                type = "measurement", index = ++index, elapsedMs = now, durationMs = now - last,
                peak = levels.Peak, rms = levels.Rms, levels.Packets, levels.Frames, levels.SilentPackets,
                levels.DiscontinuityPackets, levels.TimestampErrorPackets, levels.InvalidSamples,
                totalPackets = totals.Packets, totalFrames = totals.Frames
            });
            if (index == options.Measurements) return "measurement-limit";
            levels = default;
            last = now;
        }
    }

    [SupportedOSPlatform("windows")]
    private static bool WriteTargetEnd(Target target, Totals totals)
    {
        if (TargetEndRow(target, totals) is not { } row) return false;
        Emit(row);
        return true;
    }

    [SupportedOSPlatform("windows")]
    private static object? TargetEndRow(Target target, Totals totals)
    {
        if (target.ExitSignal.WaitOne(0))
            return new
            {
                type = "target-exited", target = target.Info, exitCode = target.ExitCode,
                totalPackets = totals.Packets, totalFrames = totals.Frames
            };
        if (!target.OwnsWindow())
            return new
            {
                type = "target-window-lost", target = target.Info,
                totalPackets = totals.Packets, totalFrames = totals.Frames
            };
        return null;
    }

    private static void EmitStopped(string reason, TargetInfo? target, Totals totals) => Emit(StoppedRow(reason, target, totals));
    private static object StoppedRow(string reason, TargetInfo? target, Totals totals) => new
    {
        type = "stopped", reason, target, totalPackets = totals.Packets, totalFrames = totals.Frames
    };

    private static void EmitError(Exception error, TargetInfo? target = null, Options? options = null) => Emit(ErrorRow(error, target, options));
    private static object ErrorRow(Exception error, TargetInfo? target = null, Options? options = null) => new
    {
        type = "error", stage = (error as ProbeException)?.Stage ?? "runtime",
        hr = $"0x{unchecked((uint)error.HResult):X8}", message = error.Message,
        target = target ?? (error as ProbeException)?.Target
            ?? (options is Options value ? new(value.Pid, FormatHwnd(value.Hwnd), null) : null)
    };

    private static void Emit(object value)
    {
        Console.WriteLine(JsonSerializer.Serialize(value, JsonOptions));
        Console.Out.Flush();
    }

    private static bool TryParse(string[] args, out Options options, out string issue)
    {
        options = new Options(null, 0, 1000, null);
        issue = "Choose exactly one target with --pid or --hwnd.";
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < args.Length; i += 2)
        {
            string flag = args[i];
            if (!seen.Add(flag) || i + 1 >= args.Length)
            {
                issue = $"Missing or repeated option: {flag}.";
                return false;
            }
            string value = args[i + 1];
            switch (flag)
            {
                case "--pid" when uint.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out uint pid) && pid != 0:
                    options = options with { Pid = pid };
                    break;
                case "--hwnd" when TryHwnd(value, out nint hwnd):
                    options = options with { Hwnd = hwnd };
                    break;
                case "--interval-ms" when int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out int ms)
                    && ms is >= 250 and <= 60000:
                    options = options with { IntervalMs = ms };
                    break;
                case "--measurements" when int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out int count)
                    && count > 0:
                    options = options with { Measurements = count };
                    break;
                default:
                    issue = $"Unknown option or invalid value for {flag}.";
                    return false;
            }
        }
        return options.Pid.HasValue ^ (options.Hwnd != 0);
    }

    private static bool TryParsePcm(string[] args, out Options options, out string issue)
    {
        options = new Options(null, 0, 1000, null);
        issue = "Choose exactly one target with --pid or --hwnd.";
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < args.Length; ++i)
        {
            string flag = args[i];
            if (!seen.Add(flag))
            {
                issue = $"Repeated option: {flag}.";
                return false;
            }
            if (flag == "--pcm") continue;
            if (++i >= args.Length)
            {
                issue = $"Missing value for {flag}.";
                return false;
            }
            string value = args[i];
            switch (flag)
            {
                case "--pid" when TryPid(value, out uint pid):
                    options = options with { Pid = pid };
                    break;
                case "--hwnd" when TryHwnd(value, out nint hwnd):
                    options = options with { Hwnd = hwnd };
                    break;
                case "--expect-pid" when TryPid(value, out uint expected):
                    options = options with { ExpectedPid = expected };
                    break;
                default:
                    issue = $"Unknown option or invalid value for {flag}.";
                    return false;
            }
        }
        if (options.ExpectedPid.HasValue && options.Hwnd == 0)
        {
            issue = "--expect-pid requires --hwnd.";
            return false;
        }
        return options.Pid.HasValue ^ (options.Hwnd != 0);
    }

    private static bool TryParseMusicTap(string[] args, out Options options, out string issue)
    {
        options = new Options(null, 0, 1000, null);
        issue = "Choose exactly one target with --pid or --hwnd.";
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < args.Length; ++i)
        {
            string flag = args[i];
            if (!seen.Add(flag))
            {
                issue = $"Repeated option: {flag}.";
                return false;
            }
            if (flag == "--music-tap") continue;
            if (++i >= args.Length)
            {
                issue = $"Missing value for {flag}.";
                return false;
            }
            string value = args[i];
            switch (flag)
            {
                case "--pid" when TryPid(value, out uint pid):
                    options = options with { Pid = pid };
                    break;
                case "--hwnd" when TryHwnd(value, out nint hwnd):
                    options = options with { Hwnd = hwnd };
                    break;
                case "--expect-pid" when TryPid(value, out uint expected):
                    options = options with { ExpectedPid = expected };
                    break;
                default:
                    issue = $"Unknown option or invalid value for {flag}.";
                    return false;
            }
        }
        if (options.ExpectedPid.HasValue && options.Hwnd == 0)
        {
            issue = "--expect-pid requires --hwnd.";
            return false;
        }
        return options.Pid.HasValue ^ (options.Hwnd != 0);
    }

    private static bool TryPid(string value, out uint pid) =>
        uint.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid != 0;

    private static bool TryHwnd(string value, out nint hwnd)
    {
        hwnd = 0;
        bool hex = value.StartsWith("0x", StringComparison.OrdinalIgnoreCase);
        if (!nuint.TryParse(hex ? value.AsSpan(2) : value.AsSpan(), hex ? NumberStyles.AllowHexSpecifier : NumberStyles.None,
            CultureInfo.InvariantCulture, out nuint raw) || raw == 0)
            return false;
        hwnd = unchecked((nint)raw);
        return true;
    }

    internal static string? FormatHwnd(nint hwnd) => hwnd == 0 ? null : $"0x{unchecked((nuint)hwnd):X}";
    private sealed class Totals { internal long Packets, Frames; }
    private sealed class TargetEndedException(object row) : Exception { internal object Row { get; } = row; }
}

internal readonly record struct Options(uint? Pid, nint Hwnd, int IntervalMs, int? Measurements, uint? ExpectedPid = null);
internal sealed record TargetInfo(uint? Pid, string? Hwnd, string? ProcessName);

[SupportedOSPlatform("windows")]
internal sealed class Target : IDisposable
{
    private readonly ProcessWaitHandle process;
    private readonly nint hwnd;
    private readonly uint threadId;
    internal TargetInfo Info { get; }
    internal WaitHandle ExitSignal => process;
    internal uint? ExitCode => NativeMethods.GetExitCodeProcess(process.SafeWaitHandle, out var code) ? code : null;

    private Target(SafeWaitHandle handle, TargetInfo info, nint hwnd, uint threadId)
    {
        process = new ProcessWaitHandle(handle);
        Info = info;
        this.hwnd = hwnd;
        this.threadId = threadId;
    }

    internal static Target Open(Options options)
    {
        uint pid = options.Pid.GetValueOrDefault();
        uint threadId = 0;
        var hwnd = options.Hwnd;
        if (hwnd != 0)
        {
            threadId = NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
            if (threadId == 0 || pid == 0)
                throw ProbeException.FromWin32("GetWindowThreadProcessId", 1400, "The selected HWND is not a live window.");
            if (options.ExpectedPid is uint expected && pid != expected)
                throw new ProbeException("target-pid-mismatch", unchecked((int)0x80070057),
                    $"The selected HWND belongs to PID {pid}, not the expected PID {expected}.",
                    new(pid, Program.FormatHwnd(hwnd), null));
        }
        const uint synchronize = 0x00100000;
        const uint queryLimitedInformation = 0x00001000;
        var handle = NativeMethods.OpenProcess(synchronize | queryLimitedInformation, false, pid);
        try
        {
            string? displayHwnd = Program.FormatHwnd(hwnd);
            if (handle.IsInvalid)
                throw ProbeException.FromWin32("OpenProcess", 87, $"Cannot open the selected PID {pid}.", new(pid, displayHwnd, null));
            var name = new StringBuilder(32768);
            uint length = (uint)name.Capacity;
            string? processName = NativeMethods.QueryFullProcessImageNameW(handle, 0, name, ref length)
                ? Path.GetFileName(name.ToString()) : null;
            return new Target(handle, new(pid, displayHwnd, processName), hwnd, threadId);
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    internal bool OwnsWindow() => hwnd == 0 ||
        (NativeMethods.GetWindowThreadProcessId(hwnd, out uint pid) == threadId && pid == Info.Pid);

    public void Dispose() => process.Dispose();

    private sealed class ProcessWaitHandle : WaitHandle
    {
        internal ProcessWaitHandle(SafeWaitHandle handle) => SafeWaitHandle = handle;
    }
}

internal sealed class ProbeException : Exception
{
    internal string Stage { get; }
    internal TargetInfo? Target { get; }

    internal ProbeException(string stage, int hr, string message, TargetInfo? target = null) : base(message)
    {
        Stage = stage;
        HResult = hr;
        Target = target;
    }

    internal static ProbeException NoInterface(string stage) => new(stage, unchecked((int)0x80004002),
        "WASAPI did not return the requested interface.");

    internal static void Check(int hr, string stage)
    {
        if (hr < 0) throw new ProbeException(stage, hr, $"{stage} failed (0x{unchecked((uint)hr):X8}).");
    }

    internal static ProbeException FromWin32(string stage, int fallback, string message, TargetInfo? target = null)
    {
        int error = Marshal.GetLastPInvokeError();
        if (error == 0) error = fallback;
        return new(stage, unchecked((int)0x80070000) | (error & 0xFFFF), message, target);
    }
}
