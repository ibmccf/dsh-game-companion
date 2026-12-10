using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;
using System.Text;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

internal static class NativeMethods
{
    [DllImport("ole32.dll", ExactSpelling = true)]
    internal static extern int CoInitializeEx(nint reserved, uint coInit);

    [DllImport("ole32.dll", ExactSpelling = true)]
    internal static extern void CoUninitialize();

    [DllImport("mmdevapi.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    internal static extern unsafe int ActivateAudioInterfaceAsync(string devicePath, in Guid iid,
        PropVariant* parameters, [MarshalAs(UnmanagedType.Interface)] IActivationCompletionHandler completion,
        out IActivationOperation? operation);

    [DllImport("user32.dll", ExactSpelling = true, SetLastError = true)]
    internal static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    internal static extern SafeWaitHandle OpenProcess(uint desiredAccess,
        [MarshalAs(UnmanagedType.Bool)] bool inheritHandle, uint pid);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool QueryFullProcessImageNameW(SafeWaitHandle process, uint flags,
        [Out] StringBuilder imageName, ref uint size);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool GetExitCodeProcess(SafeWaitHandle process, out uint exitCode);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    internal static extern nint GetStdHandle(int standardHandle);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    internal static extern uint GetFileType(nint handle);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool SetNamedPipeHandleState(nint pipe, in uint mode, nint maxCount, nint timeout);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool PeekNamedPipe(nint pipe, nint buffer, uint bufferSize, nint read, nint available, nint remaining);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern unsafe bool WriteFile(nint file, byte* buffer, uint bytes, out uint written, nint overlapped);
}

// Native VT_BLOB PROPVARIANT: the union begins at offset 8 on both architectures.
[StructLayout(LayoutKind.Sequential)]
internal unsafe struct PropVariant
{
    internal ushort Type;
    private ushort reserved1, reserved2, reserved3;
    internal Blob Data;

    [StructLayout(LayoutKind.Sequential)]
    internal struct Blob
    {
        internal uint Size;
        internal ActivationParams* Bytes;
    }
}

[StructLayout(LayoutKind.Sequential)]
internal struct ActivationParams
{
    internal int ActivationType;
    internal uint TargetProcessId;
    internal int ProcessLoopbackMode;
}

[StructLayout(LayoutKind.Sequential, Pack = 1)]
internal struct WaveFormatExtensible
{
    internal ushort FormatTag;
    internal ushort Channels;
    internal uint SampleRate;
    internal uint AverageBytesPerSecond;
    internal ushort BlockAlign;
    internal ushort BitsPerSample;
    internal ushort ExtraBytes;
    internal ushort ValidBitsPerSample;
    internal uint ChannelMask;
    internal Guid SubFormat;
}

[ComVisible(true)]
[Guid("41D949AB-9862-444A-80F6-C261334DA5EB")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IActivationCompletionHandler
{
    [PreserveSig] int ActivateCompleted(nint operation);
}

[ComVisible(true)]
[Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAgileObject { }

[ComImport]
[Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IActivationOperation
{
    [PreserveSig] int GetActivateResult(out int activationResult, [MarshalAs(UnmanagedType.IUnknown)] out object? activated);
}

[ComImport]
[Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioClient
{
    [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity,
        in WaveFormatExtensible format, nint sessionId);
    // Keep these slots even though process loopback does not query an endpoint or its mix format.
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint frames);
    [PreserveSig] int IsFormatSupported(int shareMode, nint format, out nint closestMatch);
    [PreserveSig] int GetMixFormat(out nint format);
    [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(nint handle);
    [PreserveSig] int GetService(in Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object? service);
}

[ComImport]
[Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioCaptureClient
{
    [PreserveSig] int GetBuffer(out nint data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
}
