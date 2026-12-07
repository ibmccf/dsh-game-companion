using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Windows.Forms;

namespace DshPet
{
    /// <summary>
    /// Topmost layered window that renders the static pet and its plain-text
    /// bubble through UpdateLayeredWindow (per-pixel alpha, no colour key).
    /// Click-through by default; the tray toggles a temporary move mode.
    /// </summary>
    public sealed class PetWindow : Form
    {
        private const int WM_NCHITTEST = 0x0084;
        private const int WM_MOUSEMOVE = 0x0200;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_LBUTTONUP = 0x0202;
        private const int WM_RBUTTONUP = 0x0205;
        private const int WM_ENTERSIZEMOVE = 0x0231;
        private const int WM_EXITSIZEMOVE = 0x0232;
        private const int WM_DPICHANGED = 0x02E0;
        private const int WM_DISPLAYCHANGE = 0x007E;
        private const int WM_SETTINGCHANGE = 0x001A;
        private const int HTCLIENT = 1;
        private const int HTCAPTION = 2;
        /** Ctrl+Alt+P: turn the window into a pure picture until pressed again. */
        private const int HOTKEY_PASS_THROUGH = 0x4A51;

        private readonly PetCore _core;
        private readonly int _positionX;
        private readonly int _positionY;

        private LayeredSurface _surface;
        private SpriteImage _sprite;
        private Bitmap _scaledPet;
        private int _scaledWidth;
        private int _scaledHeight;
        private string _imagePath;
        private int _petSize;
        private int _bubbleWidth;
        private double _scale = 1.0;
        private int _anchorX;
        private int _anchorY;
        private bool _clickThroughWanted = true;
        private bool _moveMode;
        /** Display size as a percentage of the base size. */
        private int _sizePercent = 100;
        private bool _pressing;
        private Point _pressScreen;
        private Rectangle _pressBounds;
        private bool _draggingManual;
        private long _bounceStartMs;
        /** Built by the host so a right-click shows the same menu as the tray. */
        public Func<ContextMenuStrip> MenuProvider;
        /** True between WM_ENTERSIZEMOVE and WM_EXITSIZEMOVE. */
        private bool _dragging;
        /** Ctrl+Alt+P made the whole window a picture (no drag, no clicks). */
        private bool _forcePassThrough;
        /** Whether the cursor is over an opaque pet pixel right now. */
        private bool _cursorOverPet;
        private bool _alwaysOnTop = true;
        private bool _excludeFromCapture;
        private bool _initialized;
        private bool _allowClose;
        private bool _disposedInternally;
        private PetVisual _visual = new PetVisual();
        private long _lastRenderMs;
        private long _lastScaleCheckMs;
        /** Rendered frames, for the 30 fps claim (V4-2). */
        private int _frames;
        private long _framesSince;
        private PetPackRuntime _pack;
        private string _packPath = "";
        private System.Windows.Forms.Timer _animTimer;
        private Bitmap _measureBitmap;
        private Graphics _measureGraphics;
        private int _lastPetX;
        private int _lastPetY;
        private Font _badgeFont;
        private int _badgeFontPx;

        public event Action<int, int> PositionChanged;
        public event Action MoveModeFinished;

        public PetWindow(PetCore core, AppConfig cfg)
        {
            _core = core;
            _imagePath = cfg.ImagePath == null ? "" : cfg.ImagePath;
            _petSize = cfg.PetSize;
            _sizePercent = cfg.PetScalePercent;
            _bubbleWidth = cfg.BubbleWidth;
            _positionX = cfg.PositionX;
            _positionY = cfg.PositionY;
            _clickThroughWanted = cfg.ClickThrough;
            _alwaysOnTop = cfg.AlwaysOnTop;
            _excludeFromCapture = cfg.ExcludeFromCapture;
            // Move mode is a persistent choice now: once the tray turns it on the
            // pet stays draggable until it is turned off again.
            _moveMode = cfg.PetMoveMode;

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            TopMost = cfg.AlwaysOnTop;
            Text = "肥鱼桌宠";
            Name = "DshPetWindow";
            SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
            DoubleBuffered = false;

            _measureBitmap = new Bitmap(1, 1, PixelFormat.Format32bppPArgb);
            _measureGraphics = Graphics.FromImage(_measureBitmap);
            _measureGraphics.SmoothingMode = SmoothingMode.AntiAlias;
            _measureGraphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
            _measureGraphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            LoadPack(cfg.PetPackPath);
            // Blink and breath need frames even when nothing else changes; the
            // Host tick is 80-120 ms, which is too coarse for a 90 ms blink.
            // 33 ms is the plan's 30 fps target; the size gate inside RenderNow
            // keeps an idle pet from doing that much work.
            _animTimer = new System.Windows.Forms.Timer();
            _animTimer.Interval = 33;
            _animTimer.Tick += delegate
            {
                if (Visible && _initialized && (_pack != null || _bounceStartMs > 0)) RenderNow(Clock.UtcMs());
                UpdateCursorInteraction();
                ReportAnimRate();
            };
            _animTimer.Start();
        }

