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
# Screen pixels only: a covered or hidden window captures what is on screen.
param([Parameter(Mandatory = $true)][string]$StateFile)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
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
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int w, int h);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int dx, int dy, int dw, int dh, IntPtr src, int sx, int sy, int sw, int sh, int rop);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern bool GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, byte[] bits, ref BITMAPINFO bi, uint usage);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern int FillRect(IntPtr dc, ref RECT rc, IntPtr brush);
    [DllImport("gdi32.dll")] static extern IntPtr CreateSolidBrush(uint color);


    public delegate bool EnumProc(IntPtr h, IntPtr p);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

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

    public static void Init() {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        screenDc = GetDC(IntPtr.Zero);
    }

    static void EnsureSurface(int w, int h) {
        if (w == width && h == height && memBmp != IntPtr.Zero) return;
        if (memDc != IntPtr.Zero) DeleteDC(memDc);
        if (memBmp != IntPtr.Zero) DeleteObject(memBmp);
        width = w; height = h;
        memDc = CreateCompatibleDC(screenDc);
        memBmp = CreateCompatibleBitmap(screenDc, w, h);
        SelectObject(memDc, memBmp);
    }

    public static void SetRegion(int x, int y, int w, int h) {
        originX = x; originY = y;
        EnsureSurface(w, h);
    }

    public static bool Grab() {
        return BitBlt(memDc, 0, 0, width, height, screenDc, originX, originY, SRCCOPY);
    }

    public static byte[] GrabGrid(int gw, int gh) {
        IntPtr dc = CreateCompatibleDC(screenDc);
        IntPtr bmp = CreateCompatibleBitmap(screenDc, gw, gh);
        IntPtr old = SelectObject(dc, bmp);
        SetStretchBltMode(dc, HALFTONE);
        StretchBlt(dc, 0, 0, gw, gh, screenDc, originX, originY, width, height, SRCCOPY);
        byte[] buf = new byte[gw * gh * 4];
        BITMAPINFO bi = new BITMAPINFO();
        bi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bi.bmiHeader.biWidth = gw;
        bi.bmiHeader.biHeight = -gh;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = 0;
        GetDIBits(dc, bmp, 0, (uint)gh, buf, ref bi, 0);
        SelectObject(dc, old);
        DeleteObject(bmp);
        DeleteDC(dc);
        return buf;
    }

    public static double Diff(byte[] a, byte[] b, int tolerance) {
        if (b == null || a.Length != b.Length) return 1.0;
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
        if (b == null || a.Length != b.Length || a.Length != gw * gh * 4) return rows;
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
        byte[] grid = GrabGrid(32, 18);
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
        StretchBlt(dc, 0, 0, gw, gh, memDc, 0, 0, width, height, SRCCOPY);
        byte[] buf = new byte[gw * gh * 4];
        BITMAPINFO bi = new BITMAPINFO();
        bi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bi.bmiHeader.biWidth = gw;
        bi.bmiHeader.biHeight = -gh;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        bi.bmiHeader.biCompression = 0;
        GetDIBits(dc, bmp, 0, (uint)gh, buf, ref bi, 0);
        SelectObject(dc, old);
        DeleteObject(bmp);
        DeleteDC(dc);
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

    public static IntPtr FindWindow(string titleRegex, string processName, out int w, out int h) {
        w = 0; h = 0;
        IntPtr best = IntPtr.Zero;
        int bestArea = -1;
        int foundW = 0, foundH = 0;
        Regex title = string.IsNullOrEmpty(titleRegex) ? null : new Regex(titleRegex, RegexOptions.IgnoreCase);
        string proc = (processName ?? "").Trim();
        // Resolving one process name per window cost ~600 ms (GetProcessById for
        // every visible window). One GetProcesses() snapshot builds the whole map
        // once instead.
        System.Collections.Generic.Dictionary<int, string> names =
            new System.Collections.Generic.Dictionary<int, string>();
        if (proc.Length > 0) {
            foreach (System.Diagnostics.Process p in System.Diagnostics.Process.GetProcesses()) {
                try { names[p.Id] = p.ProcessName; } catch { }
            }
        }
        EnumWindows((hwnd, param) => {
            if (!IsWindowVisible(hwnd)) return true;
            int len = GetWindowTextLength(hwnd);
            string text = "";
            if (len > 0) {
                StringBuilder sb = new StringBuilder(len + 1);
                GetWindowText(hwnd, sb, sb.Capacity);
                text = sb.ToString();
            }
            if (IsExcludedTitle(text)) return true;
            if (title != null && !title.IsMatch(text)) return true;
            if (proc.Length > 0) {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return true;
                string name = "";
                if (!names.TryGetValue((int)pid, out name)) return true;
                if (!MatchesProcess(name, proc)) return true;
            }
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return true;
            int ww = r.Right - r.Left, hh = r.Bottom - r.Top;
            if (ww < 200 || hh < 150) return true;
            int area = ww * hh;
            if (area > bestArea) { bestArea = area; best = hwnd; foundW = ww; foundH = hh; }
            return true;
        }, IntPtr.Zero);
        w = foundW; h = foundH;
        return best;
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

    static string ProcessNameOf(IntPtr hwnd) {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == 0) return "";
        try { return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; }
        catch { return ""; }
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
     * A cached target handle is only reused while the window still exists, still
     * has a usable rect, is not one of our own windows, and still matches the
     * configured title/process rules. Otherwise the agent re-resolves it, which
     * is what keeps "the first matching msedge window wins" from flipping to the
     * chat window a moment later.
     */
    public static bool StillValid(IntPtr hwnd, string titleRegex, string processName) {
        if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return false;
        RECT r;
        if (!GetWindowRect(hwnd, out r)) return false;
        if (r.Right - r.Left <= 200 || r.Bottom - r.Top <= 150) return false;
        string text = WindowText(hwnd);
        if (IsExcludedTitle(text)) return false;
        if (!string.IsNullOrEmpty(titleRegex)) {
            try {
                if (!Regex.IsMatch(text, titleRegex, RegexOptions.IgnoreCase)) return false;
            } catch { return false; }
        }
        string proc = (processName ?? "").Trim();
        if (proc.Length > 0 && !MatchesProcess(ProcessNameOf(hwnd), proc)) return false;
        return true;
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

    /** Bring a hidden or minimised window forward so a screen grab can see it. */
    public static bool Raise(IntPtr hwnd) {
        bool changed = false;
        if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); changed = true; }
        if (!IsWindowVisible(hwnd)) { ShowWindow(hwnd, 5); changed = true; }
        if (GetForegroundWindow() != hwnd) { SetForegroundWindow(hwnd); changed = true; }
        return changed;
    }

    public static IntPtr Foreground() { return GetForegroundWindow(); }

    /** Restore the foreground window observed before a raise. */
    public static void RestoreForeground(IntPtr hwnd) {
        if (hwnd != IntPtr.Zero) SetForegroundWindow(hwnd);
    }

    public static bool GetVirtualScreen(out int x, out int y, out int w, out int h) {
        x = GetSystemMetrics(76);      // SM_XVIRTUALSCREEN
        y = GetSystemMetrics(77);      // SM_YVIRTUALSCREEN
        w = GetSystemMetrics(78);      // SM_CXVIRTUALSCREEN
        h = GetSystemMetrics(79);      // SM_CYVIRTUALSCREEN
        return w > 0 && h > 0;
    }

    public static bool GetRect(IntPtr hwnd, out int x, out int y, out int w, out int h) {
        x = 0; y = 0; w = 0; h = 0;
        RECT r;
        if (!GetWindowRect(hwnd, out r)) return false;
        x = r.Left; y = r.Top; w = r.Right - r.Left; h = r.Bottom - r.Top;
        return true;
    }
}
'@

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
    running = $false
    hwnd = [IntPtr]::Zero
    title = ''
    proc = ''
    lock = $true
    masks = @()
    region = $null
    fps = 8
    gridW = 64
    gridH = 36
    tolerance = 12
    frames = 0
    startedAt = 0.0
    previous = $null
    previous2 = $null
    lastDiff = 0.0
    raised = $false
    previousForeground = [IntPtr]::Zero
}

