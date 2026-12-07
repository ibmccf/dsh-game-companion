using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace DshPet
{
    /// <summary>
    /// Draws a loaded V4 pack: body by expression, eyes by blink, mouth by speech.
    ///
    /// The layers are independent on purpose, so an expression change, a blink
    /// and a mouth frame can happen at the same time without new art. Frames are
    /// drawn straight into the layered surface (no intermediate full-size bitmap
    /// per frame), and each layer/state pair is scaled once per window size.
    /// Everything degrades: a missing state falls back to neutral, a missing
    /// layer is simply not drawn.
    /// </summary>
    public sealed class PetPackRuntime : IDisposable
    {
        private readonly PetPack _pack;
        private readonly Dictionary<string, Bitmap> _cache = new Dictionary<string, Bitmap>(StringComparer.OrdinalIgnoreCase);
        private readonly Random _random = new Random();
        private int _width = 0;
        private int _height = 0;
        private long _nextBlinkAtMs = 0;
        private long _blinkUntilMs = 0;

        public PetPackRuntime(PetPack pack)
        {
            _pack = pack;
        }

        public string Name { get { return _pack == null ? "" : _pack.Name; } }
        public string License { get { return _pack == null ? "" : _pack.License; } }

        public void SetSize(int width, int height)
        {
            if (width == _width && height == _height) return;
            _width = Math.Max(8, width);
            _height = Math.Max(8, height);
            DisposeCache();
        }

        private void DisposeCache()
        {
            foreach (Bitmap bitmap in _cache.Values) bitmap.Dispose();
            _cache.Clear();
        }

        public void Dispose()
        {
            DisposeCache();
        }

        private Bitmap LayerImage(string layerId, string state)
        {
            if (_pack == null || _height <= 0) return null;
            string path = _pack.ArtFor(layerId, state);
            if (path == null) return null;
            string key = layerId + "|" + path + "|" + _width + "x" + _height;
            Bitmap cached;
            if (_cache.TryGetValue(key, out cached)) return cached;
            try
            {
                using (Bitmap loaded = new Bitmap(path))
                {
                    // A layer keeps its own aspect: the body fills the canvas
                    // because its art is canvas-sized, while a 96x48 mouth stays
                    // a mouth. Scaling every layer to the full rect would paint
                    // the mouth over everything.
                    double factor = _pack.Height > 0 ? (double)_height / _pack.Height : 1.0;
                    int width = Math.Max(1, (int)Math.Round(loaded.Width * factor));
                    int height = Math.Max(1, (int)Math.Round(loaded.Height * factor));
                    Bitmap scaled = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
                    using (Graphics g = Graphics.FromImage(scaled))
                    {
                        g.CompositingMode = CompositingMode.SourceOver;
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.Clear(Color.Transparent);
                        g.DrawImage(loaded, new Rectangle(0, 0, width, height));
                    }
                    _cache[key] = scaled;
                    return scaled;
                }
            }
            catch (Exception ex)
            {
                Log.Warn("pack", "layer " + layerId + " failed: " + ex.GetType().Name);
                return null;
            }
        }

        /// <summary>Current mouth state from the speak pattern.</summary>
        private string MouthState(bool speaking, long nowMs)
        {
            if (!speaking) return "closed";
            List<string> pattern = _pack.SpeakPattern;
            if (pattern == null || pattern.Count == 0) return "open";
            int fps = Math.Min(30, Math.Max(1, _pack.SpeakFps));
            int step = (int)((nowMs / Math.Max(1, 1000 / fps)) % pattern.Count);
            return pattern[step];
        }

        private bool EyesClosed(long nowMs)
        {
            PetPackLayer eyes = _pack.FindLayer("eyes");
            if (eyes == null) return false;
            if (nowMs < _blinkUntilMs) return true;
            if (_nextBlinkAtMs == 0) _nextBlinkAtMs = nowMs + 2800;
            if (nowMs >= _nextBlinkAtMs)
            {
                _blinkUntilMs = nowMs + Math.Max(30, _pack.BlinkClosedMs);
                _nextBlinkAtMs = nowMs + 2800 + _random.Next(0, 3700);
                return true;
            }
            return false;
        }

        /// <summary>Draw one composed frame into <paramref name="target"/>.</summary>
        public void Compose(Graphics g, Rectangle target, string expression, bool speaking, long nowMs)
        {
            if (_pack == null || g == null) return;
            int width = Math.Max(8, target.Width);
            int height = Math.Max(8, target.Height);
            SetSize(width, height);

            string bodyState = string.IsNullOrEmpty(expression) ? "neutral" : expression;
            string mouthState = MouthState(speaking, nowMs);
            string eyesState = EyesClosed(nowMs) ? "closed" : "open";

            // A gentle breath: ±1% around the centre, so an idle pet is not a
            // still image. It is applied by offsetting the layer rectangles.
            double breath = 1.0 + 0.01 * Math.Sin(nowMs / 3200.0 * Math.PI * 2.0);
            int breathW = (int)Math.Round(width * breath);
            int breathH = (int)Math.Round(height * breath);
            int breathX = target.X + (width - breathW) / 2;
            int breathY = target.Y + (height - breathH) / 2;

            List<PetPackLayer> layers = new List<PetPackLayer>(_pack.Layers);
            layers.Sort(delegate(PetPackLayer a, PetPackLayer b) { return a.Z.CompareTo(b.Z); });
            foreach (PetPackLayer layer in layers)
            {
                string state;
                if (string.Equals(layer.Id, "body", StringComparison.OrdinalIgnoreCase)) state = bodyState;
                else if (string.Equals(layer.Id, "eyes", StringComparison.OrdinalIgnoreCase)) state = eyesState;
                else if (string.Equals(layer.Id, "mouth", StringComparison.OrdinalIgnoreCase)) state = mouthState;
                else
                {
                    // An extra layer follows the expression when it has that
                    // state; otherwise it stays neutral and is still drawn.
                    state = layer.Art.ContainsKey(bodyState) ? bodyState : "neutral";
                }
                Bitmap image = LayerImage(layer.Id, state);
                if (image == null) continue;
                int x = breathX + (int)Math.Round(breathW * layer.AnchorX) - image.Width / 2;
                int y = breathY + (int)Math.Round(breathH * layer.AnchorY) - image.Height / 2;
                g.DrawImage(image, new Rectangle(x, y, image.Width, image.Height));
            }
        }
    }
}
