using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Windows.Foundation;
using Windows.Graphics;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;

namespace WgcPs
{
    public sealed class WgcSessionInfo
    {
        public long Hwnd;
        public int Pid;
        public string Proc;
        public string Title;
        public int W;
        public int H;
    }

    public sealed class WgcFrameSample
    {
        public long Seq;
        public long T;
        public int W;
        public int H;
        public int PoolW;
        public int PoolH;
        public double MeanR;
        public double MeanG;
        public double MeanB;
        public string Hash;
        public long SampledAt;
        public bool Recreated;
        public long RecoveryMs;
        public int[] Grid;
        public string Title;
        public int Pid;
        public string Proc;
    }

    public sealed class WgcSaveResult
    {
        public bool Ok;
        public string Error;
        public long Bytes;
        public int W;
        public int H;
        public string Path;
        public int SampleId;
    }

    internal static class Native
    {
        [DllImport("combase.dll")] internal static extern int RoGetActivationFactory(IntPtr cls, ref Guid iid, out IntPtr factory);
        [DllImport("combase.dll", CharSet = CharSet.Unicode)] internal static extern int WindowsCreateString(string s, int len, out IntPtr h);
        [DllImport("combase.dll")] internal static extern int WindowsDeleteString(IntPtr h);
        [DllImport("d3d11.dll")] internal static extern int D3D11CreateDevice(IntPtr adapter, int driverType, IntPtr software, uint flags, IntPtr levels, uint count, uint sdk, out IntPtr device, out int level, out IntPtr context);
        [DllImport("d3d11.dll")] internal static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgiDevice, out IntPtr graphicsDevice);