function Emit($obj) {
    $stdout.WriteLine(($obj | ConvertTo-Json -Compress))
    $stdout.Flush()
}

function Get-WindowBounds($hwnd) {
    $x = 0; $y = 0; $ww = 0; $hh = 0
    [void][Grabber]::GetRect($hwnd, [ref]$x, [ref]$y, [ref]$ww, [ref]$hh)
    return @{ x = $x; y = $y; w = $ww; h = $hh }
}

function Resolve-Target() {
    if ($null -ne $state.region) {
        $state.hwnd = [IntPtr]::Zero
        return @{
            x = [int]$state.region[0]; y = [int]$state.region[1]
            w = [int]$state.region[2]; h = [int]$state.region[3]
        }
    }
    if ($state.title -eq '' -and $state.proc -eq '') {
        $state.hwnd = [IntPtr]::Zero
        $vx = 0; $vy = 0; $vw = 0; $vh = 0
        [void][Grabber]::GetVirtualScreen([ref]$vx, [ref]$vy, [ref]$vw, [ref]$vh)
        return @{ x = $vx; y = $vy; w = $vw; h = $vh }
    }

    # Locked handle first. Two windows can match the same process rule (the game
    # in one msedge window, the DSH chat in another), and re-resolving every time
    # means the capture follows whatever is in front. The cache is only trusted
    # while the window still exists and still matches the rule.
    if ($state.lock -and $state.hwnd -ne [IntPtr]::Zero) {
        if ([Grabber]::StillValid($state.hwnd, $state.title, $state.proc)) {
            return Get-WindowBounds $state.hwnd
        }
        $state.hwnd = [IntPtr]::Zero
    }

    $w = 0; $h = 0
    $hwnd = [IntPtr][Grabber]::FindWindow($state.title, $state.proc, [ref]$w, [ref]$h)
    if ($hwnd -eq [IntPtr]::Zero) {
        throw "no visible window matched title='$($state.title)' process='$($state.proc)'"
    }
    $state.hwnd = $hwnd
    return Get-WindowBounds $hwnd
}

