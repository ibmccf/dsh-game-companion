using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

namespace DshPet
{
    public sealed class PetPackLayer
    {
        public string Id = "";
        public int Z;
        public double AnchorX = 0.5;
        public double AnchorY = 0.5;
        public Dictionary<string, string> Art = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>
    /// A V4 art pack: one directory with manifest.json and layered PNGs.
    /// Untrusted content: loading never throws and either every declared file
    /// resolves inside the pack with per-layer sizes agreeing, or Ok stays false
    /// and the caller keeps the built-in picture.
    /// </summary>
    public sealed class PetPack
    {
        public bool Ok;
        public string Error = "";
        public string Root = "";
        public string Name = "";
        public string Author = "";
        public string License = "";
        public int Width = 720;
        public int Height = 720;
        public int Fps = 12;
        public List<PetPackLayer> Layers = new List<PetPackLayer>();
        public string BlinkLayer = "";
        public int BlinkClosedMs = 90;
        public string SpeakLayer = "";
        public int SpeakFps = 8;
        public List<string> SpeakPattern = new List<string>();

        private const int MaxSide = 2048;

        public static PetPack Load(string directory)
        {
            PetPack pack = new PetPack();
            if (string.IsNullOrEmpty(directory) || !Directory.Exists(directory))
            {
                pack.Error = "pack directory not found";
                return pack;
            }
            pack.Root = Path.GetFullPath(directory);
            string manifestPath = Path.Combine(pack.Root, "manifest.json");
            if (!File.Exists(manifestPath))
            {
                pack.Error = "manifest.json missing";
                return pack;
            }
            object parsed;
            string parseError;
            if (!Json.TryParse(File.ReadAllText(manifestPath), out parsed, out parseError))
            {
                pack.Error = "manifest.json is not valid JSON: " + parseError;
                return pack;
            }
            IDictionary<string, object> root = parsed as IDictionary<string, object>;
            if (root == null)
            {
                pack.Error = "manifest.json must be an object";
                return pack;
            }
            pack.Name = Text(root, "name");
            pack.Author = Text(root, "author");
            pack.License = Text(root, "license");
            IDictionary<string, object> canvas = Obj(root, "canvas");
            if (canvas != null)
            {
                pack.Width = Int(canvas, "width", pack.Width);
                pack.Height = Int(canvas, "height", pack.Height);
            }
            pack.Fps = Math.Min(60, Math.Max(1, Int(root, "fps", pack.Fps)));
            object rawLayers;
            if (!Json.TryGet(root, "layers", out rawLayers) || !(rawLayers is IList<object>))
            {
                pack.Error = "layers must be an array";
                return pack;
            }
            HashSet<string> ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (object item in (IList<object>)rawLayers)
            {
                IDictionary<string, object> raw = item as IDictionary<string, object>;
                if (raw == null) { pack.Error = "a layer is not an object"; return pack; }
                PetPackLayer layer = new PetPackLayer();
                layer.Id = Text(raw, "id");
                layer.Z = Int(raw, "z", 0);
                if (layer.Id.Length == 0) { pack.Error = "a layer has no id"; return pack; }
                if (!ids.Add(layer.Id)) { pack.Error = "duplicate layer id: " + layer.Id; return pack; }
                // JSON arrays parse to IList<object>, not to a string-keyed map.
                object anchorRaw;
                if (Json.TryGet(raw, "anchor", out anchorRaw) && anchorRaw is IList<object>)
                {
                    IList<object> anchor = (IList<object>)anchorRaw;
                    if (anchor.Count > 0 && anchor[0] is double) layer.AnchorX = (double)anchor[0];
                    if (anchor.Count > 1 && anchor[1] is double) layer.AnchorY = (double)anchor[1];
                }
                IDictionary<string, object> art = Obj(raw, "art");
                if (art == null || art.Count == 0) { pack.Error = "layer " + layer.Id + " has no art"; return pack; }
                long firstPixels = -1;
                foreach (KeyValuePair<string, object> pair in art)
                {
                    string relative = pair.Value as string;
                    if (relative == null || relative.IndexOf("..", StringComparison.Ordinal) >= 0)
                    {
                        pack.Error = "layer " + layer.Id + " art " + pair.Key + " has an unsafe path";
                        return pack;
                    }
                    string full = Path.GetFullPath(Path.Combine(pack.Root, relative));
                    if (!full.StartsWith(pack.Root, StringComparison.OrdinalIgnoreCase))
                    {
                        pack.Error = "layer " + layer.Id + " art escapes the pack directory";
                        return pack;
                    }
                    if (!File.Exists(full))
                    {
                        pack.Error = "layer " + layer.Id + " art missing: " + relative;
                        return pack;
                    }
                    int width, height;
                    if (!TryReadPngSize(full, out width, out height))
                    {
                        pack.Error = "layer " + layer.Id + " art is not a readable PNG: " + relative;
                        return pack;
                    }
                    if (width > MaxSide || height > MaxSide)
                    {
                        pack.Error = "layer " + layer.Id + " art is larger than " + MaxSide + "px";
                        return pack;
                    }
                    long pixels = (long)width * height;
                    if (firstPixels >= 0 && firstPixels != pixels)
                    {
                        pack.Error = "layer " + layer.Id + " mixes image sizes";
                        return pack;
                    }
                    firstPixels = pixels;
                    if (!layer.Art.ContainsKey(pair.Key)) layer.Art[pair.Key] = full;
                }
                pack.Layers.Add(layer);
            }
            IDictionary<string, object> blink = Obj(root, "blink");
            if (blink != null)
            {
                pack.BlinkLayer = Text(blink, "layer");
                pack.BlinkClosedMs = Int(blink, "closedMs", pack.BlinkClosedMs);
            }
            IDictionary<string, object> speak = Obj(root, "speak");
            if (speak != null)
            {
                pack.SpeakLayer = Text(speak, "layer");
                pack.SpeakFps = Int(speak, "fps", pack.SpeakFps);
                object pattern;
                if (Json.TryGet(speak, "pattern", out pattern) && pattern is IList<object>)
                {
                    foreach (object state in (IList<object>)pattern)
                    {
                        string name = state as string;
                        if (name != null) pack.SpeakPattern.Add(name);
                    }
                }
            }
            PetPackLayer body = pack.FindLayer("body");
            if (body == null || ArtOf(body, "neutral") == null)
            {
                pack.Error = "the body layer has no neutral picture";
                return pack;
            }
            pack.Ok = true;
            return pack;
        }
        public PetPackLayer FindLayer(string id)
        {
            foreach (PetPackLayer layer in Layers)
            {
                if (string.Equals(layer.Id, id, StringComparison.OrdinalIgnoreCase)) return layer;
            }
            return null;
        }