        public bool PetVisible
        {
            get { return Visible; }
        }

        public int AnchorX
        {
            get { return _anchorX; }
        }

        public int AnchorY
        {
            get { return _anchorY; }
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
                if (WantTransparent()) cp.ExStyle |= Native.WS_EX_TRANSPARENT;
                return cp;
            }
        }

        public void ShowPet()
        {
            if (_disposedInternally) return;
            EnsureInitialized();
            if (!Visible)
            {
                Show();
                RenderNow(Clock.UtcMs());
            }
        }

        public void HidePet()
        {
            if (Visible) Hide();
        }

        public void SetImage(string path, int petSize)
        {
            string normalized = path == null ? "" : path;
            bool changed = !string.Equals(_imagePath, normalized, StringComparison.Ordinal) || _petSize != petSize;
            _imagePath = normalized;
            _petSize = petSize;
            if (!changed || !_initialized) return;
            if (_sprite != null)
            {
                _sprite.Dispose();
                _sprite = null;
            }
            if (_scaledPet != null)
            {
                _scaledPet.Dispose();
                _scaledPet = null;
            }
            LoadSprite();
            RenderNow(Clock.UtcMs());
        }

        public void SetBubbleWidth(int width)
        {
            if (_bubbleWidth == width) return;
            _bubbleWidth = width;
            if (_initialized) RenderNow(Clock.UtcMs());
        }

        public void SetClickThrough(bool on)
        {
            _clickThroughWanted = on;
            if (_initialized) ApplyClickThroughInternal();
        }

        /// <summary>50-200 % of the base size; 100 keeps the classic footprint.</summary>
        public void SetSizePercent(int percent)
        {
            int value = Math.Max(50, Math.Min(200, percent));
            if (value == _sizePercent) return;
            _sizePercent = value;
            RebuildScaledPet();
            ClampAnchorToScreen();
            RenderNow(Clock.UtcMs());
        }

        /// <summary>Squash once and play the click sound.</summary>
        private void TriggerBounce()
        {
            _bounceStartMs = Clock.UtcMs();
            ClickSound.Play();
            RenderNow(Clock.UtcMs());
        }

        private void ShowPetMenu()
        {
            Func<ContextMenuStrip> provider = MenuProvider;
            if (provider == null) return;
            try
            {
                ContextMenuStrip menu = provider();
                if (menu == null) return;
                menu.Show(Cursor.Position);
            }
            catch (Exception ex)
            {
                Log.Warn("window", "context menu failed: " + ex.GetType().Name);
            }
        }

        public void SetMoveMode(bool on)
        {
            if (_moveMode == on) return;
            _moveMode = on;
            if (!on)
            {
                // Leaving move mode also drops the hotkey override: click-through
                // goes back to the configured default.
                _forcePassThrough = false;
                _cursorOverPet = false;
            }
            if (_initialized) ApplyClickThroughInternal();
        }

        public void SetAlwaysOnTop(bool on)
        {
            if (_alwaysOnTop == on) return;
            _alwaysOnTop = on;
            TopMost = on;
        }

        public void SetCaptureExclusion(bool on)
        {
            if (_excludeFromCapture == on) return;
            _excludeFromCapture = on;
            if (!_initialized || !IsHandleCreated) return;
            try
            {
                Native.SetWindowDisplayAffinity(Handle, on ? Native.WDA_EXCLUDEFROMCAPTURE : Native.WDA_NONE);
            }
            catch
            {
                Log.Warn("window", "SetWindowDisplayAffinity unavailable");
            }
        }