# Paint the configured mask windows black on the grabbed surface. The pet opens
# a small always-on-top window for its bubble; without this the bubble (and the
# previous reply inside it) is part of every frame the model sees. Mask rects are
# re-resolved per call and simply skipped when the mask window is gone.
function Apply-Masks() {
    if ($null -eq $state.masks -or $state.masks.Count -eq 0) { return }
    foreach ($mask in $state.masks) {
        try {
            $rects = [Grabber]::FindRects([string]$mask.title, [string]$mask.proc, 8)
            # Convenience fallback: a proc-only rule that matches no process is
            # almost always naming the window title instead. The shipped pet runs
            # as an electron app whose window title starts with "dsh-pet", so the
            # default rule `{ proc = "dsh-pet" }` would otherwise mask nothing.
            if ((@($rects).Count -eq 0) -and [string]$mask.title -eq '' -and [string]$mask.proc -ne '') {
                $rects = [Grabber]::FindRects([string]$mask.proc, '', 8)
            }
            if ($null -eq $rects) { continue }
            foreach ($r in $rects) {
                if ($null -eq $r -or @($r).Count -lt 4) { continue }
                [Grabber]::MaskRect([int]$r[0], [int]$r[1], [int]$r[2], [int]$r[3])
            }
        } catch {
            # A moved/closed mask window must never fail a capture.
        }
    }
}

# Parse the optional mask list: [{ "title": "..." }] or [{ "proc": "dsh-pet" }].
function Set-Masks($value) {
    $state.masks = @()
    if ($null -eq $value) { return }
    foreach ($entry in @($value)) {
        if ($null -eq $entry) { continue }
        $t = if ($null -ne $entry.title) { [string]$entry.title } else { '' }
        $p = if ($null -ne $entry.proc) { [string]$entry.proc } else { '' }
        if ($t -ne '' -or $p -ne '') { $state.masks += @{ title = $t; proc = $p } }
    }
}

Emit @{ ev = 'ready'; pid = $PID }

$frameInterval = 1000.0 / $state.fps