        /// <summary>Path for a state, falling back to neutral, or null.</summary>
        public string ArtFor(string layerId, string state)
        {
            PetPackLayer layer = FindLayer(layerId);
            if (layer == null) return null;
            string wanted = ArtOf(layer, state);
            return wanted != null ? wanted : ArtOf(layer, "neutral");
        }

        /// <summary>What --validate-pack prints.</summary>
        public IDictionary<string, object> ToReport()
        {
            Dictionary<string, object> report = new Dictionary<string, object>();
            report["ok"] = Ok;
            report["error"] = Error;
            report["root"] = Root;
            report["name"] = Name;
            report["author"] = Author;
            report["license"] = License;
            report["canvas"] = Width + "x" + Height;
            report["fps"] = Fps;
            List<object> layers = new List<object>();
            foreach (PetPackLayer layer in Layers)
            {
                Dictionary<string, object> row = new Dictionary<string, object>();
                row["id"] = layer.Id;
                row["states"] = new List<object>(layer.Art.Keys);
                layers.Add(row);
            }
            report["layers"] = layers;
            report["blinkLayer"] = BlinkLayer;
            report["speakLayer"] = SpeakLayer;
            return report;
        }

        private static string ArtOf(PetPackLayer layer, string state)
        {
            if (state == null) return null;
            string found;
            return layer.Art.TryGetValue(state, out found) ? found : null;
        }

        private static string Text(IDictionary<string, object> source, string key)
        {
            object raw;
            if (!Json.TryGet(source, key, out raw) || !(raw is string)) return "";
            return (string)raw;
        }

        private static int Int(IDictionary<string, object> source, string key, int fallback)
        {
            object raw;
            long value;
            if (!Json.TryGet(source, key, out raw) || !Json.TryToLong(raw, out value)) return fallback;
            if (value < int.MinValue || value > int.MaxValue) return fallback;
            return (int)value;
        }

        private static double Number(IDictionary<string, object> source, string key, double fallback)
        {
            object raw;
            if (!Json.TryGet(source, key, out raw)) return fallback;
            if (raw is double) return (double)raw;
            if (raw is long) return (long)raw;
            string text = raw as string;
            double value;
            if (text != null && double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out value)) return value;
            return fallback;
        }

        private static IDictionary<string, object> Obj(IDictionary<string, object> source, string key)
        {
            object raw;
            if (!Json.TryGet(source, key, out raw)) return null;
            return raw as IDictionary<string, object>;
        }

        /// <summary>Width/height out of the PNG IHDR block (first chunk).</summary>
        private static bool TryReadPngSize(string path, out int width, out int height)
        {
            width = 0;
            height = 0;
            try
            {
                using (FileStream stream = File.OpenRead(path))
                {
                    byte[] header = new byte[24];
                    if (stream.Read(header, 0, 24) != 24) return false;
                    if (header[0] != 0x89 || header[1] != 0x50 || header[2] != 0x4E || header[3] != 0x47) return false;
                    width = (header[16] << 24) | (header[17] << 16) | (header[18] << 8) | header[19];
                    height = (header[20] << 24) | (header[21] << 16) | (header[22] << 8) | header[23];
                    return width > 0 && height > 0;
                }
            }
            catch
            {
                return false;
            }
        }
    }
}