        public void ApplyVisual(PetVisual visual, long now)
        {
            if (_disposedInternally) return;
            if (!_initialized)
            {
                if (!Visible) return;
                EnsureInitialized();
            }
            if (!Visible) return;

            if (now - _lastScaleCheckMs > 1500)
            {
                _lastScaleCheckMs = now;
                double scale = Native.GetScale(Handle);
                if (Math.Abs(scale - _scale) > 0.02)
                {
                    _scale = scale;
                    RebuildScaledPet();
                }
            }

            bool changed = visual.Version != _visual.Version ||
                           visual.BubbleVisible != _visual.BubbleVisible ||
                           !string.Equals(visual.BubbleText, _visual.BubbleText, StringComparison.Ordinal) ||
                           visual.SegmentIndex != _visual.SegmentIndex ||
                           visual.Speaking != _visual.Speaking ||
                           visual.Muted != _visual.Muted ||
                           visual.Truncated != _visual.Truncated ||
                           !string.Equals(visual.Emotion, _visual.Emotion, StringComparison.Ordinal);
            _visual = visual;
            // The pack's blink is 90 ms and the mouth steps at 8-12 fps, so a
            // 120 ms gate is what made the animation look like a slideshow. While
            // the pet is talking the frame gate follows the 30 fps timer; idle
            // breathing stays on the cheap 120 ms cadence.
            long interval = (visual.BubbleVisible || visual.Speaking) ? 33 : 120;
            if (!changed && now - _lastRenderMs < interval) return;
            RenderNow(now);
        }

        public void PrepareShutdown()
        {
            _allowClose = true;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                // Every interactive pixel is a client area: a mouse-down starts a
                // manual drag or a squash, and the right button opens the menu.
                m.Result = new IntPtr(HTCLIENT);
                return;
            }
            if (m.Msg == WM_LBUTTONDOWN && _moveMode && !_forcePassThrough && !_dragging)
            {
                Point screen = Cursor.Position;
                if (IsPetPixelAt(screen))
                {
                    _pressing = true;
                    _draggingManual = false;
                    _pressScreen = screen;
                    _pressBounds = Bounds;
                    try { Native.SetCapture(Handle); } catch { }
                    return;
                }
            }
            if (m.Msg == WM_MOUSEMOVE && _pressing)
            {
                Point screen = Cursor.Position;
                int dx = screen.X - _pressScreen.X;
                int dy = screen.Y - _pressScreen.Y;
                if (!_draggingManual && (Math.Abs(dx) > 4 || Math.Abs(dy) > 4))
                {
                    _draggingManual = true;
                    _dragging = true;
                }
                if (_draggingManual)
                {
                    Bounds = new Rectangle(_pressBounds.X + dx, _pressBounds.Y + dy, _pressBounds.Width, _pressBounds.Height);
                }
                return;
            }
            if (m.Msg == WM_LBUTTONUP && _pressing)
            {
                _pressing = false;
                try { Native.ReleaseCapture(); } catch { }
                if (_draggingManual)
                {
                    _draggingManual = false;
                    _dragging = false;
                    OnDragFinished();
                }
                else
                {
                    TriggerBounce();
                }
                return;
            }
            if (m.Msg == WM_RBUTTONUP && _moveMode && !_forcePassThrough)
            {
                if (IsPetPixelAt(Cursor.Position)) ShowPetMenu();
                return;
            }
            if (m.Msg == Native.WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_PASS_THROUGH)
            {
                _forcePassThrough = !_forcePassThrough;
                ApplyClickThroughInternal();
                Log.Info("window", "pass-through hotkey -> " + (_forcePassThrough ? "on" : "off"));
                return;
            }
            base.WndProc(ref m);
            if (m.Msg == WM_ENTERSIZEMOVE)
            {
                _dragging = true;
            }
            else if (m.Msg == WM_EXITSIZEMOVE)
            {
                _dragging = false;
                if (_moveMode) OnDragFinished();
            }
            else if (m.Msg == WM_DPICHANGED || m.Msg == WM_DISPLAYCHANGE)
            {
                OnDisplayChanged();
            }
            else if (m.Msg == WM_SETTINGCHANGE)
            {
                if (_initialized && Visible) RenderNow(Clock.UtcMs());
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
        }