while ($true) {
    $command = $null
    if (Test-Path -LiteralPath $StateFile) {
        try {
            $raw = Get-Content -LiteralPath $StateFile -Raw -ErrorAction Stop
            Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue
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
                    Emit @{ ev = 'bye'; id = $id }
                    exit 0
                }
                'start' {
                    $state.running = $false
                    $state.title = if ($command.title) { [string]$command.title } else { '' }
                    $state.proc = if ($command.proc) { [string]$command.proc } else { '' }
                    $state.lock = if ($null -ne $command.lock) { [bool]$command.lock } else { $true }
                    $state.hwnd = [IntPtr]::Zero
                    Set-Masks $command.mask
                    $state.region = $command.region
                    $state.fps = if ($command.fps) { [math]::Max(1, [math]::Min(30, [int]$command.fps)) } else { 8 }
                    if ($command.grid) {
                        $state.gridW = [int]$command.grid[0]
                        $state.gridH = [int]$command.grid[1]
                    }
                    $state.tolerance = if ($null -ne $command.tolerance) { [int]$command.tolerance } else { 12 }
                    $frameInterval = 1000.0 / $state.fps
                    $target = Resolve-Target
                    if ($command.raise -and $state.hwnd -ne [IntPtr]::Zero) {
                        $state.previousForeground = [Grabber]::Foreground()
                        $state.raised = [Grabber]::Raise($state.hwnd)
                        if ($state.raised) {
                            Start-Sleep -Milliseconds 650
                            # The rect changes when a minimised window returns.
                            $target = Resolve-Target
                        }
                    }
                    [Grabber]::SetRegion($target.x, $target.y, $target.w, $target.h)
                    [void][Grabber]::Grab()
                    Apply-Masks
                    if ($state.masks.Count -gt 0) {
                        $state.previous = [Grabber]::GridFromSurface($state.gridW, $state.gridH)
                    } else {
                        $state.previous = [Grabber]::GrabGrid($state.gridW, $state.gridH)
                    }
                    # No "two samples back" yet: the first frame cannot be a flash return.
                    $state.previous2 = $null
                    $state.frames = 0
                    $state.startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    $content = [math]::Round([Grabber]::NonBlackShare(), 3)
                    if ($content -lt 0.02) {
                        throw 'captured region is almost entirely black — the target window may be minimised, hidden, or in exclusive fullscreen'
                    }
                    $state.running = $true
                    Emit @{
                        ev = 'started'; id = $id; hwnd = $state.hwnd.ToInt64()
                        title = [Grabber]::WindowText($state.hwnd)
                        x = $target.x; y = $target.y; w = $target.w; h = $target.h
                        grid = @($state.gridW, $state.gridH); fps = $state.fps; content = $content
                        locked = ($state.hwnd -ne [IntPtr]::Zero)
                        masks = @($state.masks | ForEach-Object { @{ title = $_.title; proc = $_.proc } })
                    }
                }
                'stop' {
                    $state.running = $false
                    if ($state.raised) {
                        [Grabber]::RestoreForeground($state.previousForeground)
                        $state.raised = $false
                        $state.previousForeground = [IntPtr]::Zero
                    }
                    Emit @{ ev = 'stopped'; id = $id; frames = $state.frames }
                }
                'save' {
                    if (-not $state.running) { [void][Grabber]::Grab() }
                    Apply-Masks
                    $path = [string]$command.path
                    $maxWidth = if ($command.maxWidth) { [int]$command.maxWidth } else { 0 }
                    $crop = $command.crop -eq $true
                    $outW = 0
                    $outH = 0
                    $rect = @($command.rect)
                    if ($null -ne $command.rect -and $rect.Count -eq 4) {
                        # Explicit pixel rect wins over the letterbox auto-crop.
                        $ok = [Grabber]::SavePngRect(
                            $path,
                            [int]$rect[0], [int]$rect[1], [int]$rect[2], [int]$rect[3],
                            $maxWidth, [ref]$outW, [ref]$outH)
                        $mode = 'rect'
                    } else {
                        $ok = [Grabber]::SavePng($path, $maxWidth, $crop, [ref]$outW, [ref]$outH)
                        $mode = 'full'
                    }
                    $bytes = 0
                    if ($ok -and (Test-Path -LiteralPath $path)) { $bytes = (Get-Item -LiteralPath $path).Length }
                    Emit @{
                        ev = 'saved'; id = $id; ok = $ok; path = $path; bytes = $bytes
                        w = $outW; h = $outH; cropped = $crop; mode = $mode
                        content = [math]::Round([Grabber]::NonBlackShare(), 3)
                    }
                }
                'saveband' {
                    if (-not $state.running) { [void][Grabber]::Grab() }
                    Apply-Masks
                    $maxWidth = if ($command.maxWidth) { [int]$command.maxWidth } else { 0 }
                    $outW = 0
                    $outH = 0
                    $rect = @($command.rect)
                    if ($null -ne $command.rect -and $rect.Count -eq 4) {
                        $ok = [Grabber]::SavePngRect(
                            [string]$command.path,
                            [int]$rect[0], [int]$rect[1], [int]$rect[2], [int]$rect[3],
                            $maxWidth, [ref]$outW, [ref]$outH)
                        $mode = 'rect'
                    } else {
                        $top = if ($null -ne $command.top) { [double]$command.top } else { 0.55 }
                        $bottom = if ($null -ne $command.bottom) { [double]$command.bottom } else { 1.0 }
                        $ok = [Grabber]::SavePngBand([string]$command.path, $top, $bottom, $maxWidth, [ref]$outW, [ref]$outH)
                        $mode = 'band'
                    }
                    Emit @{ ev = 'saveband'; id = $id; ok = $ok; path = [string]$command.path; w = $outW; h = $outH; mode = $mode }
                }                'ocr' {
                    if (-not $state.running) { [void][Grabber]::Grab() }
                    Apply-Masks
                    $tempPath = Join-Path $env:TEMP ("dsh-gc-ocr-" + $PID + ".png")
                    $outW = 0
                    $outH = 0
                    $ok = [Grabber]::SavePng($tempPath, 0, $false, [ref]$outW, [ref]$outH)
                    $lines = @()
                    $ms = 0
                    if ($ok) {
                        $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
                        $ocr = Invoke-OcrFile $tempPath
                        $ms = $stopwatch.ElapsedMilliseconds
                        $lines = $ocr.lines
                        Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
                    }
                    Emit @{ ev = 'ocr'; id = $id; ok = $ok; ms = $ms; w = $outW; h = $outH; lines = $lines }
                }                'profile' {
                    $bx = 0; $by = 0; $bw = 0; $bh = 0
                    $ok = [Grabber]::ContentBounds([ref]$bx, [ref]$by, [ref]$bw, [ref]$bh)
                    Emit @{
                        ev = 'profile'; id = $id
                        row = @([Grabber]::RowLit()); col = @([Grabber]::ColLit())
                        ok = $ok; x = $bx; y = $by; w = $bw; h = $bh
                    }
                }                'status' {
                    Emit @{
                        ev = 'status'; id = $id; running = $state.running; frames = $state.frames
                        title = [Grabber]::WindowText($state.hwnd)
                        fps = $state.fps; hwnd = $state.hwnd.ToInt64(); diff = $state.lastDiff
                        locked = ($state.lock -and $state.hwnd -ne [IntPtr]::Zero)
                        masks = @($state.masks.Count)
                        secs = if ($state.startedAt -eq 0) { 0 } else { [math]::Round(([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $state.startedAt) / 1000, 1) }
                    }
                }
                default {
                    Emit @{ ev = 'error'; id = $id; msg = "unknown command: $($command.cmd) $($command.msg)" }
                }
            }
        } catch {
            Emit @{ ev = 'error'; id = $id; msg = $_.Exception.Message }
        }
    }

    if ($state.running) {
        try {
            $startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            if ([Grabber]::Grab()) {
                Apply-Masks
                if ($state.masks.Count -gt 0) {
                    $grid = [Grabber]::GridFromSurface($state.gridW, $state.gridH)
                } else {
                    $grid = [Grabber]::GrabGrid($state.gridW, $state.gridH)
                }
                $state.lastDiff = [Grabber]::Diff($state.previous, $grid, $state.tolerance)
                # Two extra numbers per frame, both nearly free while the grid is
                # already in hand: the vertical shape of the change (so the host
                # can tell a subtitle from a cut) and the distance to the sample
                # two steps back (so a one-frame flash can be named as such).
                $rows = [Grabber]::RowCounts($state.previous, $grid, $state.gridW, $state.gridH, $state.tolerance)
                $back = if ($null -eq $state.previous2) { 1.0 } else { [Grabber]::Diff($state.previous2, $grid, $state.tolerance) }
                $state.previous2 = $state.previous
                $state.previous = $grid
                $state.frames += 1
                Emit @{
                    ev = 'frame'; i = $state.frames
                    diff = [math]::Round($state.lastDiff, 4)
                    rows = @($rows); cols = $state.gridW
                    back = [math]::Round($back, 4)
                    ms = [int]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $startedAt)
                }
            } else {
                $state.running = $false
                Emit @{ ev = 'error'; id = 0; msg = 'BitBlt failed' }
            }
            $busy = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $startedAt
            $sleep = [int]($frameInterval - $busy)
            # Sleep in small slices and wake as soon as a command file appears:
            # a plain Start-Sleep would make every save/stop wait up to one frame
            # interval (half a second at 2 fps), which is most of a look's latency.
            $slept = 0
            while ($slept -lt $sleep -and -not (Test-Path -LiteralPath $StateFile)) {
                Start-Sleep -Milliseconds 15
                $slept += 15
            }
        } catch {
            $state.running = $false
            Emit @{ ev = 'error'; id = 0; msg = $_.Exception.Message }
        }
    } else {
        Start-Sleep -Milliseconds 40
    }
}