        [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
        [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr hWnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] internal static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] internal static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern int GetClassNameW(IntPtr hWnd, StringBuilder text, int maxCount);
        [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        internal delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct POINT
        {
            public int X;
            public int Y;
        }

        [ComImport]
        [Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IGraphicsCaptureItemInterop
        {
            [PreserveSig] int CreateForWindow(IntPtr window, ref Guid iid, out IntPtr result);
            [PreserveSig] int CreateForMonitor(IntPtr monitor, ref Guid iid, out IntPtr result);
        }

        [ComImport]
        [Guid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMemoryBufferByteAccess
        {
            [PreserveSig] int GetBuffer(out IntPtr buffer, out uint capacity);
        }

        private static readonly Guid IID_Interop = new Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
        private static readonly Guid IID_Item = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
        private static readonly Guid IID_IDXGIDevice = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
        private static readonly Guid IID_MemoryBufferByteAccess = new Guid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D");
        private const string CaptureItemClassName = "Windows.Graphics.Capture.GraphicsCaptureItem";

        internal static GraphicsCaptureItem CreateItemForWindow(IntPtr hwnd)
        {
            IntPtr hs;
            int hr = WindowsCreateString(CaptureItemClassName, CaptureItemClassName.Length, out hs);
            if (hr != 0) throw new Exception("E_HSTRING 0x" + hr.ToString("X8"));
            Guid iid = IID_Interop;
            IntPtr factory;
            try { hr = RoGetActivationFactory(hs, ref iid, out factory); }
            finally { WindowsDeleteString(hs); }
            if (hr != 0) throw new Exception("E_ACTIVATION_FACTORY 0x" + hr.ToString("X8"));
            object factoryObject = Marshal.GetObjectForIUnknown(factory);
            try
            {
                IGraphicsCaptureItemInterop interop = (IGraphicsCaptureItemInterop)factoryObject;
                Guid itemIid = IID_Item;
                IntPtr itemPtr;
                int result = interop.CreateForWindow(hwnd, ref itemIid, out itemPtr);
                if (result != 0) throw new Exception("E_ITEM_CREATE 0x" + result.ToString("X8"));
                try { return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(itemPtr); }
                finally { if (itemPtr != IntPtr.Zero) Marshal.Release(itemPtr); }
            }
            finally
            {
                Marshal.Release(factory);
                try { Marshal.ReleaseComObject(factoryObject); } catch { }
            }
        }

        internal static IDirect3DDevice CreateDevice(out string detail)
        {
            IntPtr device;
            IntPtr context;
            int level;
            int hr = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0, IntPtr.Zero, 0, 7, out device, out level, out context);
            if (hr != 0) throw new Exception("E_D3D11_DEVICE 0x" + hr.ToString("X8"));
            try
            {
                IntPtr dxgi;
                Guid dxgiIid = IID_IDXGIDevice;
                hr = Marshal.QueryInterface(device, ref dxgiIid, out dxgi);
                if (hr != 0) throw new Exception("E_QI_IDXGI 0x" + hr.ToString("X8"));
                try
                {
                    IntPtr winrtDevice;
                    hr = CreateDirect3D11DeviceFromDXGIDevice(dxgi, out winrtDevice);
                    if (hr != 0) throw new Exception("E_WINRT_DEVICE 0x" + hr.ToString("X8"));
                    try { detail = "featureLevel=" + level + " driverType=hardware"; }
                    finally { }
                    return (IDirect3DDevice)Marshal.GetObjectForIUnknown(winrtDevice);
                }
                finally { Marshal.Release(dxgi); }
            }
            finally
            {
                if (device != IntPtr.Zero) Marshal.Release(device);
                if (context != IntPtr.Zero) Marshal.Release(context);
            }
        }

        internal static string GetWindowText(IntPtr hwnd)
        {
            StringBuilder sb = new StringBuilder(512);
            GetWindowTextW(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }

        internal static string GetClassName(IntPtr hwnd)
        {
            StringBuilder sb = new StringBuilder(256);
            GetClassNameW(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }

        internal static int[] GetRect(IntPtr hwnd)
        {
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return new int[] { 0, 0, 0, 0 };
            return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
        }

        internal static byte[] ReadBitmapPixels(SoftwareBitmap bitmap, out int stride, out int width, out int height)
        {
            stride = 0;
            width = bitmap.PixelWidth;
            height = bitmap.PixelHeight;
            using (BitmapBuffer buffer = bitmap.LockBuffer(BitmapBufferAccessMode.Read))
            using (IMemoryBufferReference reference = buffer.CreateReference())
            {
                BitmapPlaneDescription plane = buffer.GetPlaneDescription(0);
                stride = plane.Stride;
                int length = plane.Stride * plane.Height;
                byte[] bytes = new byte[length];
                IntPtr pointer = GetBufferPointer(reference);
                Marshal.Copy(new IntPtr(pointer.ToInt64() + plane.StartIndex), bytes, 0, length);
                return bytes;
            }
        }

        private static IntPtr GetBufferPointer(IMemoryBufferReference reference)
        {
            try
            {
                IMemoryBufferByteAccess access = (IMemoryBufferByteAccess)reference;
                IntPtr pointer;
                uint capacity;
                int hr = access.GetBuffer(out pointer, out capacity);
                if (hr != 0) throw new Exception("E_PIXEL_ACCESS 0x" + hr.ToString("X8"));
                return pointer;
            }
            catch (InvalidCastException)
            {
                IntPtr unknown = Marshal.GetIUnknownForObject(reference);
                try
                {
                    Guid iid = IID_MemoryBufferByteAccess;
                    IntPtr accessPtr;
                    int hr = Marshal.QueryInterface(unknown, ref iid, out accessPtr);
                    if (hr != 0) throw new Exception("E_PIXEL_ACCESS_QI 0x" + hr.ToString("X8"));
                    try
                    {
                        IMemoryBufferByteAccess access = (IMemoryBufferByteAccess)Marshal.GetObjectForIUnknown(accessPtr);
                        IntPtr pointer;
                        uint capacity;
                        access.GetBuffer(out pointer, out capacity);
                        return pointer;
                    }
                    finally { Marshal.Release(accessPtr); }
                }
                finally { Marshal.Release(unknown); }
            }
        }
    }

    public sealed class WgcSession : IDisposable
    {
        private readonly object _frameLock = new object();
        private readonly object _stateLock = new object();
        private IntPtr _hwnd;
        private IDirect3DDevice _device;
        private GraphicsCaptureItem _item;
        private Direct3D11CaptureFramePool _pool;
        private GraphicsCaptureSession _captureSession;
        private TypedEventHandler<Direct3D11CaptureFramePool, object> _frameHandler;
        private TypedEventHandler<GraphicsCaptureItem, object> _closedHandler;
        private SizeInt32 _poolSize;
        private int _bufferCount = 2;
        private Direct3D11CaptureFrame _pending;
        private Stopwatch _clock;
        private long _seq;
        private long _rawFrames;
        private long _recreateCount;
        private int _pendingResizeW;
        private int _pendingResizeH;
        private long _resizeDetectedAtMs = -1;
        private long _recreateDoneAtMs = -1;
        private bool _closed;
        private string _lastError;
        private byte[] _lastBgra;
        private int _lastW;
        private int _lastH;
        private int _lastStride;
        private int _contentW;
        private int _contentH;
        private bool _firstContent;
        private int _lastContentW;
        private int _lastContentH;
        private int _cachedPid;
        private string _cachedProc = "";
        private WgcSessionInfo _info;

        public WgcSessionInfo Info { get { return _info; } }
        public bool Closed { get { return _closed; } }
        public string LastError { get { return _lastError; } }
        public long RawFrames { get { return Interlocked.Read(ref _rawFrames); } }
        public long RecreateCount { get { return Interlocked.Read(ref _recreateCount); } }
        public long ElapsedMs { get { return _clock == null ? 0 : _clock.ElapsedMilliseconds; } }

        public string CurrentTitle()
        {
            return Native.GetWindowText(_hwnd);
        }

        public int CurrentPid()
        {
            uint pid;
            Native.GetWindowThreadProcessId(_hwnd, out pid);
            return (int)pid;
        }

        public bool TargetAlive()
        {
            return Native.IsWindow(_hwnd);
        }

        public bool TargetVisible()
        {
            return Native.IsWindow(_hwnd) && Native.IsWindowVisible(_hwnd) && !Native.IsIconic(_hwnd);
        }

        public WgcSessionInfo Start(long hwnd, int bufferCount)
        {
            _hwnd = new IntPtr(hwnd);
            _bufferCount = bufferCount < 2 ? 2 : bufferCount;
            _clock = Stopwatch.StartNew();

            string detail;
            _device = Native.CreateDevice(out detail);
            _item = Native.CreateItemForWindow(_hwnd);
            SizeInt32 size = _item.Size;
            _poolSize = size;

            _info = new WgcSessionInfo();
            _info.Hwnd = hwnd;
            uint pid;
            Native.GetWindowThreadProcessId(_hwnd, out pid);
            _info.Pid = (int)pid;
            _info.Proc = ProcessName(_info.Pid);
            _info.Title = Native.GetWindowText(_hwnd);
            _info.W = size.Width;
            _info.H = size.Height;
            _contentW = size.Width;
            _contentH = size.Height;

            _pool = Direct3D11CaptureFramePool.CreateFreeThreaded(_device, DirectXPixelFormat.B8G8R8A8UIntNormalized, _bufferCount, size);
            _frameHandler = new TypedEventHandler<Direct3D11CaptureFramePool, object>(OnFrameArrived);
            _pool.FrameArrived += _frameHandler;
            _captureSession = _pool.CreateCaptureSession(_item);
            try { _captureSession.IsCursorCaptureEnabled = false; } catch { }
            _closedHandler = new TypedEventHandler<GraphicsCaptureItem, object>(OnClosed);
            _item.Closed += _closedHandler;
            _captureSession.StartCapture();
            return _info;
        }

        public WgcFrameSample Sample()
        {
            if (_closed) return null;
            ApplyResize();
            Direct3D11CaptureFrame frame = null;
            lock (_frameLock)
            {
                frame = _pending;
                _pending = null;
            }
            if (frame == null) return null;
            using (frame)
            {
                SizeInt32 content = frame.ContentSize;
                if (content.Width <= 0 || content.Height <= 0) return null;
                SoftwareBitmap bitmap = null;
                SoftwareBitmap converted = null;
                try
                {
                    bitmap = CopySurfaceToBitmap(frame.Surface);
                    if (bitmap == null) return null;
                    SoftwareBitmap source = bitmap;
                    if (bitmap.BitmapPixelFormat != BitmapPixelFormat.Bgra8)
                    {
                        converted = SoftwareBitmap.Convert(bitmap, BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
                        source = converted;
                    }
                    int stride;
                    int bw;
                    int bh;
                    byte[] pixels = Native.ReadBitmapPixels(source, out stride, out bw, out bh);
                    if (pixels == null || bw <= 0 || bh <= 0) return null;
                    int cw = Math.Min(content.Width, bw);
                    int ch = Math.Min(content.Height, bh);
                    double meanR;
                    double meanG;
                    double meanB;
                    string hash;
                    int[] grid;
                    Stats.Compute(pixels, cw, ch, stride, out meanR, out meanG, out meanB, out hash, out grid);
                    uint livePid;
                    Native.GetWindowThreadProcessId(_hwnd, out livePid);
                    if ((int)livePid != _cachedPid)
                    {
                        _cachedPid = (int)livePid;
                        _cachedProc = ProcessName(_cachedPid);
                    }
                    string liveTitle = Native.GetWindowText(_hwnd);
                    lock (_stateLock)
                    {
                        _lastBgra = pixels;
                        _lastW = bw;
                        _lastH = bh;
                        _lastStride = stride;
                        _lastContentW = cw;
                        _lastContentH = ch;
                    }
                    WgcFrameSample sample = new WgcFrameSample();
                    sample.Seq = Interlocked.Increment(ref _seq);
                    sample.T = _clock.ElapsedMilliseconds;
                    sample.W = cw;
                    sample.H = ch;
                    sample.PoolW = _poolSize.Width;
                    sample.PoolH = _poolSize.Height;
                    sample.MeanR = meanR;
                    sample.MeanG = meanG;
                    sample.MeanB = meanB;
                    sample.Hash = hash;
                    sample.SampledAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    sample.Grid = grid;
                    sample.Title = liveTitle;
                    sample.Pid = (int)livePid;
                    sample.Proc = _cachedProc;
                    lock (_stateLock)
                    {
                        if (_recreateDoneAtMs >= 0 && _resizeDetectedAtMs >= 0)
                        {
                            sample.Recreated = true;
                            sample.RecoveryMs = _recreateDoneAtMs - _resizeDetectedAtMs;
                            _recreateDoneAtMs = -1;
                            _resizeDetectedAtMs = -1;
                        }
                    }
                    return sample;
                }
                catch (Exception e)
                {
                    _lastError = e.GetType().Name + ": " + e.Message;
                    return null;
                }
                finally
                {
                    if (converted != null) converted.Dispose();
                    if (bitmap != null) bitmap.Dispose();
                }
            }
        }

        public WgcSaveResult SavePng(string path, int maxWidth, bool crop, int[] rect, int sampleId)
        {
            WgcSaveResult result = new WgcSaveResult();
            result.SampleId = sampleId;
            byte[] pixels;
            int w;
            int h;
            int stride;
            int contentW;
            int contentH;
            lock (_stateLock)
            {
                pixels = _lastBgra;
                w = _lastW;
                h = _lastH;
                stride = _lastStride;
                contentW = _lastContentW;
                contentH = _lastContentH;
            }
            if (pixels == null || w <= 0 || h <= 0)
            {
                result.Error = "no-frame";
                return result;
            }
            // WGC content sits at (0,0) inside the frame texture; the extra border/shadow
            // padding is at the right/bottom edge only. Crop it so saved size == frame w/h.
            int outW = contentW > 0 ? contentW : w;
            int outH = contentH > 0 ? contentH : h;
            if (outW > w) outW = w;
            if (outH > h) outH = h;
            Bitmap image = null;
            Bitmap cropped = null;
            Bitmap scaled = null;
            try
            {
                image = new Bitmap(outW, outH, PixelFormat.Format32bppArgb);
                Rectangle all = new Rectangle(0, 0, outW, outH);
                BitmapData data = image.LockBits(all, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                try
                {
                    for (int y = 0; y < outH; y++)
                    {
                        Marshal.Copy(pixels, y * stride, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), outW * 4);
                    }
                }
                finally { image.UnlockBits(data); }

                Bitmap current = image;
                if (crop && rect != null && rect.Length == 4)
                {
                    Rectangle r = new Rectangle(rect[0], rect[1], rect[2], rect[3]);
                    Rectangle target = Rectangle.Intersect(all, r);
                    if (target.Width <= 0 || target.Height <= 0)
                    {
                        result.Error = "empty-crop";
                        return result;
                    }
                    cropped = image.Clone(target, PixelFormat.Format32bppArgb);
                    current = cropped;
                }
                if (maxWidth > 0 && current.Width > maxWidth)
                {
                    int newWidth = maxWidth;
                    int newHeight = (int)Math.Round(current.Height * (double)maxWidth / current.Width);
                    if (newHeight < 1) newHeight = 1;
                    scaled = new Bitmap(newWidth, newHeight, PixelFormat.Format32bppArgb);
                    using (Graphics g = Graphics.FromImage(scaled))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.SmoothingMode = SmoothingMode.HighQuality;
                        g.DrawImage(current, new Rectangle(0, 0, newWidth, newHeight));
                    }
                    current = scaled;
                }
                string full = Path.GetFullPath(path);
                string dir = Path.GetDirectoryName(full);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                current.Save(full, ImageFormat.Png);
                result.Ok = true;
                result.Path = full;
                result.W = current.Width;
                result.H = current.Height;
                result.Bytes = new FileInfo(full).Length;
                return result;
            }
            catch (Exception e)
            {
                result.Ok = false;
                result.Error = e.GetType().Name + ": " + e.Message;
                return result;
            }
            finally
            {
                if (scaled != null) scaled.Dispose();
                if (cropped != null) cropped.Dispose();
                if (image != null) image.Dispose();
            }
        }

        private static SoftwareBitmap CopySurfaceToBitmap(IDirect3DSurface surface)
        {
            SoftwareBitmap result = null;
            Exception error = null;
            IAsyncOperation<SoftwareBitmap> operation = SoftwareBitmap.CreateCopyFromSurfaceAsync(surface);
            using (ManualResetEventSlim done = new ManualResetEventSlim(false))
            {
                operation.Completed = delegate(IAsyncOperation<SoftwareBitmap> op, AsyncStatus status)
                {
                    try
                    {
                        if (status == AsyncStatus.Completed) result = op.GetResults();
                        else error = new Exception("E_SOFTWAREBITMAP_STATUS_" + status);
                    }
                    catch (Exception e) { error = e; }
                    finally { done.Set(); }
                };
                if (!done.Wait(5000)) throw new Exception("E_SOFTWAREBITMAP_TIMEOUT");
            }
            if (error != null) throw error;
            return result;
        }

        private void ApplyResize()
        {
            int w = 0;
            int h = 0;
            lock (_frameLock)
            {
                if (_pendingResizeW > 0 && _pendingResizeH > 0)
                {
                    w = _pendingResizeW;
                    h = _pendingResizeH;
                    _pendingResizeW = 0;
                    _pendingResizeH = 0;
                }
            }
            if (w <= 0 || h <= 0) return;
            try
            {
                SizeInt32 size = new SizeInt32();
                size.Width = w;
                size.Height = h;
                _pool.Recreate(_device, DirectXPixelFormat.B8G8R8A8UIntNormalized, _bufferCount, size);
                _poolSize = size;
                Interlocked.Increment(ref _recreateCount);
                lock (_stateLock) { _recreateDoneAtMs = _clock.ElapsedMilliseconds; }
            }
            catch (Exception e)
            {
                _lastError = "recreate: " + e.GetType().Name + ": " + e.Message;
            }
        }

        private void OnFrameArrived(Direct3D11CaptureFramePool sender, object args)
        {
            Direct3D11CaptureFrame frame = null;
            try { frame = sender.TryGetNextFrame(); }
            catch { return; }
            if (frame == null) return;
            SizeInt32 content = frame.ContentSize;
            lock (_frameLock)
            {
                if (_pending != null) _pending.Dispose();
                _pending = frame;
                Interlocked.Increment(ref _rawFrames);
                if (!_firstContent)
                {
                    _firstContent = true;
                    _contentW = content.Width;
                    _contentH = content.Height;
                }
                else if (content.Width != _contentW || content.Height != _contentH)
                {
                    _contentW = content.Width;
                    _contentH = content.Height;
                    _pendingResizeW = content.Width;
                    _pendingResizeH = content.Height;
                    if (_resizeDetectedAtMs < 0) _resizeDetectedAtMs = _clock.ElapsedMilliseconds;
                }
            }
        }

        private void OnClosed(GraphicsCaptureItem sender, object args)
        {
            _closed = true;
        }

        public void Stop()
        {
            try { if (_captureSession != null) _captureSession.Dispose(); } catch { }
            _captureSession = null;
            try
            {
                if (_pool != null)
                {
                    if (_frameHandler != null) _pool.FrameArrived -= _frameHandler;
                    _pool.Dispose();
                }
            }
            catch { }
            _pool = null;
            try { if (_item != null && _closedHandler != null) _item.Closed -= _closedHandler; } catch { }
            lock (_frameLock)
            {
                if (_pending != null) { _pending.Dispose(); _pending = null; }
            }
        }

        public void Dispose()
        {
            Stop();
            _device = null;
            _item = null;
        }

        private static string ProcessName(int pid)
        {
            try { return Process.GetProcessById(pid).ProcessName; } catch { return ""; }
        }
    }

    public static class WgcProbe
    {
        public static bool IsSupported()
        {
            try { return GraphicsCaptureSession.IsSupported(); }
            catch { return false; }
        }

        public static string ItemProbe(long hwnd)
        {
            try
            {
                GraphicsCaptureItem item = Native.CreateItemForWindow(new IntPtr(hwnd));
                SizeInt32 size = item.Size;
                return "ok w=" + size.Width + " h=" + size.Height;
            }
            catch (Exception e)
            {
                return "error " + e.GetType().Name + ": " + e.Message;
            }
        }

        public static string DeviceProbe()
        {
            try
            {
                string detail;
                IDirect3DDevice device = Native.CreateDevice(out detail);
                GC.KeepAlive(device);
                return "ok " + detail;
            }
            catch (Exception e)
            {
                return "error " + e.GetType().Name + ": " + e.Message;
            }
        }

        public static string BitmapProbe(long hwnd)
        {
            WgcSession session = null;
            try
            {
                session = new WgcSession();
                session.Start(hwnd, 2);
                System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
                while (clock.ElapsedMilliseconds < 4000)
                {
                    WgcFrameSample sample = session.Sample();
                    if (sample != null)
                    {
                        return "ok seq=" + sample.Seq + " " + sample.W + "x" + sample.H + " mean="
                            + sample.MeanR.ToString("F1") + "," + sample.MeanG.ToString("F1") + "," + sample.MeanB.ToString("F1")
                            + " hash=" + sample.Hash;
                    }
                    System.Threading.Thread.Sleep(60);
                }
                return "error timeout waiting for frame";
            }
            catch (Exception e)
            {
                return "error " + e.GetType().Name + ": " + e.Message;
            }
            finally
            {
                if (session != null) session.Dispose();
            }
        }
    }

    internal static class Stats
    {
        private const int GridX = 24;
        private const int GridY = 14;

        internal static void Compute(byte[] data, int width, int height, int stride, out double meanR, out double meanG, out double meanB, out string hash, out int[] grid)
        {
            int[] counts = new int[GridX * GridY];
            long[] sumR = new long[GridX * GridY];
            long[] sumG = new long[GridX * GridY];
            long[] sumB = new long[GridX * GridY];
            long totalR = 0;
            long totalG = 0;
            long totalB = 0;
            int totalCount = 0;

            int step = width / (GridX * 8);
            if (step < 1) step = 1;
            int cellW = width / GridX;
            if (cellW < 1) cellW = 1;
            int cellH = height / GridY;
            if (cellH < 1) cellH = 1;

            for (int y = 0; y < height; y += step)
            {
                int row = y * stride;
                int gy = y / cellH;
                if (gy >= GridY) gy = GridY - 1;
                for (int x = 0; x < width; x += step)
                {
                    int offset = row + x * 4;
                    if (offset + 2 >= data.Length) continue;
                    byte b = data[offset];
                    byte g = data[offset + 1];
                    byte r = data[offset + 2];
                    int gx = x / cellW;
                    if (gx >= GridX) gx = GridX - 1;
                    int cell = gy * GridX + gx;
                    counts[cell]++;
                    sumR[cell] += r;
                    sumG[cell] += g;
                    sumB[cell] += b;
                    totalR += r;
                    totalG += g;
                    totalB += b;
                    totalCount++;
                }
            }

            if (totalCount < 1) totalCount = 1;
            meanR = (double)totalR / totalCount;
            meanG = (double)totalG / totalCount;
            meanB = (double)totalB / totalCount;

            ulong fnv = 14695981039346656037UL;
            grid = new int[GridX * GridY * 3];
            for (int i = 0; i < GridX * GridY; i++)
            {
                int count = counts[i] < 1 ? 1 : counts[i];
                int r = (int)(sumR[i] / count);
                int g = (int)(sumG[i] / count);
                int b = (int)(sumB[i] / count);
                grid[i * 3] = r;
                grid[i * 3 + 1] = g;
                grid[i * 3 + 2] = b;
                fnv = Mix(fnv, (byte)r);
                fnv = Mix(fnv, (byte)g);
                fnv = Mix(fnv, (byte)b);
            }
            hash = fnv.ToString("x16");
        }

        private static ulong Mix(ulong hash, byte value)
        {
            hash ^= value;
            hash *= 1099511628211UL;
            return hash;
        }
    }

    public static class Win32
    {
        public const int SW_MINIMIZE = 6;
        public const int SW_RESTORE = 9;
        public const uint SWP_NOZORDER = 0x0004;
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint WM_CLOSE = 0x0010;

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        public static bool SetDpiAwareness()
        {
            try { return SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch { return false; }
        }

        public static int[] GetRect(IntPtr hwnd)
        {
            return Native.GetRect(hwnd);
        }

        public static string Title(IntPtr hwnd)
        {
            return Native.GetWindowText(hwnd);
        }

        public static string ClassName(IntPtr hwnd)
        {
            return Native.GetClassName(hwnd);
        }

        public static bool IsWindow(IntPtr hwnd)
        {
            return Native.IsWindow(hwnd);
        }

        public static bool IsIconic(IntPtr hwnd)
        {
            return Native.IsIconic(hwnd);
        }

        public static bool IsVisible(IntPtr hwnd)
        {
            return Native.IsWindowVisible(hwnd);
        }

        public static bool ShowWindow(IntPtr hwnd, int command)
        {
            return Native.ShowWindow(hwnd, command);
        }

        public static bool SetWindowPos(IntPtr hwnd, int x, int y, int width, int height)
        {
            return Native.SetWindowPos(hwnd, IntPtr.Zero, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
        }

        public static bool Close(IntPtr hwnd)
        {
            return Native.PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        }

        public static int GetPid(IntPtr hwnd)
        {
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            return (int)pid;
        }

        public static IntPtr WindowAt(int x, int y)
        {
            Native.POINT point = new Native.POINT();
            point.X = x;
            point.Y = y;
            return Native.WindowFromPoint(point);
        }

        public static IntPtr[] FindWindows(int pid, string titleContains)
        {
            List<IntPtr> found = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                uint windowPid;
                Native.GetWindowThreadProcessId(hwnd, out windowPid);
                if ((int)windowPid != pid) return true;
                if (titleContains != null && titleContains.Length > 0)
                {
                    string title = Native.GetWindowText(hwnd);
                    if (title.IndexOf(titleContains, StringComparison.OrdinalIgnoreCase) < 0) return true;
                }
                found.Add(hwnd);
                return true;
            }, IntPtr.Zero);
            return found.ToArray();
        }

        public static IntPtr FindFirstWindow(int pid)
        {
            IntPtr[] all = FindWindows(pid, null);
            return all.Length > 0 ? all[0] : IntPtr.Zero;
        }

        public static IntPtr[] FindWindowsRegex(string titlePattern, string procContains)
        {
            Regex regex = null;
            if (titlePattern != null && titlePattern.Length > 0)
            {
                regex = new Regex(titlePattern, RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(250));
            }
            List<IntPtr> found = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                string title = Native.GetWindowText(hwnd);
                if (title.Length == 0) return true;
                if (regex != null)
                {
                    try
                    {
                        if (!regex.IsMatch(title)) return true;
                    }
                    catch (RegexMatchTimeoutException)
                    {
                        return true;
                    }
                }
                if (procContains != null && procContains.Length > 0)
                {
                    uint pid;
                    Native.GetWindowThreadProcessId(hwnd, out pid);
                    string name = "";
                    try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
                    if (name.IndexOf(procContains, StringComparison.OrdinalIgnoreCase) < 0) return true;
                }
                found.Add(hwnd);
                return true;
            }, IntPtr.Zero);
            return found.ToArray();
        }

        public static IntPtr[] FindWindowsAny(string titleContains, string procContains)
        {
            List<IntPtr> found = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                string title = Native.GetWindowText(hwnd);
                if (title.Length == 0) return true;
                if (titleContains != null && titleContains.Length > 0 && title.IndexOf(titleContains, StringComparison.OrdinalIgnoreCase) < 0) return true;
                if (procContains != null && procContains.Length > 0)
                {
                    uint pid;
                    Native.GetWindowThreadProcessId(hwnd, out pid);
                    string name = "";
                    try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
                    if (name.IndexOf(procContains, StringComparison.OrdinalIgnoreCase) < 0) return true;
                }
                found.Add(hwnd);
                return true;
            }, IntPtr.Zero);
            return found.ToArray();
        }
    }
}