        protected override void OnPaint(PaintEventArgs e)
        {
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_allowClose)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _disposedInternally = true;
                try { Native.UnregisterHotKey(Handle, HOTKEY_PASS_THROUGH); } catch { }
                if (_badgeFont != null)
                {
                    _badgeFont.Dispose();
                    _badgeFont = null;
                }
                if (_surface != null)
                {
                    _surface.Dispose();
                    _surface = null;
                }
                if (_scaledPet != null)
                {
                    _scaledPet.Dispose();
                    _scaledPet = null;
                }
                if (_sprite != null)
                {
                    _sprite.Dispose();
                    _sprite = null;
                }
                if (_measureGraphics != null)
                {
                    _measureGraphics.Dispose();
                    _measureGraphics = null;
                }
                if (_measureBitmap != null)
                {
                    _measureBitmap.Dispose();
                    _measureBitmap = null;
                }
            }
            base.Dispose(disposing);
        }

        // ------------------------------------------------------------- internals

        private void EnsureInitialized()
        {
            if (_initialized) return;
            IntPtr handle = Handle;
            _scale = Native.GetScale(handle);
            LoadSprite();
            LoadPosition();
            _initialized = true;
            ApplyClickThroughInternal();
            ApplyTopMostInternal();
            ApplyCaptureExclusionInternal();
            RegisterPassThroughHotkey();
            Log.Info("window", "initialized scale=" + _scale.ToString("0.00", CultureInfo.InvariantCulture) +
                               " anchor=" + _anchorX + "," + _anchorY +
                               " pet=" + PetWidth + "x" + PetHeight +
                               " move-mode=" + (_moveMode ? "1" : "0"));
            RenderNow(Clock.UtcMs());
        }

        /// <summary>
        /// Ctrl+Alt+P toggles a temporary pass-through, so a pet parked over the
        /// game can be made a pure picture without opening the tray.
        /// </summary>
        private void RegisterPassThroughHotkey()
        {
            try
            {
                int modifiers = Native.MOD_CONTROL | Native.MOD_ALT | Native.MOD_NOREPEAT;
                if (!Native.RegisterHotKey(Handle, HOTKEY_PASS_THROUGH, modifiers, 0x50))
                    Log.Warn("window", "Ctrl+Alt+P is already taken; the pass-through hotkey is off");
            }
            catch (Exception ex)
            {
                Log.Warn("window", "hotkey registration failed: " + ex.GetType().Name);
            }
        }

        /// <summary>Try the configured pack once; a bad pack keeps the built-in picture.</summary>
        private void LoadPack(string path)
        {
            _packPath = path == null ? "" : path;
            if (_packPath.Length == 0) return;
            PetPack pack = PetPack.Load(_packPath);
            if (!pack.Ok)
            {
                Log.Warn("pack", "keeping builtin image: " + pack.Error);
                return;
            }
            _pack = new PetPackRuntime(pack);
            Log.Info("pack", "loaded name=" + pack.Name + " license=" + pack.License +
                             " layers=" + pack.Layers.Count + " canvas=" + pack.Width + "x" + pack.Height);
        }

        private void LoadSprite()
        {
            string error;
            SpriteImage loaded;
            try
            {
                loaded = SpriteLoader.Load(_imagePath, out error);
            }
            catch (Exception ex)
            {
                Log.Error("sprite", "load failed: " + ex.GetType().Name);
                return;
            }
            if (_sprite != null) _sprite.Dispose();
            _sprite = loaded;
            if (!string.IsNullOrEmpty(error)) Log.Warn("sprite", "using builtin image: " + error);
            RebuildScaledPet();
        }

        private void RebuildScaledPet()
        {
            int packWidth = Math.Max(24, (int)Math.Round(_petSize * _scale * _sizePercent / 100.0));
            if (_pack != null)
            {
                // The pack draws per layer at the display size; there is no
                // single scaled image to build here.
                _scaledWidth = packWidth;
                _scaledHeight = packWidth;
                _pack.SetSize(_scaledWidth, _scaledHeight);
                return;
            }
            if (_sprite == null || _sprite.Original == null) return;
            int height = Math.Max(24, (int)Math.Round(_petSize * _scale * _sizePercent / 100.0));
            int width = Math.Max(24, (int)Math.Round(height * (double)_sprite.OriginalWidth / _sprite.OriginalHeight));
            if (_scaledPet != null)
            {
                _scaledPet.Dispose();
                _scaledPet = null;
            }
            _scaledPet = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
            using (Graphics g = Graphics.FromImage(_scaledPet))
            {
                g.CompositingMode = CompositingMode.SourceOver;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                g.DrawImage(_sprite.Original, new Rectangle(0, 0, width, height));
            }
            _scaledWidth = width;
            _scaledHeight = height;
        }

        private void LoadPosition()
        {
            Rectangle work = Screen.PrimaryScreen == null ? new Rectangle(0, 0, 1280, 720) : Screen.PrimaryScreen.WorkingArea;
            int width = PetWidth;
            int height = PetHeight;
            if (_positionX >= 0 && _positionY >= 0)
            {
                Rectangle target = Screen.FromPoint(new Point(_positionX, _positionY)).WorkingArea;
                _anchorX = ClampInt(_positionX, target.Left, Math.Max(target.Left, target.Right - width));
                _anchorY = ClampInt(_positionY, target.Top, Math.Max(target.Top, target.Bottom - height));
            }
            else
            {
                _anchorX = work.Right - width - (int)Math.Round(36 * _scale);
                _anchorY = work.Bottom - height - (int)Math.Round(26 * _scale);
            }
        }

        private int PetWidth
        {
            get { return _scaledWidth > 0 ? _scaledWidth : (int)Math.Round(_petSize * _scale); }
        }

        private int PetHeight
        {
            get { return _scaledHeight > 0 ? _scaledHeight : (int)Math.Round(_petSize * _scale); }
        }

        private void ApplyClickThroughInternal()
        {
            if (!IsHandleCreated) return;
            int ex = Native.GetExStyle(Handle);
            bool want = WantTransparent();
            bool current = (ex & Native.WS_EX_TRANSPARENT) != 0;
            if (want == current) return;
            if (want) ex |= Native.WS_EX_TRANSPARENT;
            else ex &= ~Native.WS_EX_TRANSPARENT;
            Native.SetExStyle(Handle, ex);
            Native.SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0,
                Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE | Native.SWP_FRAMECHANGED);
            Log.Info("window", "click-through=" + (want ? "1" : "0"));
        }

        /// <summary>
        /// Whether the window should ignore the mouse right now.
        ///
        /// In move mode only the pet's opaque pixels should catch the mouse: the
        /// bubble must stay click-through so it never blocks the game behind it.
        /// Windows decides hit testing from this style, so the cursor is polled
        /// (33 ms) and the style flips when it enters or leaves the pet.
        /// </summary>
        private bool WantTransparent()
        {
            if (_forcePassThrough) return true;
            if (_moveMode) return !_cursorOverPet && !_dragging;
            return _clickThroughWanted;
        }

        /// <summary>Poll the cursor and flip the style when it crosses the pet.</summary>
        private void UpdateCursorInteraction()
        {
            if (!_initialized || !IsHandleCreated) return;
            if (!_moveMode || _dragging || !Visible)
            {
                if (_cursorOverPet)
                {
                    _cursorOverPet = false;
                    ApplyClickThroughInternal();
                }
                return;
            }
            Native.POINT point;
            bool over = Native.GetCursorPos(out point) && IsPetPixelAt(new Point(point.X, point.Y));
            if (over == _cursorOverPet) return;            _cursorOverPet = over;
            ApplyClickThroughInternal();
        }

        /// <summary>True when the screen point lands on an opaque pixel of the pet.</summary>
        private bool IsPetPixelAt(Point screen)
        {
            if (_surface == null || !IsHandleCreated) return false;
            Point client = PointToClient(screen);
            if (client.X < _lastPetX || client.Y < _lastPetY) return false;
            if (client.X >= _lastPetX + _scaledWidth || client.Y >= _lastPetY + _scaledHeight) return false;
            try
            {
                Color pixel = _surface.Bitmap.GetPixel(client.X, client.Y);
                return pixel.A > 24;
            }
            catch
            {
                return false;
            }
        }

        private void ApplyTopMostInternal()
        {
            if (IsHandleCreated) TopMost = _alwaysOnTop;
        }

        private void ApplyCaptureExclusionInternal()
        {
            if (!IsHandleCreated) return;
            try
            {
                Native.SetWindowDisplayAffinity(Handle, _excludeFromCapture ? Native.WDA_EXCLUDEFROMCAPTURE : Native.WDA_NONE);
            }
            catch
            {
            }
        }

        private void OnDragFinished()
        {
            Rectangle bounds = Bounds;
            _anchorX = bounds.Left + _lastPetX;
            _anchorY = bounds.Top + _lastPetY;
            ClampAnchorToScreen();
            RenderNow(Clock.UtcMs());
            Log.Info("window", "moved anchor=" + _anchorX + "," + _anchorY + " (move mode stays on)");
            if (PositionChanged != null)
            {
                try { PositionChanged(_anchorX, _anchorY); } catch { }
            }
            if (MoveModeFinished != null)
            {
                try { MoveModeFinished(); } catch { }
            }
        }

        private void OnDisplayChanged()
        {
            if (!_initialized) return;
            if (_dragging) return;
            double scale = Native.GetScale(Handle);
            if (Math.Abs(scale - _scale) > 0.02)
            {
                _scale = scale;
                RebuildScaledPet();
            }
            ClampAnchorToScreen();
            RenderNow(Clock.UtcMs());
        }

        private void ClampAnchorToScreen()
        {
            int width = PetWidth;
            int height = PetHeight;
            Point center = new Point(_anchorX + width / 2, _anchorY + height / 2);
            Rectangle work = Screen.FromPoint(center).WorkingArea;
            _anchorX = ClampInt(_anchorX, work.Left, Math.Max(work.Left, work.Right - width));
            _anchorY = ClampInt(_anchorY, work.Top, Math.Max(work.Top, work.Bottom - height));
        }

        private void RenderNow(long now)
        {
            if (!_initialized || !IsHandleCreated) return;
            // While the user drags, the system owns the window rect: re-presenting
            // here would fight the drag and snap the pet back (the "sudden jump").
            if (_dragging) return;
            if (_scaledPet == null && _pack == null) RebuildScaledPet();
            if (_scaledPet == null && _pack == null) return;

            PetVisual visual = _visual;
            int margin = Math.Max(3, (int)Math.Round(9 * _scale));
            BubbleLayout bubble = null;
            if (visual.BubbleVisible && !string.IsNullOrEmpty(visual.BubbleText))
            {
                bubble = BubbleRenderer.Layout(_measureGraphics, visual.BubbleText,
                    (int)Math.Round(_bubbleWidth * _scale), _scale, 6,
                    visual.SegmentIndex, visual.SegmentCount, visual.Truncated);
            }

            int petW = _scaledWidth;
            int petH = _scaledHeight;
            int gap = Math.Max(2, (int)Math.Round(4 * _scale));
            int bubbleBlock = bubble == null ? 0 : bubble.Height + bubble.TailHeight + gap;
            int contentW = Math.Max(petW, bubble == null ? 0 : bubble.Width);
            int winW = Math.Max(8, contentW + margin * 2);
            int winH = Math.Max(8, petH + margin * 2 + bubbleBlock);
            int petX = (winW - petW) / 2;
            int bubbleX = bubble == null ? 0 : (winW - bubble.Width) / 2;

            Rectangle work = Screen.FromPoint(new Point(_anchorX + petW / 2, _anchorY + petH / 2)).WorkingArea;
            // The bubble sits above the pet unless that would clip it at the top
            // of the screen; then it hangs below with the tail pointing up.
            // Left/right overflow is allowed on purpose: the bubble must never
            // push the pet around when its text grows.
            bool flip = bubble != null
                && _anchorY - bubbleBlock - margin < work.Top
                && _anchorY + petH + bubbleBlock + margin <= work.Bottom;
            int petY = flip ? margin : winH - petH - margin;
            int bubbleY = flip ? margin + petH + gap : margin;

            int winX = _anchorX - (winW - petW) / 2;
            int winY = _anchorY - petY;

            // Do NOT assign Bounds here: moving the window first shows the old
            // bitmap at the new place for a frame or two (the "pet jumps to the
            // top-left" when a bubble appears). UpdateLayeredWindow below sets
            // position and size atomically with the new pixels.
            if (_surface == null) _surface = new LayeredSurface(winW, winH);
            else _surface.Resize(winW, winH);

            using (Graphics g = _surface.BeginDraw())
            {
                DrawPet(g, petX, petY, now, visual);
                if (bubble != null)
                    BubbleRenderer.Draw(g, bubble, bubbleX, bubbleY, visual.Speaking, now, visual.Muted, visual.Emotion, flip);
                DrawEmotionBadge(g, petX, petY, visual.Emotion);
                if (visual.Muted) DrawMuteBadge(g, petX, petY);
            }
            try
            {
                _surface.Present(Handle, winX, winY);
            }
            catch (Exception ex)
            {
                Log.Error("window", "present failed: " + ex.GetType().Name + " " + ex.Message);
            }

            _lastPetX = petX;
            _lastPetY = petY;
            _lastRenderMs = now;
            _frames += 1;
        }

        /// <summary>
        /// Log the measured animation rate every five seconds.
        ///
        /// The plan asks for 30 fps (V4-2) and the only honest way to claim it is
        /// to read it off a real window; a headless render says nothing about the
        /// timer, the gate and the layered-window present together.
        /// </summary>
        private void ReportAnimRate()
        {
            long now = Clock.UtcMs();
            if (!Visible)
            {
                _framesSince = now;
                _frames = 0;
                return;
            }
            if (_framesSince == 0)
            {
                _framesSince = now;
                _frames = 0;
                return;
            }
            long span = now - _framesSince;
            if (span < 5000) return;
            double fps = _frames * 1000.0 / span;
            Log.Info("anim", "fps=" + fps.ToString("0.0", CultureInfo.InvariantCulture) + " frames=" + _frames + " pack=" + (_pack != null ? "on" : "off"));
            _frames = 0;
            _framesSince = now;
        }

        private void DrawPet(Graphics g, int petX, int petY, long now, PetVisual visual)
        {
            int bob = (int)Math.Round(Math.Sin(now / 640.0) * 2.0 * _scale);
            if (visual.Speaking) bob += (int)Math.Round(Math.Sin(now / 120.0) * 1.4 * _scale);
            int drawY = petY + bob;

            int shadowW = (int)(_scaledWidth * 0.66);
            int shadowH = Math.Max(4, (int)(7 * _scale));
            using (SolidBrush shadow = new SolidBrush(Color.FromArgb(40, 0, 0, 0)))
            {
                g.FillEllipse(shadow, petX + (_scaledWidth - shadowW) / 2,
                    petY + _scaledHeight - shadowH / 2, shadowW, shadowH);
            }
            double squashX = 1.0, squashY = 1.0;
            if (_bounceStartMs > 0)
            {
                double progress = (now - _bounceStartMs) / 260.0;
                if (progress >= 1.0)
                {
                    _bounceStartMs = 0;
                }
                else
                {
                    // A quick squash then a slightly damped spring back.
                    double k = Math.Sin(Math.PI * progress) * Math.Exp(-2.2 * progress);
                    squashX = 1.0 + 0.16 * k;
                    squashY = 1.0 - 0.12 * k;
                }
            }
            int drawW = Math.Max(8, (int)Math.Round(_scaledWidth * squashX));
            int drawH = Math.Max(8, (int)Math.Round(_scaledHeight * squashY));
            int drawX = petX + (_scaledWidth - drawW) / 2;
            int drawBottom = drawY + _scaledHeight;
            int drawTop = drawBottom - drawH;
            if (_pack != null)
            {
                _pack.Compose(g, new Rectangle(drawX, drawTop, drawW, drawH), visual.Expression, visual.Speaking, now);
            }
            else
            {
                g.DrawImage(_scaledPet, new Rectangle(drawX, drawTop, drawW, drawH));
            }
            if (visual.Speaking)
            {
                DrawSoundWaves(g, petX + _scaledWidth - (int)(2 * _scale),
                    petY + (int)(_scaledHeight * 0.42), now);
            }
        }

        private void DrawSoundWaves(Graphics g, int baseX, int baseY, long now)
        {
            for (int i = 0; i < 2; i++)
            {
                double phase = (now / 260.0) + i * 1.1;
                int alpha = 80 + (int)(80 * ((Math.Sin(phase) + 1.0) / 2.0));
                int radius = (int)((14 + i * 10) * _scale);
                using (Pen pen = new Pen(Color.FromArgb(alpha, 244, 162, 65), Math.Max(1f, 1.6f * (float)_scale)))
                {
                    g.DrawArc(pen, baseX - radius / 2 + i * (int)(3 * _scale), baseY - radius / 2, radius, radius, -55, 110);
                }
            }
        }

        private void DrawEmotionBadge(Graphics g, int petX, int petY, string emotion)
        {
            if (string.IsNullOrEmpty(emotion) || string.Equals(emotion, "neutral", StringComparison.Ordinal)) return;
            string glyph;
            Color color;
            switch (emotion)
            {
                case "happy": glyph = "♥"; color = Color.FromArgb(240, 255, 107, 157); break;
                case "curious": glyph = "?"; color = Color.FromArgb(240, 79, 195, 247); break;
                case "surprised": glyph = "!"; color = Color.FromArgb(240, 255, 179, 0); break;
                case "sad": glyph = "…"; color = Color.FromArgb(240, 144, 164, 174); break;
                case "excited": glyph = "♪"; color = Color.FromArgb(240, 171, 71, 188); break;
                case "puzzled": glyph = "?"; color = Color.FromArgb(240, 255, 138, 101); break;
                case "calm": glyph = "~"; color = Color.FromArgb(240, 128, 203, 196); break;
                default: return;
            }
            int size = Math.Max(16, (int)Math.Round(24 * _scale));
            int x = petX + _scaledWidth - size + (int)Math.Round(2 * _scale);
            int y = petY - (int)Math.Round(8 * _scale);
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.FillEllipse(brush, x, y, size, size);
            }
            using (Pen pen = new Pen(Color.FromArgb(220, 255, 255, 255), Math.Max(1f, 1.4f * (float)_scale)))
            {
                g.DrawEllipse(pen, x + 1, y + 1, size - 2, size - 2);
            }
            Font font = GetBadgeFont((int)Math.Round(size * 0.62));
            using (StringFormat format = new StringFormat())
            {
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Center;
                g.DrawString(glyph, font, Brushes.White, new RectangleF(x, y - 1, size, size), format);
            }
        }

        private Font GetBadgeFont(int pixelSize)
        {
            if (pixelSize < 8) pixelSize = 8;
            if (_badgeFont != null && _badgeFontPx == pixelSize) return _badgeFont;
            if (_badgeFont != null)
            {
                _badgeFont.Dispose();
                _badgeFont = null;
            }
            try
            {
                _badgeFont = new Font("Segoe UI Symbol", pixelSize, GraphicsUnit.Pixel);
            }
            catch
            {
                _badgeFont = new Font("Segoe UI", pixelSize, GraphicsUnit.Pixel);
            }
            _badgeFontPx = pixelSize;
            return _badgeFont;
        }

        private void DrawMuteBadge(Graphics g, int petX, int petY)
        {
            int size = Math.Max(16, (int)Math.Round(22 * _scale));
            int x = petX - (int)Math.Round(3 * _scale);
            int y = petY - (int)Math.Round(3 * _scale);
            using (SolidBrush brush = new SolidBrush(Color.FromArgb(200, 58, 60, 68)))
            {
                g.FillEllipse(brush, x, y, size, size);
            }
            using (SolidBrush white = new SolidBrush(Color.FromArgb(240, 255, 255, 255)))
            {
                int bx = x + size / 2 - (int)Math.Round(4 * _scale);
                int by = y + size / 2 - (int)Math.Round(3 * _scale);
                g.FillRectangle(white, bx, by, Math.Max(2, (int)Math.Round(3 * _scale)), Math.Max(3, (int)Math.Round(6 * _scale)));
                Point[] triangle = new Point[]
                {
                    new Point(bx + (int)Math.Round(3 * _scale), by),
                    new Point(bx + (int)Math.Round(8 * _scale), by - (int)Math.Round(3 * _scale)),
                    new Point(bx + (int)Math.Round(8 * _scale), by + (int)Math.Round(9 * _scale)),
                    new Point(bx + (int)Math.Round(3 * _scale), by + (int)Math.Round(6 * _scale))
                };
                g.FillPolygon(white, triangle);
            }
            using (Pen pen = new Pen(Color.FromArgb(235, 255, 120, 110), Math.Max(1.2f, 1.8f * (float)_scale)))
            {
                g.DrawLine(pen, x + size * 0.22f, y + size * 0.78f, x + size * 0.78f, y + size * 0.22f);
            }
        }

        private static int ClampInt(int value, int min, int max)
        {
            if (value < min) return min;
            if (value > max) return max;
            return value;
        }
    }
}
