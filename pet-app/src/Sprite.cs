using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;

namespace DshPet
{
    public sealed class SpriteImage : IDisposable
    {
        public Bitmap Original;
        public string Source = "builtin";
        public string Error = "";
        public bool IsFallback;

        public int OriginalWidth
        {
            get { return Original == null ? 1 : Original.Width; }
        }

        public int OriginalHeight
        {
            get { return Original == null ? 1 : Original.Height; }
        }

        public void Dispose()
        {
            if (Original != null)
            {
                Original.Dispose();
                Original = null;
            }
        }
    }

    /// <summary>
    /// Loads the replaceable transparent PNG: the embedded placeholder first,
    /// then a user chosen file. Any failure falls back to the built-in image.
    /// </summary>
    public static class SpriteLoader
    {
        public const string BuiltinResourceName = "PetSprite.png";
        private const long MaxFileBytes = 20L * 1024L * 1024L;
        private const int MaxDimension = 2048;

        public static SpriteImage Load(string requestedPath, out string error)
        {
            error = null;
            if (!string.IsNullOrEmpty(requestedPath))
            {
                string fileError;
                Bitmap custom = TryLoadFile(requestedPath, out fileError);
                if (custom != null)
                {
                    SpriteImage image = new SpriteImage();
                    image.Original = custom;
                    image.Source = requestedPath;
                    Log.Info("sprite", "custom image loaded " + custom.Width + "x" + custom.Height);
                    return image;
                }
                error = fileError;
                Log.Warn("sprite", "custom image rejected: " + fileError);
            }

            string builtinError;
            Bitmap builtin = LoadBuiltin(out builtinError);
            if (builtin == null)
            {
                error = string.IsNullOrEmpty(error) ? builtinError : error + "; " + builtinError;
                throw new InvalidOperationException("built-in sprite is missing: " + builtinError);
            }
            SpriteImage fallback = new SpriteImage();
            fallback.Original = builtin;
            fallback.Source = "builtin";
            fallback.IsFallback = true;
            fallback.Error = error == null ? "" : error;
            return fallback;
        }

        private static Bitmap TryLoadFile(string path, out string error)
        {
            error = null;
            try
            {
                if (!File.Exists(path))
                {
                    error = "file-not-found";
                    return null;
                }
                FileInfo info = new FileInfo(path);
                if (info.Length <= 0 || info.Length > MaxFileBytes)
                {
                    error = "file-size";
                    return null;
                }
                using (FileStream stream = File.OpenRead(path))
                {
                    return Normalize(stream, out error);
                }
            }
            catch (Exception ex)
            {
                error = "load-" + ex.GetType().Name;
                return null;
            }
        }

        private static Bitmap LoadBuiltin(out string error)
        {
            error = null;
            try
            {
                Assembly assembly = Assembly.GetExecutingAssembly();
                using (Stream stream = assembly.GetManifestResourceStream(BuiltinResourceName))
                {
                    if (stream == null)
                    {
                        error = "resource-missing";
                        return null;
                    }
                    return Normalize(stream, out error);
                }
            }
            catch (Exception ex)
            {
                error = "builtin-" + ex.GetType().Name;
                return null;
            }
        }

        private static Bitmap Normalize(Stream stream, out string error)
        {
            error = null;
            try
            {
                using (Bitmap loaded = new Bitmap(stream))
                {
                    if (loaded.Width < 8 || loaded.Height < 8 || loaded.Width > 8192 || loaded.Height > 8192)
                    {
                        error = "invalid-dimensions";
                        return null;
                    }
                    int width = loaded.Width;
                    int height = loaded.Height;
                    if (width > MaxDimension || height > MaxDimension)
                    {
                        double factor = Math.Min((double)MaxDimension / width, (double)MaxDimension / height);
                        width = Math.Max(8, (int)Math.Round(width * factor));
                        height = Math.Max(8, (int)Math.Round(height * factor));
                    }
                    Bitmap normalized = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
                    using (Graphics g = Graphics.FromImage(normalized))
                    {
                        g.CompositingMode = CompositingMode.SourceOver;
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.Clear(Color.Transparent);
                        g.DrawImage(loaded, new Rectangle(0, 0, width, height));
                    }
                    return normalized;
                }
            }
            catch (Exception ex)
            {
                error = "decode-" + ex.GetType().Name;
                return null;
            }
        }
    }
}
