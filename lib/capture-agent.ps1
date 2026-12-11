# Persistent capture agent for the game companion plugin.
#
# Why a long-lived process instead of one PowerShell per frame: spawning
# powershell.exe costs 0.6-1.5 s, and the old PrintWindow path could cost seconds
# on a DirectX window, which capped sampling at one frame per ~5 s. This process
# starts once, then samples at the requested fps using GDI BitBlt and reports a
# cheap 64x36 grid diff per frame. Measured on the target machine: 1280x720
# region, 64x36 grid, ~15 fps, PNG on demand.
#
# Why commands travel through a file instead of stdin: a blocking read would
# stall sampling, and a non-blocking peek on a redirected pipe is not portable.
# The Node side writes one JSON command to `-StateFile`, the agent claims it by
# reading and deleting it, and answers with one JSON line on stdout.
#   {"id":7,"cmd":"start","title":"","proc":"Game","region":null,"fps":8,"grid":[64,36]}
#   {"id":9,"cmd":"start","title":"","proc":"msedge","fps":8,"lock":true,"mask":[{"proc":"dsh-pet"}]}
#   {"id":10,"cmd":"saveband","path":"...","rect":[0,540,1280,220],"maxWidth":1280}
#   {"id":8,"cmd":"stop"} / {"cmd":"save","path":"...","maxWidth":1280} / {"cmd":"status"} / {"cmd":"exit"}
# Responses on stdout, one JSON object per line, always echoing the id:
#   {"ev":"ready","pid":123,"id":0}
#   {"ev":"started","id":7,"hwnd":123,"w":1515,"h":980,"grid":[64,36],"fps":8,"content":0.93}
#   {"ev":"frame","i":7,"diff":0.021,"ms":41}
#   {"ev":"saved","id":8,"ok":true,"path":"...","bytes":123,"content":0.93}
#   {"ev":"error","id":7,"msg":"..."}
#
# Window capture binds one target window and copies its on-screen rectangle on
# both sides of the pixel copy. It does not require that window to be foreground:
# whatever covers it is captured along with it.
# Explicit desktop/region capture intentionally has no window provenance.
#
# Optional raw-frame ring for the action branch:
# -RawFrameDir turns it on; with no directory the sampler does exactly the old work.
# On each due tick the already-grabbed surface is written as one small JPEG
# (quality 60, longest edge -RawFrameMaxW) before the host's change filter runs:
#   {"type":"rawframe","seq":17,"ms":184000,"w":320,"h":180,"path":"...","cropRev":2,"streamId":"0x1A2B"}
#   {"type":"rawframe-error","error":"...","seq":17}
# The ring holds -RawFrameKeepSec seconds; a late frame carries "gapMs" for the
# time it could not cover. A raw-frame failure never stops the sampling loop.
param(
    [Parameter(Mandatory = $true)][string]$StateFile,
    [string]$RawFrameDir = '',
    [int]$RawFrameFps = 5,
    [int]$RawFrameMaxW = 320,
    [int]$RawFrameKeepSec = 6
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
# BEGIN SHARED CAPTURE NATIVE
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

public static class Grabber
{
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int w, int h);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int dx, int dy, int dw, int dh, IntPtr src, int sx, int sy, int sw, int sh, int rop);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, byte[] bits, ref BITMAPINFO bi, uint usage);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int FillRect(IntPtr dc, ref RECT rc, IntPtr brush);
    [DllImport("gdi32.dll")] static extern IntPtr CreateSolidBrush(uint color);


    public delegate bool EnumProc(IntPtr h, IntPtr p);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X, Y; }

    // Snapshot returned to PowerShell (and checked again around each pixel copy).
    public sealed class WindowSample {
        public long Hwnd, Foreground;
        public uint Pid, Thread;
        public string Title = "", Proc = "", Reason = "";
        public int X, Y, W, H;
        // Identity is the window handle, not its caption: a player or a video site
        // can change the title mid-watch and capture must keep going.
        public bool SameTargetAndBounds(WindowSample b) {
            return b != null && Hwnd == b.Hwnd && Pid == b.Pid && Thread == b.Thread
                && X == b.X && Y == b.Y && W == b.W && H == b.H;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER {
        public uint biSize; public int biWidth; public int biHeight;
        public ushort biPlanes; public ushort biBitCount; public uint biCompression;
        public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
        public uint biClrUsed; public uint biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }

    const int SRCCOPY = 0x00CC0020;
    const int HALFTONE = 3;

    static IntPtr screenDc = IntPtr.Zero;
    static IntPtr memDc = IntPtr.Zero;
    static IntPtr memBmp = IntPtr.Zero;
    static int width, height;
    static int originX, originY;
    static bool perMonitorDpi;

    public static void Init() {
        try {
            perMonitorDpi = SetProcessDpiAwarenessContext(new IntPtr(-4));
            if (!perMonitorDpi) perMonitorDpi = SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero;
        } catch (EntryPointNotFoundException) { }
        if (!perMonitorDpi) SetProcessDPIAware();
        screenDc = GetDC(IntPtr.Zero);
        if (screenDc == IntPtr.Zero) throw new InvalidOperationException("desktop DC unavailable");
    }

    static void EnsureSurface(int w, int h) {
        if (w == width && h == height && memBmp != IntPtr.Zero) return;
        if (memDc != IntPtr.Zero) DeleteDC(memDc);
        if (memBmp != IntPtr.Zero) DeleteObject(memBmp);
        memDc = CreateCompatibleDC(screenDc);
        memBmp = CreateCompatibleBitmap(screenDc, w, h);
        if (memDc == IntPtr.Zero || memBmp == IntPtr.Zero || SelectObject(memDc, memBmp) == IntPtr.Zero) {
            if (memDc != IntPtr.Zero) DeleteDC(memDc);
            if (memBmp != IntPtr.Zero) DeleteObject(memBmp);
            memDc = IntPtr.Zero; memBmp = IntPtr.Zero;
            throw new InvalidOperationException("capture surface allocation failed");
        }
        width = w; height = h;
    }

    public static void SetRegion(int x, int y, int w, int h) {
        originX = x; originY = y;
        EnsureSurface(w, h);
    }

    public static bool Grab() {
        return BitBlt(memDc, 0, 0, width, height, screenDc, originX, originY, SRCCOPY);
    }

    public static double Diff(byte[] a, byte[] b, int tolerance) {
        if (a == null || b == null || a.Length != b.Length) return 1.0;
        int changed = 0;
        int cells = a.Length / 4;
        for (int i = 0; i < a.Length; i += 4) {
            int dr = Math.Abs(a[i] - b[i]);
            int dg = Math.Abs(a[i + 1] - b[i + 1]);
            int db = Math.Abs(a[i + 2] - b[i + 2]);
            if (dr > tolerance || dg > tolerance || db > tolerance) changed++;
        }
        return cells == 0 ? 0.0 : (double)changed / cells;
    }

    /**
     * Changed cells per grid row: the vertical shape of a change.
     *
     * The plugin uses this to tell a subtitle (change confined to the dialogue
     * band) from a scene cut (change spread over the whole height). Same
     * tolerance rule as Diff, so the profile always describes the same cells.
     */
    public static int[] RowCounts(byte[] a, byte[] b, int gw, int gh, int tolerance) {
        int[] rows = new int[gh];
        if (a == null || b == null || a.Length != b.Length || a.Length != gw * gh * 4) return rows;
        for (int gy = 0; gy < gh; gy++) {
            int changed = 0;
            for (int gx = 0; gx < gw; gx++) {
                int i = (gy * gw + gx) * 4;
                int dr = Math.Abs(a[i] - b[i]);
                int dg = Math.Abs(a[i + 1] - b[i + 1]);
                int db = Math.Abs(a[i + 2] - b[i + 2]);
                if (dr > tolerance || dg > tolerance || db > tolerance) changed++;
            }
            rows[gy] = changed;
        }
        return rows;
    }

    public static double NonBlackShare() {
        byte[] grid = GrabGridFromSurface(32, 18);
        int dark = 0, total = grid.Length / 4;
        for (int i = 0; i < grid.Length; i += 4) {
            if (grid[i] + grid[i + 1] + grid[i + 2] < 24) dark++;
        }
        return total == 0 ? 0.0 : 1.0 - (double)dark / total;
    }

    /** Grid sampled from the already-grabbed frame (not the live screen). */
    static byte[] GrabGridFromSurface(int gw, int gh) {
        IntPtr dc = CreateCompatibleDC(screenDc);
        IntPtr bmp = CreateCompatibleBitmap(screenDc, gw, gh);
        IntPtr old = SelectObject(dc, bmp);
        SetStretchBltMode(dc, HALFTONE);
        bool copied = StretchBlt(dc, 0, 0, gw, gh, memDc, 0, 0, width, height, SRCCOPY);
        byte[] buf = new byte[gw * gh * 4];
        BITMAPINFO bi = new BITMAPINFO();
        bi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bi.bmiHeader.biWidth = gw;
        bi.bmiHeader.biHeight = -gh;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = 0;
        // GetDIBits requires the bitmap not to be selected into a DC.
        SelectObject(dc, old);
        int lines = copied ? GetDIBits(dc, bmp, 0, (uint)gh, buf, ref bi, 0) : 0;
        DeleteObject(bmp);
        DeleteDC(dc);
        if (lines != gh) throw new InvalidOperationException("sample grid read failed");
        return buf;
    }

    /**
     * Bounds of the non-black content inside the grabbed frame. Games that
     * letterbox a 4:3 picture inside a taller window waste half the image tokens
     * otherwise.
     */
    /** Lit cells per row (64 rows) over interior columns, for diagnostics. */
    public static int[] RowLit() {
        const int gw = 64, gh = 64;
        byte[] grid = GrabGridFromSurface(gw, gh);
        int[] lit = new int[gh];
        for (int gy = 0; gy < gh; gy++)
            for (int gx = 2; gx < gw - 2; gx++) {
                int i = (gy * gw + gx) * 4;
                if (grid[i] + grid[i + 1] + grid[i + 2] >= 30) lit[gy]++;
            }
        return lit;
    }

    /** Lit cells per column (64 columns) over all rows, for diagnostics. */
    public static int[] ColLit() {
        const int gw = 64, gh = 64;
        byte[] grid = GrabGridFromSurface(gw, gh);
        int[] lit = new int[gw];
        for (int gx = 0; gx < gw; gx++)
            for (int gy = 0; gy < gh; gy++) {
                int i = (gy * gw + gx) * 4;
                if (grid[i] + grid[i + 1] + grid[i + 2] >= 30) lit[gx]++;
            }
        return lit;
    }
    public static bool ContentBounds(out int x, out int y, out int w, out int h) {
        x = 0; y = 0; w = width; h = height;
        const int gw = 64, gh = 64;
        byte[] grid = GrabGridFromSurface(gw, gh);

        // Per row: lit cells (interior columns only, the window frame is not
        // black on every row) and the brightest interior cell. A letterbox bar is
        // both lit-less AND almost pure black; a dark game scene is lit-less in
        // places but never pure black, which is what keeps dark scenes intact.
        int[] rowLit = new int[gh];
        int[] rowMax = new int[gh];
        for (int gy = 0; gy < gh; gy++) {
            for (int gx = 2; gx < gw - 2; gx++) {
                int i = (gy * gw + gx) * 4;
                int sum = grid[i] + grid[i + 1] + grid[i + 2];
                if (sum >= 30) rowLit[gy]++;
                if (sum > rowMax[gy]) rowMax[gy] = sum;
            }
        }
        int minRow = Math.Max(2, (int)Math.Ceiling((gw - 4) * 0.03));
        Func<int, bool> lit = gy => rowLit[gy] >= minRow;
        Func<int, bool> pureBlack = gy => rowMax[gy] < 12;

        // Walk in from each edge: skip the lit title bar / bottom frame strip,
        // then measure the pure-black letterbox bar. Crop only when that bar is
        // thick (>= 8% of the height); a thin dark edge belongs to the picture.
        // Letterboxing puts a thick pure-black bar on BOTH sides of the picture.
        // A bar on one side only is far more likely part of a dark scene (Ib's
        // rooms have pure-black walls and floors), so that case refuses to crop.
        int minBar = Math.Max(4, (int)(gh * 0.10));
        int top = 0;
        while (top < gh && lit(top)) top++;
        int topBar = 0;
        while (top + topBar < gh && pureBlack(top + topBar)) topBar++;

        int bottom = gh - 1;
        while (bottom >= 0 && lit(bottom)) bottom--;
        int bottomBar = 0;
        while (bottom - bottomBar >= 0 && pureBlack(bottom - bottomBar)) bottomBar++;

        if (topBar < minBar || bottomBar < minBar) {
            return false;
        }
        top = top + topBar;
        bottom = bottom - bottomBar;

        if (top >= gh || bottom < 0 || bottom <= top) return false;
        int cellH = height / gh;
        int by = top * cellH;
        int bh = Math.Min(height - by, (bottom - top + 1) * cellH);
        if (bh < 64) return false;
        if (by == 0 && bh == height) return false;
        // Keep at least 30% of the frame; drop at least 8%.
        if (bh < height * 0.3 || bh > height * 0.92) return false;
        x = 0; y = by; w = width; h = bh;
        return true;
    }

    /**
     * Save one vertical slice of the grabbed frame (fractions of the height).
     * Used to hand only the dialogue band to the OCR service: OCR cost scales
     * with pixels, and a 1280x1504 frame costs ~1.5 s while the bottom third
     * costs a few hundred ms.
     */
    public static bool SavePngBand(string path, double topFraction, double bottomFraction, int maxWidth, out int outW, out int outH) {
        outW = 0; outH = 0;
        int top = (int)Math.Round(Math.Max(0.0, Math.Min(1.0, topFraction)) * height);
        int bottom = (int)Math.Round(Math.Max(0.0, Math.Min(1.0, bottomFraction)) * height);
        if (bottom <= top + 8) return false;
        int sh = bottom - top;
        IntPtr bmp = CreateCompatibleBitmap(screenDc, width, sh);
        IntPtr dc = CreateCompatibleDC(screenDc);
        IntPtr old = SelectObject(dc, bmp);
        bool ok = BitBlt(dc, 0, 0, width, sh, memDc, 0, top, SRCCOPY);
        SelectObject(dc, old);
        DeleteDC(dc);
        try {
            if (!ok) return false;
            using (Bitmap image = Image.FromHbitmap(bmp)) {
                Bitmap target = image;
                if (maxWidth > 0 && width > maxWidth) {
                    int nh = (int)Math.Round(sh * (double)maxWidth / width);
                    target = new Bitmap(image, maxWidth, nh);
                }
                outW = target.Width;
                outH = target.Height;
                target.Save(path, ImageFormat.Png);
                if (!ReferenceEquals(target, image)) target.Dispose();
            }
            return true;
        } finally {
            DeleteObject(bmp);
        }
    }

    /**
     * Save an explicit rectangle of the grabbed frame, in pixels relative to the
     * capture region. Same scaling rules as SavePngBand; the rect is clipped, so
     * a band that reaches past the window edge still yields a useful image.
     */
    public static bool SavePngRect(string path, int x, int y, int w, int h, int maxWidth, out int outW, out int outH) {
        outW = 0; outH = 0;
        int left = Math.Max(0, Math.Min(width, x));
        int top = Math.Max(0, Math.Min(height, y));
        int right = Math.Max(left, Math.Min(width, x + w));
        int bottom = Math.Max(top, Math.Min(height, y + h));
        int sw = right - left;
        int sh = bottom - top;
        if (sw < 8 || sh < 8) return false;
        IntPtr bmp = CreateCompatibleBitmap(screenDc, sw, sh);
        IntPtr dc = CreateCompatibleDC(screenDc);
        IntPtr old = SelectObject(dc, bmp);
        bool ok = BitBlt(dc, 0, 0, sw, sh, memDc, left, top, SRCCOPY);
        SelectObject(dc, old);
        DeleteDC(dc);
        try {
            if (!ok) return false;
            using (Bitmap image = Image.FromHbitmap(bmp)) {
                Bitmap target = image;
                if (maxWidth > 0 && sw > maxWidth) {
                    int nh = (int)Math.Round(sh * (double)maxWidth / sw);
                    target = new Bitmap(image, maxWidth, nh);
                }
                outW = target.Width;
                outH = target.Height;
                target.Save(path, ImageFormat.Png);
                if (!ReferenceEquals(target, image)) target.Dispose();
            }
            return true;
        } finally {
            DeleteObject(bmp);
        }
    }

    public static bool SavePng(string path, int maxWidth, bool crop, out int outW, out int outH) {
        outW = 0; outH = 0;
        int sx = 0, sy = 0, sw = width, sh = height;
        if (crop) {
            int cx, cy, cw, ch;
            if (ContentBounds(out cx, out cy, out cw, out ch)) {
                sx = cx; sy = cy; sw = cw; sh = ch;
            }
        }
        IntPtr bmp = CreateCompatibleBitmap(screenDc, sw, sh);
        IntPtr dc = CreateCompatibleDC(screenDc);
        IntPtr old = SelectObject(dc, bmp);
        bool ok = BitBlt(dc, 0, 0, sw, sh, memDc, sx, sy, SRCCOPY);
        SelectObject(dc, old);
        DeleteDC(dc);
        try {
            if (!ok) return false;
            using (Bitmap image = Image.FromHbitmap(bmp)) {
                Bitmap target = image;
                if (maxWidth > 0 && sw > maxWidth) {
                    int nh = (int)Math.Round(sh * (double)maxWidth / sw);
                    target = new Bitmap(image, maxWidth, nh);
                }
                outW = target.Width;
                outH = target.Height;
                target.Save(path, ImageFormat.Png);
                if (!ReferenceEquals(target, image)) target.Dispose();
            }
            return true;
        } finally {
            DeleteObject(bmp);
        }
    }

    /**
     * Windows this plugin must never capture: its own chat UI and the desktop
     * pet. The companion runs inside DSH, and both windows belong to processes
     * that can match a loose `processName` rule (msedge, electron), which is how
     * a frame used to end up showing the chat window instead of the game.
     */
    public static bool IsExcludedTitle(string title) {
        if (string.IsNullOrEmpty(title)) return false;
        string lower = title.ToLowerInvariant();
        // "deepseek" is specific enough to be a plain substring; a bare "dsh"
        // is not: a browser tab about the dsh-game-companion repo is a page the
        // player may legitimately capture. So "dsh" counts only as a standalone
        // token, and the pet is caught by its own "dsh-pet" title prefix.
        if (lower.Contains("deepseek")) return true;
        if (lower.StartsWith("dsh-pet")) return true;
        return Regex.IsMatch(lower, "(^|[^a-z0-9_-])dsh([^a-z0-9_-]|$)");
    }

    /** Process-name rule shared by matching, revalidation and mask lookup. */
    static bool MatchesProcess(string name, string pattern) {
        if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(pattern)) return false;
        if (string.Equals(name, pattern, StringComparison.OrdinalIgnoreCase)) return true;
        if (string.Equals(name + ".exe", pattern, StringComparison.OrdinalIgnoreCase)) return true;
        if (pattern.IndexOf('*') >= 0) {
            string rx = "^" + Regex.Escape(pattern).Replace("\\*", ".*") + "$";
            return Regex.IsMatch(name, rx, RegexOptions.IgnoreCase)
                || Regex.IsMatch(name + ".exe", rx, RegexOptions.IgnoreCase);
        }
        return false;
    }

    public static string WindowText(IntPtr hwnd) {
        int len = GetWindowTextLength(hwnd);
        if (len <= 0) return "";
        StringBuilder sb = new StringBuilder(len + 1);
        GetWindowText(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static string ProcessNameOfPid(uint pid) {
        if (pid == 0) return "";
        IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return "";
        try {
            int size = 32768;
            StringBuilder image = new StringBuilder(size);
            if (!QueryFullProcessImageName(process, 0, image, ref size)) return "";
            string name = System.IO.Path.GetFileName(image.ToString());
            return name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
                ? name.Substring(0, name.Length - 4) : name;
        } finally { CloseHandle(process); }
    }

    static string ProcessNameOf(IntPtr hwnd) {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return ProcessNameOfPid(pid);
    }

    static RECT Intersect(RECT a, RECT b) {
        RECT r = new RECT();
        r.Left = Math.Max(a.Left, b.Left);
        r.Top = Math.Max(a.Top, b.Top);
        r.Right = Math.Min(a.Right, b.Right);
        r.Bottom = Math.Min(a.Bottom, b.Bottom);
        return r;
    }

    static long Area(RECT r) {
        long w = (long)r.Right - r.Left;
        long h = (long)r.Bottom - r.Top;
        return w <= 0 || h <= 0 ? 0 : w * h;
    }

    // Bind the chosen window and return its client rectangle in screen pixels.
    // This deliberately has no pause policy: focus, occlusion, a changed caption,
    // a layered/shaped frame and a partly off-screen window all still get captured.
    // The player asked for one switch (on/off) and no automatic suspension; a
    // Reason is set only when there is genuinely nothing to copy (the window is
    // gone, or its rectangle lies entirely outside every display).
    public static WindowSample ValidateWindow(string titleRegex, string processName, long lockedHwnd, uint lockedPid, uint lockedThread) {
        WindowSample s = new WindowSample();
        s.Foreground = GetForegroundWindow().ToInt64();
        s.Hwnd = lockedHwnd;
        if (lockedHwnd == 0 && string.IsNullOrWhiteSpace(titleRegex) && string.IsNullOrWhiteSpace(processName)) {
            s.Reason = "selector_required"; return s;
        }
        IntPtr target;
        if (lockedHwnd != 0) {
            target = new IntPtr(lockedHwnd);
        } else {
            target = GetForegroundWindow();
        }
        if (target == IntPtr.Zero || !IsWindow(target)) {
            s.Reason = lockedHwnd == 0 ? "target_not_found" : "target_gone"; return s;
        }
        s.Thread = GetWindowThreadProcessId(target, out s.Pid);
        s.Title = WindowText(target);
        s.Proc = ProcessNameOfPid(s.Pid);
        if (lockedHwnd != 0) {
            // Once locked, only the handle's identity matters. A video title change
            // or a page navigating must never stop the watch.
            if (s.Pid != lockedPid || s.Thread != lockedThread) {
                s.Pid = 0; s.Title = ""; s.Proc = "";
                s.Reason = "target_replaced"; return s;
            }
        } else if ((!string.IsNullOrWhiteSpace(titleRegex) && !Regex.IsMatch(s.Title, titleRegex, RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(100)))
            || (!string.IsNullOrWhiteSpace(processName) && !MatchesProcess(s.Proc, processName.Trim()))) {
            s.Pid = 0; s.Title = ""; s.Proc = "";
            s.Reason = "target_mismatch"; return s;
        }
        s.Hwnd = target.ToInt64();
        if (s.Thread == 0 || s.Pid == 0 || s.Proc.Length == 0) { s.Reason = "identity_unknown"; return s; }
        RECT client;
        POINT origin = new POINT(), end = new POINT();
        if (!GetClientRect(target, out client)) { s.Reason = "visibility_unknown"; return s; }
        end.X = client.Right; end.Y = client.Bottom;
        if (!ClientToScreen(target, ref origin) || !ClientToScreen(target, ref end)) {
            s.Reason = "visibility_unknown"; return s;
        }
        RECT region = new RECT();
        region.Left = origin.X; region.Top = origin.Y;
        region.Right = end.X; region.Bottom = end.Y;
        if (Area(region) <= 0) { s.Reason = "target_too_small"; return s; }
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77);
        int vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        if (vw <= 0 || vh <= 0) { s.Reason = "visibility_unknown"; return s; }
        RECT screen = new RECT();
        screen.Left = vx; screen.Top = vy; screen.Right = vx + vw; screen.Bottom = vy + vh;
        RECT onScreen = Intersect(region, screen);
        if (Area(onScreen) <= 0) { s.Reason = "target_offscreen"; return s; }
        s.X = onScreen.Left; s.Y = onScreen.Top;
        s.W = onScreen.Right - onScreen.Left; s.H = onScreen.Bottom - onScreen.Top;
        return s;
    }

    // Find a matching window even when another window is in front. Returns
    // { hwnd, pid, thread } or null. Excluded titles (the host itself) are
    // skipped, so a selector of process=msedge finds the browser tab.
    public static long[] FindWindow(string titleRegex, string processName) {
        Regex title = string.IsNullOrWhiteSpace(titleRegex)
            ? null
            : new Regex(titleRegex, RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(100));
        string proc = (processName ?? "").Trim();
        long[] found = null;
        EnumWindows((hwnd, param) => {
            if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
            string text = WindowText(hwnd);
            if (title != null && !title.IsMatch(text)) return true;
            string name = CachedProcessNameOf(hwnd);
            if (proc.Length > 0 && !MatchesProcess(name, proc)) return true;
            if (IsExcludedTitle(text) || IsExcludedTitle(name)) return true;
            uint pid;
            uint thread = GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0 || thread == 0) return true;
            found = new long[] { hwnd.ToInt64(), pid, thread };
            return false;
        }, IntPtr.Zero);
        return found;
    }

    // Preview copies screen pixels, so accept only a complete, unobscured client area.
    // The watch keeps its own existing visibility and clipping policy.
    public static WindowSample PreviewWindow(string title, string proc, long hwnd, uint pid) {
        long[] match = hwnd == 0 ? FindWindow(title, proc) : null;
        if (hwnd == 0 && match == null) return new WindowSample { Reason = "target_not_found" };
        if (match != null) { hwnd = match[0]; pid = (uint)match[1]; }
        IntPtr target = new IntPtr(hwnd);
        uint actualPid;
        uint thread = GetWindowThreadProcessId(target, out actualPid);
        WindowSample s = ValidateWindow(title, proc, hwnd, pid, thread);
        if (s.Reason.Length != 0) return s;
        if (s.Foreground != hwnd) { s.Reason = "obscured_window_use_wgc"; return s; }
        if (!IsWindowVisible(target) || IsIconic(target) || IsExcludedTitle(s.Title) || IsExcludedTitle(s.Proc)
            || (!String.IsNullOrEmpty(title) && !Regex.IsMatch(s.Title, title, RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(100)))
            || (!String.IsNullOrEmpty(proc) && !MatchesProcess(s.Proc, proc))) {
            s.Reason = "target_mismatch"; return s;
        }
        RECT client; POINT end = new POINT(), start = new POINT();
        if (!GetClientRect(target, out client)) { s.Reason = "incomplete_window"; return s; }
        end.X = client.Right; end.Y = client.Bottom;
        if (!ClientToScreen(target, ref start) || !ClientToScreen(target, ref end) || start.X != s.X || start.Y != s.Y
            || end.X - s.X != s.W || end.Y - s.Y != s.H) { s.Reason = "incomplete_window"; return s; }
        RECT bounds = new RECT { Left = s.X, Top = s.Y, Right = end.X, Bottom = end.Y };
        bool reached = false;
        EnumWindows((other, param) => {
            if (other == target) { reached = true; return false; }
            if (!IsWindowVisible(other) || IsIconic(other)) return true;
            RECT r;
            return GetWindowRect(other, out r) && Area(Intersect(bounds, r)) == 0;
        }, IntPtr.Zero);
        if (!reached) s.Reason = "obscured_window_use_wgc";
        return s;
    }

    // Mask lookups run once per frame, so a per-hwnd name cache keeps them from
    // paying a process snapshot every time. A hwnd is stable for its lifetime;
    // the cache is dropped when it grows past a few hundred entries.
    static System.Collections.Generic.Dictionary<long, string> procByHwnd =
        new System.Collections.Generic.Dictionary<long, string>();

    static string CachedProcessNameOf(IntPtr hwnd) {
        long key = hwnd.ToInt64();
        string name = "";
        if (procByHwnd.TryGetValue(key, out name)) return name;
        if (procByHwnd.Count > 512) procByHwnd.Clear();
        name = ProcessNameOf(hwnd);
        if (name.Length > 0) procByHwnd[key] = name;
        return name;
    }

    /**
     * Screen rects of every visible window matching a mask rule, so the caller
     * can black them out before the frame reaches the model (pet bubble echo).
     * An empty rule (both title and process empty) matches nothing.
     */
    public static int[][] FindRects(string titleRegex, string processName, int maxResults) {
        if (maxResults <= 0) maxResults = 1;
        Regex title = string.IsNullOrEmpty(titleRegex)
            ? null
            : new Regex(titleRegex, RegexOptions.IgnoreCase);
        string proc = (processName ?? "").Trim();
        System.Collections.Generic.List<int[]> found = new System.Collections.Generic.List<int[]>();
        EnumWindows((hwnd, param) => {
            if (found.Count >= maxResults) return false;
            if (!IsWindowVisible(hwnd)) return true;
            string text = WindowText(hwnd);
            if (title != null && !title.IsMatch(text)) return true;
            if (proc.Length > 0 && !MatchesProcess(CachedProcessNameOf(hwnd), proc)) return true;
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return true;
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            if (w <= 0 || h <= 0) return true;
            found.Add(new int[] { r.Left, r.Top, w, h });
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    /**
     * Fill a screen-space rectangle with black on the grabbed surface. The rect
     * arrives in absolute screen pixels and is translated into the capture
     * region and clipped to it, so a mask that hangs off the edge is harmless.
     */
    public static void MaskRect(int sx, int sy, int sw, int sh) {
        if (memDc == IntPtr.Zero || width <= 0 || height <= 0) return;
        int left = Math.Max(0, sx - originX);
        int top = Math.Max(0, sy - originY);
        int right = Math.Min(width, sx - originX + sw);
        int bottom = Math.Min(height, sy - originY + sh);
        if (right <= left || bottom <= top) return;
        RECT rc = new RECT();
        rc.Left = left;
        rc.Top = top;
        rc.Right = right;
        rc.Bottom = bottom;
        IntPtr brush = CreateSolidBrush(0);
        try { FillRect(memDc, ref rc, brush); }
        finally { DeleteObject(brush); }
    }

    /** Grid sampled from the grabbed surface, i.e. after masks were painted. */
    public static byte[] GridFromSurface(int gw, int gh) {
        return GrabGridFromSurface(gw, gh);
    }

    /**
     * Average RGB colour per cell for the page/player locator.
     * Returns packed RGB triples, not a bitmap: 64x36 costs only 6912 bytes
     * before Base64 encoding. Reuses the sampler's downscaling path.
     */
    public static byte[] DensityFromSurface(int gw, int gh) {
        if (gw <= 0 || gh <= 0 || gw > 256 || gh > 256) throw new ArgumentOutOfRangeException();
        byte[] bgra = GrabGridFromSurface(gw, gh);
        byte[] rgb = new byte[gw * gh * 3];
        for (int i = 0, j = 0; i < bgra.Length; i += 4) {
            rgb[j++] = bgra[i + 2];
            rgb[j++] = bgra[i + 1];
            rgb[j++] = bgra[i];
        }
        return rgb;
    }

    public static IntPtr Foreground() { return GetForegroundWindow(); }

    public static bool GetVirtualScreen(out int x, out int y, out int w, out int h) {
        x = GetSystemMetrics(76);      // SM_XVIRTUALSCREEN
        y = GetSystemMetrics(77);      // SM_YVIRTUALSCREEN
        w = GetSystemMetrics(78);      // SM_CXVIRTUALSCREEN
        h = GetSystemMetrics(79);      // SM_CYVIRTUALSCREEN
        return w > 0 && h > 0;
    }


}
'@
# END SHARED CAPTURE NATIVE

# ---- Windows built-in OCR (Windows.Media.Ocr) ------------------------------
# Zero install: the engine ships with Windows and the machine already carries
# zh-Hans-CN, ja and en-GB recognizers. Loaded lazily so a profile without OCR
# still starts instantly.
$script:ocrEngine = $null
$script:ocrReady = $false
$script:asTaskGeneric = $null

function Initialize-Ocr {
    if ($script:ocrReady) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    [void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
    [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    [void][Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]
    $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    $languageTag = $env:DGC_OCR_LANG
    if ($languageTag -and $languageTag.Trim().Length -gt 0) {
        try {
            $language = New-Object Windows.Globalization.Language $languageTag.Trim()
            $script:ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
        } catch {
            $script:ocrEngine = $null
        }
    }
    if ($null -eq $script:ocrEngine) {
        $script:ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    if ($null -eq $script:ocrEngine) { throw 'no OCR engine is installed for this Windows profile' }
    $script:ocrReady = $true
}

function Await-Ocr($operation, $resultType) {
    $asTask = $script:asTaskGeneric.MakeGenericMethod($resultType)
    $task = $asTask.Invoke($null, @($operation))
    [void]$task.Wait(-1)
    $task.Result
}

# OCR one PNG file. Returns lines with text, confidence-free, and the vertical
# centre of each line as a fraction of image height (the host filters dialogue).
function Invoke-OcrFile($path) {
    Initialize-Ocr
    $file = Await-Ocr ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await-Ocr ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-Ocr ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-Ocr ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await-Ocr ($script:ocrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $stream.Dispose()
    $lines = @()
    $height = [double]$bitmap.PixelHeight
    foreach ($line in $result.Lines) {
        $top = [double]::MaxValue
        $bottom = 0.0
        foreach ($word in $line.Words) {
            $rect = $word.BoundingRect
            if ($rect.Y -lt $top) { $top = $rect.Y }
            $edge = $rect.Y + $rect.Height
            if ($edge -gt $bottom) { $bottom = $edge }
        }
        if ($top -eq [double]::MaxValue) { $top = 0.0; $bottom = 0.0 }
        $lines += @{
            text = $line.Text
            y = if ($height -gt 0) { [math]::Round((($top + $bottom) / 2) / $height, 3) } else { 0.0 }
        }
    }
    return @{ lines = $lines; width = $bitmap.PixelWidth; height = $bitmap.PixelHeight }
}
[void][Grabber]::Init()
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$stdout = [Console]::Out

$state = @{
    running = $false; once = $false; mode = 'screen'; status = 'idle'; reason = ''
    title = ''; proc = ''; lock = $true; lockedWindow = $null; observed = $null
    masks = @(); region = $null
    fps = 8; gridW = 64; gridH = 36; tolerance = 12
    frames = 0; startedAt = 0; previous = $null; previous2 = $null; lastDiff = 0.0
    surface = $null; sampleId = 0; announced = ''
    videoBoxIntervalMs = 0; nextVideoBoxAt = 0
    raw = $null
}

function Emit($obj) {
    $stdout.WriteLine(($obj | ConvertTo-Json -Compress))
    $stdout.Flush()
}

# ---- Optional raw low-res frame ring (contract §3.1) ------------------------
# Everything here is dormant unless -RawFrameDir is a non-empty path: the
# sampling loop then only pays one boolean test per tick. Frames come from the
# already-grabbed surface, so they describe exactly the same capture rect as the
# change statistics and never wait for the host's change decision.
$script:rawEnabled = ($null -ne $RawFrameDir) -and ($RawFrameDir.Trim().Length -gt 0)
$script:rawFps = [math]::Max(1, [math]::Min(10, [int]$RawFrameFps))
$script:rawMaxW = [math]::Max(128, [math]::Min(480, [int]$RawFrameMaxW))
$script:rawKeepSec = [math]::Max(2, [math]::Min(60, [int]$RawFrameKeepSec))
$script:rawTmpDir = Join-Path $env:TEMP ('dsh-gc-raw-' + $PID)
$state.raw = @{
    ok = (-not $script:rawEnabled); dir = ''; encoder = $null; encoderParams = $null
    seq = 0; frames = 0; errors = 0; lastMs = [long]0; lastAttemptMs = [long]0; nextDueMs = [long]0
    intervalMs = 0.0; keep = 0; cropRev = 0; streamId = ''
}

function Initialize-RawFrames {
    if (-not $script:rawEnabled) { return }
    $raw = $state.raw
    $raw.seq = 0; $raw.frames = 0; $raw.errors = 0
    $raw.lastMs = [long]0; $raw.lastAttemptMs = [long]0; $raw.nextDueMs = [long]0
    $raw.intervalMs = 1000.0 / [math]::Max(1, $script:rawFps)
    $raw.keep = [int][math]::Ceiling($script:rawFps * $script:rawKeepSec) + 2
    $raw.cropRev = 0
    $raw.streamId = ''
    try {
        $full = [System.IO.Path]::GetFullPath($RawFrameDir)
        if (-not (Test-Path -LiteralPath $full)) { New-Item -ItemType Directory -Force -Path $full | Out-Null }
        # A new start is a new epoch: never let an earlier session's frames pose as
        # current evidence.
        Get-ChildItem -LiteralPath $full -Filter 'raw-*.jpg' -File -ErrorAction SilentlyContinue |
            Remove-Item -Force -ErrorAction SilentlyContinue
        if (-not (Test-Path -LiteralPath $script:rawTmpDir)) { New-Item -ItemType Directory -Force -Path $script:rawTmpDir | Out-Null }
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
            Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        if ($null -eq $codec) { throw 'no JPEG encoder is available' }
        $params = New-Object System.Drawing.Imaging.EncoderParameters 1
        $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter -ArgumentList ([System.Drawing.Imaging.Encoder]::Quality), ([long]60)
        $raw.encoder = $codec
        $raw.encoderParams = $params
        $raw.dir = $full
        $raw.ok = $true
    } catch {
        $raw.ok = $false
        $raw.dir = ''
        $raw.encoder = $null
        $raw.encoderParams = $null
        Emit @{ ev = 'rawframe-error'; type = 'rawframe-error'; seq = 0; error = ('ring setup failed: ' + $_.Exception.Message) }
    }
}

# Write one JPEG from the retained surface when a raw-frame slot is due.
# Returns nothing; failures become a single rawframe-error line and never throw
# into the sampling loop.
function Write-RawFrame {
    if (-not $script:rawEnabled) { return }
    $raw = $state.raw
    if ($null -eq $raw -or -not $raw.ok) { return }
    $surface = $state.surface
    if ($null -eq $surface) { return }
    $now = [long]$sampleClock.ElapsedMilliseconds
    # Slot pacing instead of "last + interval": the sampler tick (1000/fps) rarely
    # divides the raw interval, so a naive test would halve the requested rate.
    if ($raw.nextDueMs -gt 0 -and $now -lt $raw.nextDueMs) { return }
    $slot = [long][math]::Round($raw.intervalMs)
    if ($raw.nextDueMs -le 0) { $raw.nextDueMs = $now + $slot }
    else {
        $raw.nextDueMs += $slot
        # A long stall must not produce a catch-up burst of near-identical frames.
        if ($raw.nextDueMs -le $now) { $raw.nextDueMs = $now + $slot }
    }
    $raw.lastAttemptMs = $now
    $seq = $raw.seq + 1
    $name = 'raw-' + $seq.ToString('D6')
    $jpeg = Join-Path $raw.dir ($name + '.jpg')
    $png = Join-Path $script:rawTmpDir ($name + '.png')
    $w = 0; $h = 0
    try {
        $target = $surface.target
        if (-not [Grabber]::SavePngRect($png, 0, 0, [int]$target.W, [int]$target.H, $script:rawMaxW, [ref]$w, [ref]$h)) {
            throw 'cannot copy the sampled surface into a raw frame'
        }
        $image = [System.Drawing.Image]::FromFile($png)
        try { $image.Save($jpeg, $raw.encoder, $raw.encoderParams) } finally { $image.Dispose() }
        Remove-Item -LiteralPath $png -Force -ErrorAction SilentlyContinue
        $raw.seq = $seq
        $raw.frames += 1
        $ms = [long]$sampleClock.ElapsedMilliseconds
        $hwnd = [long]$target.Hwnd
        $stream = if ($raw.streamId) { [string]$raw.streamId } elseif ($hwnd -gt 0) { '0x' + $hwnd.ToString('X') } else { '0x0' }
        $message = @{
            ev = 'rawframe'; type = 'rawframe'; seq = $seq; ms = $ms; w = $w; h = $h; path = $jpeg
            cropRev = [int]$raw.cropRev; streamId = $stream
        }
        if ($raw.lastMs -gt 0) {
            $slot = [long][math]::Round($raw.intervalMs)
            $gap = $ms - $raw.lastMs - $slot
            if ($gap -gt [long][math]::Round($slot / 2)) { $message.gapMs = $gap }
        }
        $raw.lastMs = $ms
        Emit $message
        $drop = $seq - $raw.keep
        if ($drop -ge 1) {
            $old = Join-Path $raw.dir ('raw-' + $drop.ToString('D6') + '.jpg')
            Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Remove-Item -LiteralPath $png -Force -ErrorAction SilentlyContinue
        $raw.errors += 1
        try { Emit @{ ev = 'rawframe-error'; type = 'rawframe-error'; seq = $seq; error = $_.Exception.Message } } catch { }
    }
}

function With-Provenance($obj) {
    $observed = $state.observed
    $surface = $state.surface
    $obj.captureStatus = $state.status
    $obj.captureReason = $state.reason
    $obj.sourceMode = $state.mode
    $obj.hwnd = if ($null -ne $observed) { $observed.Hwnd } else { 0 }
    $obj.title = if ($null -ne $observed) { $observed.Title } else { '' }
    $obj.proc = if ($null -ne $observed) { $observed.Proc } else { '' }
    $obj.pid = if ($null -ne $observed) { $observed.Pid } else { 0 }
    $obj.foreground = if ($null -ne $observed) { $observed.Foreground } else { 0 }
    $obj.sampleId = if ($null -ne $surface) { $surface.id } else { 0 }
    $obj.sampledAt = if ($null -ne $surface) { $surface.at } else { 0 }
    $obj.x = if ($null -ne $observed) { $observed.X } else { 0 }
    $obj.y = if ($null -ne $observed) { $observed.Y } else { 0 }
    $obj.sourceW = if ($null -ne $observed) { $observed.W } else { 0 }
    $obj.sourceH = if ($null -ne $observed) { $observed.H } else { 0 }
    if (-not $obj.ContainsKey('w')) { $obj.w = $obj.sourceW }
    if (-not $obj.ContainsKey('h')) { $obj.h = $obj.sourceH }
    return $obj
}

function Publish-Transition() {
    $message = With-Provenance @{ ev = 'captureStatus'; running = $state.running }
    $key = "$($message.captureStatus):$($message.captureReason):$($message.hwnd):$($message.foreground)"
    if ($state.announced -ne $key) {
        $state.announced = $key
        Emit $message
    }
}

function Invalidate-Sample($reason, $status = 'blocked') {
    $state.surface = $null
    $state.previous = $null
    $state.previous2 = $null
    $state.status = $status
    $state.reason = $reason
}

function Resolve-Target() {
    if ($state.mode -eq 'window') {
        $locked = $state.lockedWindow
        if ($state.preview) {
            $hwnd = if ($null -ne $locked) { $locked.Hwnd } else { $state.previewHwnd }
            $processId = if ($null -ne $locked) { $locked.Pid } else { $state.previewPid }
            return [Grabber]::PreviewWindow($state.title, $state.proc, $hwnd, $processId)
        }
        if ($null -eq $locked) {
            # Find the configured window even when another window is in front;
            # capture never waits for a particular foreground window.
            $found = [Grabber]::FindWindow($state.title, $state.proc)
            if ($null -ne $found -and @($found).Count -ge 3) {
                return [Grabber]::ValidateWindow($state.title, $state.proc, [long]$found[0], [uint32]$found[1], [uint32]$found[2])
            }
            return [Grabber]::ValidateWindow($state.title, $state.proc, 0, 0, 0)
        }
        return [Grabber]::ValidateWindow($state.title, $state.proc, $locked.Hwnd, $locked.Pid, $locked.Thread)
    }
    $s = New-Object 'Grabber+WindowSample'
    $s.Foreground = [Grabber]::Foreground().ToInt64()
    if ($state.mode -eq 'region') {
        $s.X = [int]$state.region[0]; $s.Y = [int]$state.region[1]
        $s.W = [int]$state.region[2]; $s.H = [int]$state.region[3]
    } else {
        $x = 0; $y = 0; $w = 0; $h = 0
        [void][Grabber]::GetVirtualScreen([ref]$x, [ref]$y, [ref]$w, [ref]$h)
        $s.X = $x; $s.Y = $y; $s.W = $w; $s.H = $h
    }
    if ($s.W -le 0 -or $s.H -le 0) { throw 'invalid screen capture bounds' }
    return $s
}

# Masking is a visual preference for explicit desktop/region captures; window
# mode leaves the pixels untouched because the window rect is already chosen.
function Apply-Masks() {
    if ($state.mode -eq 'window' -and -not $state.preview) { return }
    foreach ($mask in $state.masks) {
        try {
            $limit = if ($state.preview) { [int]::MaxValue } else { 8 }
            $rects = [Grabber]::FindRects([string]$mask.title, [string]$mask.proc, $limit)
            if ((@($rects).Count -eq 0) -and [string]$mask.title -eq '' -and [string]$mask.proc -ne '') {
                $rects = [Grabber]::FindRects([string]$mask.proc, '', $limit)
            }
            foreach ($r in $rects) {
                if ($null -eq $r -or @($r).Count -lt 4) { continue }
                [Grabber]::MaskRect([int]$r[0], [int]$r[1], [int]$r[2], [int]$r[3])
            }
        } catch { if ($state.preview) { throw 'cannot apply preview mask' } }
    }
}

function Take-Sample() {
    $old = $state.surface
    $state.surface = $null
    $before = Resolve-Target
    $state.observed = $before
    if ($before.Reason) { Invalidate-Sample $before.Reason; return $false }
    [Grabber]::SetRegion($before.X, $before.Y, $before.W, $before.H)
    $sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $copied = [Grabber]::Grab()
    if ($state.mode -eq 'window') {
        $after = Resolve-Target
        $state.observed = $after
        if ($after.Reason) { Invalidate-Sample $after.Reason; return $false }
        if (-not $before.SameTargetAndBounds($after)) { Invalidate-Sample 'target_changed'; return $false }
    }
    if (-not $copied) { throw 'BitBlt failed' }
    Apply-Masks
    if ($null -ne $old -and -not $old.target.SameTargetAndBounds($before)) {
        $state.previous = $null
        $state.previous2 = $null
    }
    if ($state.mode -eq 'window' -and $state.lock -and $null -eq $state.lockedWindow) { $state.lockedWindow = $before }
    $state.sampleId += 1
    $state.surface = @{ target = $before; id = $state.sampleId; at = $sampledAt }
    $state.observed = $before
    $state.status = 'ok'; $state.reason = ''
    return $true
}

# Check whether the retained bitmap still belongs to the current capture target.
# No live recapture here. Optional exact IDs never silently select another frame.
function Update-SurfaceValidity() {
    if ($null -ne $state.surface -and $state.mode -eq 'window') {
        $target = Resolve-Target
        $state.observed = $target
        if ($target.Reason) { Invalidate-Sample $target.Reason }
        elseif (-not $state.surface.target.SameTargetAndBounds($target)) { Invalidate-Sample 'target_changed' }
    }
}

function Test-Surface($command) {
    Update-SurfaceValidity
    if ($null -eq $state.surface) {
        Publish-Transition
        $failure = With-Provenance @{ ev = 'blocked'; id = $command.id; ok = $false }
        if ($state.status -ne 'blocked') { $failure.captureStatus = 'blocked'; $failure.captureReason = 'no_sample' }
        Emit $failure
        return $false
    }
    if ($null -ne $command.sampleId -and [long]$command.sampleId -ne $state.surface.id) {
        $failure = With-Provenance @{ ev = 'blocked'; id = $command.id; ok = $false }
        $failure.captureStatus = 'blocked'; $failure.captureReason = 'sample_replaced'
        Emit $failure
        return $false
    }
    return $true
}

Emit @{ ev = 'ready'; pid = $PID }
$frameInterval = 1000.0 / $state.fps
$sampleClock = [System.Diagnostics.Stopwatch]::StartNew()
$nextSampleAt = 0

while ($true) {
    $command = $null
    if (Test-Path -LiteralPath $StateFile) {
        try {
            $raw = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 -ErrorAction Stop
            Remove-Item -LiteralPath $StateFile -Force -ErrorAction Stop
            if ($raw -and $raw.Trim().Length -gt 0) { $command = $raw | ConvertFrom-Json }
        } catch {
            $command = @{ cmd = 'bad'; msg = $_.Exception.Message }
        }
    }

    if ($null -ne $command) {
        $id = if ($command.id) { [int]$command.id } else { 0 }
        try {
            switch ($command.cmd) {
                'exit' {
                    if ($script:rawEnabled -and (Test-Path -LiteralPath $script:rawTmpDir)) {
                        Remove-Item -LiteralPath $script:rawTmpDir -Recurse -Force -ErrorAction SilentlyContinue
                    }
                    Emit @{ ev = 'bye'; id = $id }
                    exit 0
                }
                'start' {
                    $state.running = $false
                    Invalidate-Sample '' 'idle'
                    $state.title = [string]$command.title; $state.proc = [string]$command.proc
                    $state.lock = if ($null -ne $command.lock) { [bool]$command.lock } else { $true }
                    $state.lockedWindow = $null; $state.observed = $null; $state.announced = ''
                    $state.masks = @($command.mask | Where-Object { $_ -and ($_.title -or $_.proc) })
                    $state.region = $command.region
                    $mode = if ($command.mode) { $command.mode } else { $command.sourceMode }
                    if ($mode -and $mode -notin @('window', 'screen', 'region')) { throw 'invalid capture mode' }
                    if ($null -ne $state.region -or $mode -eq 'region') {
                        if (@($state.region).Count -ne 4) { throw 'region must have four coordinates' }
                        $state.mode = 'region'
                    } elseif ($mode) { $state.mode = $mode }
                    elseif ($state.title -or $state.proc) { $state.mode = 'window' }
                    else { throw 'explicit capture mode required without a window selector' }
                    $state.once = $command.once -eq $true
                    $state.preview = $command.preview -eq $true -and $state.once -and $state.mode -eq 'window'
                    $state.previewHwnd = [long]$command.hwnd; $state.previewPid = [uint32]$command.pid
                    $state.videoBoxIntervalMs = if ($state.mode -eq 'window' -and -not $state.once -and $command.videoBoxIntervalMs -gt 0) {
                        [math]::Max(5000, [math]::Min(120000, [int]$command.videoBoxIntervalMs))
                    } else { 0 }
                    $state.nextVideoBoxAt = 0
                    $state.fps = if ($command.fps) { [math]::Max(1, [math]::Min(30, [int]$command.fps)) } else { 8 }
                    $state.gridW = if ($command.grid) { [int]$command.grid[0] } else { 64 }
                    $state.gridH = if ($command.grid) { [int]$command.grid[1] } else { 36 }
                    if ($state.gridW -lt 1 -or $state.gridW -gt 512 -or $state.gridH -lt 1 -or $state.gridH -gt 512) { throw 'invalid capture grid' }
                    $state.tolerance = if ($null -ne $command.tolerance) { [int]$command.tolerance } else { 12 }
                    $frameInterval = 1000.0 / $state.fps
                    $state.frames = 0; $state.lastDiff = 0.0
                    $state.startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    if ($script:rawEnabled) {
                        Initialize-RawFrames
                        $state.raw.cropRev = if ($null -ne $command.cropRev) { [int]$command.cropRev } else { 0 }
                        $state.raw.streamId = if ($command.streamId) { [string]$command.streamId } else { '' }
                    }
                    $content = 0
                    if (Take-Sample) {
                        $state.previous = [Grabber]::GridFromSurface($state.gridW, $state.gridH)
                        $content = [math]::Round([Grabber]::NonBlackShare(), 3)
                    }
                    $state.running = $true
                    $nextSampleAt = $sampleClock.ElapsedMilliseconds + $frameInterval
                    Emit (With-Provenance @{
                        ev = 'started'; id = $id; running = $true
                        grid = @($state.gridW, $state.gridH); fps = $state.fps; content = $content
                        locked = ($null -ne $state.lockedWindow)
                        masks = @($state.masks)
                    })
                    Publish-Transition
                }
                'stop' {
                    $state.running = $false
                    Invalidate-Sample '' 'idle'
                    $state.observed = $null
                    $state.lockedWindow = $null
                    Emit (With-Provenance @{ ev = 'stopped'; id = $id; frames = $state.frames })
                }
                { $_ -in 'save', 'saveband', 'ocr', 'profile' } {
                    if (-not (Test-Surface $command)) { break }
                    $path = [string]$command.path
                    $maxWidth = if ($command.maxWidth) { [int]$command.maxWidth } else { 0 }
                    $outW = 0; $outH = 0
                    $rect = @($command.rect)
                    $crop = $command.crop -eq $true
                    switch ($command.cmd) {
                        { $_ -in 'save', 'saveband' } {
                            if ($null -ne $command.rect -and $rect.Count -eq 4) {
                                $ok = [Grabber]::SavePngRect($path, [int]$rect[0], [int]$rect[1], [int]$rect[2], [int]$rect[3], $maxWidth, [ref]$outW, [ref]$outH)
                                $saveMode = 'rect'
                            } elseif ($command.cmd -eq 'saveband') {
                                $top = if ($null -ne $command.top) { [double]$command.top } else { 0.55 }
                                $bottom = if ($null -ne $command.bottom) { [double]$command.bottom } else { 1.0 }
                                $ok = [Grabber]::SavePngBand($path, $top, $bottom, $maxWidth, [ref]$outW, [ref]$outH)
                                $saveMode = 'band'
                            } else {
                                $ok = [Grabber]::SavePng($path, $maxWidth, $crop, [ref]$outW, [ref]$outH)
                                $saveMode = 'full'
                            }
                            if (-not $ok) { throw 'cannot copy sampled surface to output PNG' }
                            Emit (With-Provenance @{
                                ev = if ($command.cmd -eq 'save') { 'saved' } else { 'saveband' }
                                id = $id; ok = $true; path = $path; bytes = (Get-Item -LiteralPath $path).Length
                                w = $outW; h = $outH; cropped = $crop; mode = $saveMode
                                content = [math]::Round([Grabber]::NonBlackShare(), 3)
                            })
                        }
                        'ocr' {
                            $tempPath = Join-Path $env:TEMP ("dsh-gc-ocr-" + $PID + ".png")
                            try {
                                if (-not [Grabber]::SavePng($tempPath, 0, $false, [ref]$outW, [ref]$outH)) { throw 'cannot copy sampled surface for OCR' }
                                $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
                                $ocr = Invoke-OcrFile $tempPath
                                Emit (With-Provenance @{ ev = 'ocr'; id = $id; ok = $true; ms = $stopwatch.ElapsedMilliseconds; w = $outW; h = $outH; lines = $ocr.lines })
                            } finally {
                                Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
                            }
                        }
                        'profile' {
                            $bx = 0; $by = 0; $bw = 0; $bh = 0
                            $ok = [Grabber]::ContentBounds([ref]$bx, [ref]$by, [ref]$bw, [ref]$bh)
                            $response = With-Provenance @{
                                ev = 'profile'; id = $id; row = @([Grabber]::RowLit()); col = @([Grabber]::ColLit())
                                ok = $ok; w = $bw; h = $bh
                            }
                            $response.x = $bx; $response.y = $by
                            Emit $response
                        }
                    }
                }
                'status' {
                    Update-SurfaceValidity
                    if ($state.running) { Publish-Transition }
                    Emit (With-Provenance @{
                        ev = 'status'; id = $id; running = $state.running; frames = $state.frames
                        fps = $state.fps; diff = $state.lastDiff; locked = ($null -ne $state.lockedWindow)
                        masks = @($state.masks.Count)
                        secs = if ($state.startedAt -eq 0) { 0 } else { [math]::Round(([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.startedAt) / 1000, 1) }
                    })
                }
                default { throw "unknown command: $($command.cmd) $($command.msg)" }
            }
        } catch {
            if ($command.cmd -eq 'start') { Invalidate-Sample 'capture_failed' 'error' }
            $failure = With-Provenance @{ ev = 'error'; id = $id; msg = $_.Exception.Message; ok = $false }
            $failure.captureStatus = 'error'; $failure.captureReason = 'command_failed'
            Emit $failure
        }
    }

    if ($state.running -and -not $state.once) {
        # Poll the mailbox without taking a fresh sample for every command.
        # In particular a save followed by saveband/OCR can use the same surface.
        $wait = $nextSampleAt - $sampleClock.ElapsedMilliseconds
        if ($wait -gt 0) {
            if (-not (Test-Path -LiteralPath $StateFile)) { Start-Sleep -Milliseconds ([int][math]::Ceiling([math]::Min(15, $wait))) }
            continue
        }
        try {
            $nextSampleAt = $sampleClock.ElapsedMilliseconds + $frameInterval
            $startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if (Take-Sample) {
                if ($script:rawEnabled) { Write-RawFrame }
                $grid = [Grabber]::GridFromSurface($state.gridW, $state.gridH)
                if ($null -eq $state.previous) {
                    # First sample after a re-bind ('start', 'target_changed', 'idle'):
                    # there is no baseline, so report a full change rather than letting
                    # Diff() dereference a null previous grid (killed the sampler 2026-12-06).
                    $state.lastDiff = 1.0
                    $rows = @(for ($gy = 0; $gy -lt $state.gridH; $gy++) { $state.gridW })
                } else {
                    $state.lastDiff = [Grabber]::Diff($state.previous, $grid, $state.tolerance)
                    $rows = [Grabber]::RowCounts($state.previous, $grid, $state.gridW, $state.gridH, $state.tolerance)
                }
                $back = if ($null -eq $state.previous2) { 1.0 } else { [Grabber]::Diff($state.previous2, $grid, $state.tolerance) }
                $state.previous2 = $state.previous
                $state.previous = $grid
                $state.frames += 1
                Publish-Transition
                $message = With-Provenance @{
                    ev = 'frame'; i = $state.frames; diff = [math]::Round($state.lastDiff, 4)
                    rows = @($rows); cols = $state.gridW; back = [math]::Round($back, 4)
                    ms = [int]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $startedAt)
                }
                if ($state.videoBoxIntervalMs -gt 0 -and $sampleClock.ElapsedMilliseconds -ge $state.nextVideoBoxAt) {
                    $state.nextVideoBoxAt = $sampleClock.ElapsedMilliseconds + $state.videoBoxIntervalMs
                    try { $message.density = [Convert]::ToBase64String([Grabber]::DensityFromSurface(64, 36)) }
                    catch { $message.density = '' } # Optional inspection must never stop sampling.
                }
                Emit $message
            } else { Publish-Transition }
        } catch {
            $state.running = $false
            Invalidate-Sample 'capture_failed' 'error'
            Publish-Transition
            Emit (With-Provenance @{ ev = 'error'; id = 0; msg = $_.Exception.Message })
        }
    } else { Start-Sleep -Milliseconds 40 }
}
