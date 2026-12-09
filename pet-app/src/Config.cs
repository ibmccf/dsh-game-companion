using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace DshPet
{
    public sealed class AppPaths
    {
        public string Profile;
        public string DataDir;
        public string ConfigFile;
        public string LogDir;
        public string LogFile;
        private string _migrationSource;
        private string _previousConfig;

        public static AppPaths Create(string profile, string dataDirOverride)
        {
            if (string.IsNullOrEmpty(profile)) profile = "default";
            profile = SanitizeProfile(profile);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string root = Path.Combine(local, "dsh-standalone-pet");
            string dir;
            if (!string.IsNullOrEmpty(dataDirOverride))
            {
                dir = Path.GetFullPath(dataDirOverride);
            }
            else if (profile == "default")
            {
                dir = root;
            }
            else
            {
                dir = Path.Combine(root, "profiles", profile);
            }
            string originalDir = dir;
            string legacy = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dsh-pet-data", "config.json");
            bool automatic = string.IsNullOrEmpty(dataDirOverride);
            if (automatic && !Writable(dir))
            {
                // Some machines refuse writes outside the app's own folder (an
                // antivirus rule or a locked-down profile), so walk the candidates
                // in order: roaming profile, next to the exe, then temp.
                string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string[] candidates = new string[]
                {
                    string.IsNullOrEmpty(roaming) ? null : (profile == "default"
                        ? Path.Combine(roaming, "dsh-standalone-pet")
                        : Path.Combine(roaming, "dsh-standalone-pet", "profiles", profile)),
                    Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dsh-pet-data"),
                    Path.Combine(Path.GetTempPath(), "dsh-standalone-pet" + (profile == "default" ? "" : "-" + profile))
                };
                for (int c = 0; c < candidates.Length; c++)
                {
                    if (candidates[c] == null || candidates[c] == dir) continue;
                    if (!Writable(candidates[c])) continue;
                    dir = candidates[c];
                    break;
                }
            }
            AppPaths p = new AppPaths();
            p.Profile = profile;
            p.DataDir = dir;
            p.ConfigFile = Path.Combine(dir, "config.json");
            p.LogDir = Path.Combine(dir, "logs");
            p.LogFile = Path.Combine(p.LogDir, "pet.log");
            if (automatic)
            {
                p._migrationSource = profile == "default" ? legacy : null;
                if (!string.Equals(dir, originalDir, StringComparison.OrdinalIgnoreCase))
                    p._previousConfig = Path.Combine(originalDir, "config.json");
            }
            return p;
        }

        public static bool Writable(string dir)
        {
            try { VerifyWritable(dir); return true; }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        private static void VerifyWritable(string dir)
        {
            Directory.CreateDirectory(dir);
            string probe = Path.Combine(dir, ".write-probe-" + Guid.NewGuid().ToString("N"));
            File.WriteAllBytes(probe, new byte[] { 0 });
            File.Delete(probe);
        }

        public void Ensure()
        {
            VerifyWritable(DataDir);
            VerifyWritable(LogDir);
        }

        public void MigrateConfig()
        {
            if (File.Exists(ConfigFile)) return;
            string source = File.Exists(_migrationSource) ? _migrationSource : _previousConfig;
            if (!File.Exists(source)) return;
            string staging = Path.Combine(DataDir, ".config-migration-" + Guid.NewGuid().ToString("N"));
            try
            {
                File.Copy(source, staging, false);
                File.SetAttributes(staging, FileAttributes.Normal);
                try { File.Move(staging, ConfigFile); }
                catch (IOException) { if (!File.Exists(ConfigFile)) throw; }
            }
            finally { if (File.Exists(staging)) File.Delete(staging); }
        }

        public static string SanitizeProfile(string profile)
        {
            if (string.IsNullOrEmpty(profile)) return "default";
            StringBuilder sb = new StringBuilder(profile.Length);
            for (int i = 0; i < profile.Length && sb.Length < 32; i++)
            {
                char c = profile[i];
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_')
                    sb.Append(c);
            }
            string s = sb.ToString();
            return s.Length == 0 ? "default" : s;
        }
    }

    /// <summary>
    /// One cloud voice provider's credentials and defaults.
    ///
    /// Before this existed, every cloud mode shared a single set of
    /// endpoint/key/region/model/voice fields: configuring Qwen overwrote the
    /// Azure subscription key, and switching back meant typing it in again. Each
    /// mode now owns a profile, so switching modes is a view change, not a
    /// destructive edit.
    /// </summary>
    public sealed class CloudProfile
    {
        public string Endpoint = "";
        public string Key = "";
        public string Region = "eastasia";
        public string Model = "";
        public string Voice = "";
        public int TimeoutMs = 3000;
        public bool FallbackLocal = false;

        public CloudProfile Clone()
        {
            CloudProfile c = new CloudProfile();
            c.Endpoint = Endpoint;
            c.Key = Key;
            c.Region = Region;
            c.Model = Model;
            c.Voice = Voice;
            c.TimeoutMs = TimeoutMs;
            c.FallbackLocal = FallbackLocal;
            return c;
        }

        public static CloudProfile ForAzure()
        {
            CloudProfile c = new CloudProfile();
            c.Region = "eastasia";
            c.Voice = "zh-CN-XiaoxiaoNeural";
            c.TimeoutMs = 3000;
            return c;
        }

        public static CloudProfile ForQwen()
        {
            CloudProfile c = new CloudProfile();
            c.Model = QwenTts.DefaultModel;
            c.Voice = QwenTts.DefaultVoice;
            c.TimeoutMs = 6000;
            return c;
        }

        public static CloudProfile ForHttp()
        {
            CloudProfile c = new CloudProfile();
            c.TimeoutMs = 3000;
            return c;
        }
    }

    public sealed class SpeechConfig
    {
        /// <summary>sapi (offline System.Speech), silent (text only) or cloud (adapter).</summary>
        public string Engine = "sapi";
        public string Voice = "Microsoft Huihui Desktop";
        public int Rate = 0;
        public int Volume = 90;
        /// <summary>stub (no network, deterministic self-test transport) or http.</summary>
        public string CloudMode = "stub";
        /// <summary>
        /// Legacy flat cloud fields. Kept as the *active* profile's mirror so the
        /// audio engines and older config files keep working unchanged; the source
        /// of truth is the per-mode profile below. Written on every save.
        /// </summary>
        public string CloudEndpoint = "";
        public string CloudKey = "";
        /// <summary>Azure region, e.g. eastasia; only used when cloudMode=azure.</summary>
        public string CloudRegion = "eastasia";
        /// <summary>Qwen model id (百炼); only used when cloudMode=qwen.</summary>
        public string CloudModel = "";
        public string CloudVoice = "zh-CN-XiaoxiaoNeural";
        public int CloudTimeoutMs = 3000;
        public int CloudStubDelayMs = 2600;
        /// <summary>When the cloud voice fails, finish the line with the local SAPI voice.</summary>
        public bool CloudFallbackLocal = false;

        /// <summary>Per-mode credentials: one profile per cloud mode.</summary>
        public CloudProfile Azure = CloudProfile.ForAzure();
        public CloudProfile Qwen = CloudProfile.ForQwen();
        public CloudProfile Http = CloudProfile.ForHttp();
        /// <summary>2 once the per-mode profiles are in use; 1 is the flat legacy layout.</summary>
        public int CloudProfilesVersion = 2;

        /// <summary>The profile a mode owns, or null for stub (which has no settings).</summary>
        public CloudProfile ProfileFor(string mode)
        {
            if (mode == "azure") return Azure;
            if (mode == "qwen") return Qwen;
            if (mode == "http") return Http;
            return null;
        }

        public CloudProfile ActiveProfile()
        {
            return ProfileFor(CloudMode);
        }

        /// <summary>
        /// Copy the active profile into the legacy flat fields.
        ///
        /// The engines (Speech/AzureTts/QwenTts/HTTP) all read the flat fields, so
        /// this is what keeps one code path for "whichever mode is selected".
        /// </summary>
        public void SyncActiveToLegacy()
        {
            CloudProfile active = ActiveProfile();
            if (active == null) return;
            CloudEndpoint = active.Endpoint;
            CloudKey = active.Key;
            CloudRegion = active.Region;
            CloudModel = active.Model;
            CloudVoice = active.Voice;
            CloudTimeoutMs = active.TimeoutMs;
            CloudFallbackLocal = active.FallbackLocal;
        }

        /// <summary>
        /// One-time migration from the flat layout: the fields a user already filled
        /// belong to the mode that is currently selected, so they land there and the
        /// other modes keep their defaults.
        /// </summary>
        public void AdoptLegacyIntoProfiles()
        {
            if (CloudProfilesVersion >= 2) return;
            CloudProfile active = ActiveProfile();
            if (active != null)
            {
                active.Endpoint = CloudEndpoint;
                active.Key = CloudKey;
                active.Region = string.IsNullOrEmpty(CloudRegion) ? "eastasia" : CloudRegion;
                active.Model = CloudModel;
                active.Voice = CloudVoice;
                active.TimeoutMs = CloudTimeoutMs;
                active.FallbackLocal = CloudFallbackLocal;
            }
            CloudProfilesVersion = 2;
        }

        public void NormalizeCloudTimeout()
        {
            // Qwen needs two round trips (synthesize, then download the WAV), so a
            // 1.2 s budget would time out before the first byte arrives.
            int minimum = CloudMode == "qwen" ? 6000 : CloudMode == "azure" ? 3000 : 100;
            CloudTimeoutMs = Math.Max(minimum, Math.Min(15000, CloudTimeoutMs));
        }

        public SpeechConfig Clone()
        {
            SpeechConfig c = new SpeechConfig();
            c.Engine = Engine;
            c.Voice = Voice;
            c.Rate = Rate;
            c.Volume = Volume;
            c.CloudMode = CloudMode;
            c.CloudEndpoint = CloudEndpoint;
            c.CloudKey = CloudKey;
            c.CloudRegion = CloudRegion;
            c.CloudModel = CloudModel;
            c.CloudVoice = CloudVoice;
            c.CloudTimeoutMs = CloudTimeoutMs;
            c.CloudStubDelayMs = CloudStubDelayMs;
            c.CloudFallbackLocal = CloudFallbackLocal;
            c.Azure = Azure.Clone();
            c.Qwen = Qwen.Clone();
            c.Http = Http.Clone();
            c.CloudProfilesVersion = CloudProfilesVersion;
            return c;
        }
    }

    public sealed class AppConfig
    {
        public string Profile = "default";
        public string InstallId = "";
        public int Port = 17890;
        public string Token = "";
        public bool RequireToken = true;
        public bool ClickThrough = true;
        public bool AlwaysOnTop = true;
        public bool Muted = false;
        public bool Visible = true;
        public bool ExcludeFromCapture = false;
        public int PetSize = 190;
        /// <summary>Display size as a percentage of the base size (50-200).</summary>
        public int PetScalePercent = 100;
        public string ImagePath = "";
        /// <summary>V4 art pack directory; empty keeps the built-in picture.</summary>
        public string PetPackPath = "";
        /// <summary>Persistent move mode: the pet is draggable until the tray turns it off.</summary>
        public bool PetMoveMode = true;
        public int BubbleWidth = 320;
        public int SegmentChars = 36;
        public int DisplayBudgetChars = 120;
        public int MaxTextChars = 400;
        public int MinReadMs = 900;
        public int ReadMsPerChar = 60;
        public int MaxPendingMessages = 2;
        public int DefaultLeaseMs = 3000;
        public int MaxEventHistory = 1000;
        public bool IncludeEventText = true;
        public int PositionX = -1;
        public int PositionY = -1;
        public string LogLevel = "info";
        public SpeechConfig Speech = new SpeechConfig();

        public AppConfig Clone()
        {
            AppConfig c = new AppConfig();
            c.Profile = Profile;
            c.InstallId = InstallId;
            c.Port = Port;
            c.Token = Token;
            c.RequireToken = RequireToken;
            c.ClickThrough = ClickThrough;
            c.AlwaysOnTop = AlwaysOnTop;
            c.Muted = Muted;
            c.Visible = Visible;
            c.ExcludeFromCapture = ExcludeFromCapture;
            c.PetSize = PetSize;
            c.PetScalePercent = PetScalePercent;
            c.ImagePath = ImagePath;
        c.PetPackPath = PetPackPath;
            c.PetMoveMode = PetMoveMode;
            c.BubbleWidth = BubbleWidth;
            c.SegmentChars = SegmentChars;
            c.DisplayBudgetChars = DisplayBudgetChars;
            c.MaxTextChars = MaxTextChars;
            c.MinReadMs = MinReadMs;
            c.ReadMsPerChar = ReadMsPerChar;
            c.MaxPendingMessages = MaxPendingMessages;
            c.DefaultLeaseMs = DefaultLeaseMs;
            c.MaxEventHistory = MaxEventHistory;
            c.IncludeEventText = IncludeEventText;
            c.PositionX = PositionX;
            c.PositionY = PositionY;
            c.LogLevel = LogLevel;
            c.Speech = Speech.Clone();
            return c;
        }

        public static AppConfig Load(string path, string profile)
        {
            AppConfig cfg = new AppConfig();
            cfg.Profile = profile;
            if (File.Exists(path))
            {
                try
                {
                    string text = File.ReadAllText(path, Encoding.UTF8);
                    object raw = Json.Parse(text);
                    AppConfig parsed = FromJson(raw, cfg);
                    if (parsed != null) cfg = parsed;
                    cfg.Profile = profile;
                }
                catch (Exception ex)
                {
                    Log.Warn("config", "config parse failed: " + ex.GetType().Name);
                    try
                    {
                        string broken = path + ".broken-" + Clock.UtcMs().ToString(CultureInfo.InvariantCulture) + ".json";
                        File.Copy(path, broken, true);
                        Log.Warn("config", "broken config kept at " + Path.GetFileName(broken));
                    }
                    catch
                    {
                    }
                    cfg = new AppConfig();
                    cfg.Profile = profile;
                }
            }
            if (string.IsNullOrEmpty(cfg.Token)) cfg.Token = NewToken();
            if (string.IsNullOrEmpty(cfg.InstallId)) cfg.InstallId = NewId();
            cfg.Clamp();
            return cfg;
        }

        public void Save(string path)
        {
            string json = Json.Serialize(ToJson(), true);
            string temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            try
            {
                File.WriteAllText(temp, json + "\r\n", new UTF8Encoding(false));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        public IDictionary<string, object> ToJson()
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["profile"] = Profile;
            d["installId"] = InstallId;
            d["port"] = Port;
            d["token"] = Token;
            d["requireToken"] = RequireToken;
            d["clickThrough"] = ClickThrough;
            d["alwaysOnTop"] = AlwaysOnTop;
            d["muted"] = Muted;
            d["visible"] = Visible;
            d["excludeFromCapture"] = ExcludeFromCapture;
            d["petSize"] = PetSize;
            d["petScalePercent"] = PetScalePercent;
            d["imagePath"] = ImagePath;
        d["petPackPath"] = PetPackPath;
            d["petMoveMode"] = PetMoveMode;
            d["bubbleWidth"] = BubbleWidth;
            d["segmentChars"] = SegmentChars;
            d["displayBudgetChars"] = DisplayBudgetChars;
            d["maxTextChars"] = MaxTextChars;
            d["minReadMs"] = MinReadMs;
            d["readMsPerChar"] = ReadMsPerChar;
            d["maxPendingMessages"] = MaxPendingMessages;
            d["defaultLeaseMs"] = DefaultLeaseMs;
            d["maxEventHistory"] = MaxEventHistory;
            d["includeEventText"] = IncludeEventText;
            d["positionX"] = PositionX;
            d["positionY"] = PositionY;
            d["logLevel"] = LogLevel;
            d["speech"] = SpeechToJson(Speech);
            return d;
        }

        private static IDictionary<string, object> SpeechToJson(SpeechConfig s)
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["engine"] = s.Engine;
            d["voice"] = s.Voice;
            d["rate"] = s.Rate;
            d["volume"] = s.Volume;
            d["cloudMode"] = s.CloudMode;
            // Legacy flat fields: the active profile's mirror, so a reader that
            // predates per-mode profiles still finds sane values.
            d["cloudEndpoint"] = s.CloudEndpoint;
            d["cloudKey"] = s.CloudKey;
            d["cloudRegion"] = s.CloudRegion;
            d["cloudModel"] = s.CloudModel;
            d["cloudVoice"] = s.CloudVoice;
            d["cloudTimeoutMs"] = s.CloudTimeoutMs;
            d["cloudStubDelayMs"] = s.CloudStubDelayMs;
            d["cloudFallbackLocal"] = s.CloudFallbackLocal;
            // The source of truth: one block per mode.
            d["cloudProfilesVersion"] = s.CloudProfilesVersion;
            Dictionary<string, object> profiles = new Dictionary<string, object>(StringComparer.Ordinal);
            profiles["azure"] = ProfileToJson(s.Azure);
            profiles["qwen"] = ProfileToJson(s.Qwen);
            profiles["http"] = ProfileToJson(s.Http);
            d["cloudProfiles"] = profiles;
            return d;
        }

        private static IDictionary<string, object> ProfileToJson(CloudProfile p)
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["endpoint"] = p.Endpoint;
            d["key"] = p.Key;
            d["region"] = p.Region;
            d["model"] = p.Model;
            d["voice"] = p.Voice;
            d["timeoutMs"] = p.TimeoutMs;
            d["fallbackLocal"] = p.FallbackLocal;
            return d;
        }

        private static void ReadProfile(object raw, CloudProfile target)
        {
            IDictionary<string, object> d = Json.AsObject(raw);
            if (d == null) return;
            target.Endpoint = Json.GetString(d, "endpoint", target.Endpoint);
            target.Key = Json.GetString(d, "key", target.Key);
            target.Region = Json.GetString(d, "region", target.Region);
            target.Model = Json.GetString(d, "model", target.Model);
            target.Voice = Json.GetString(d, "voice", target.Voice);
            target.TimeoutMs = Json.GetInt(d, "timeoutMs", target.TimeoutMs);
            target.FallbackLocal = Json.GetBool(d, "fallbackLocal", target.FallbackLocal);
        }

        private static AppConfig FromJson(object raw, AppConfig fallback)
        {
            IDictionary<string, object> d = Json.AsObject(raw);
            if (d == null) return fallback;
            AppConfig c = new AppConfig();
            c.Profile = Json.GetString(d, "profile", "default");
            c.InstallId = Json.GetString(d, "installId", "");
            c.Port = Json.GetInt(d, "port", 17890);
            c.Token = Json.GetString(d, "token", "");
            c.RequireToken = Json.GetBool(d, "requireToken", true);
            c.ClickThrough = Json.GetBool(d, "clickThrough", true);
            c.AlwaysOnTop = Json.GetBool(d, "alwaysOnTop", true);
            c.Muted = Json.GetBool(d, "muted", false);
            c.Visible = Json.GetBool(d, "visible", true);
            c.ExcludeFromCapture = Json.GetBool(d, "excludeFromCapture", false);
            c.PetSize = Json.GetInt(d, "petSize", 190);
            c.PetScalePercent = Json.GetInt(d, "petScalePercent", 100);
            c.ImagePath = Json.GetString(d, "imagePath", "");
        c.PetPackPath = Json.GetString(d, "petPackPath", "");
            c.PetMoveMode = Json.GetBool(d, "petMoveMode", true);
            c.BubbleWidth = Json.GetInt(d, "bubbleWidth", 320);
            c.SegmentChars = Json.GetInt(d, "segmentChars", 36);
            c.DisplayBudgetChars = Json.GetInt(d, "displayBudgetChars", 120);
            c.MaxTextChars = Json.GetInt(d, "maxTextChars", 400);
            c.MinReadMs = Json.GetInt(d, "minReadMs", 900);
            c.ReadMsPerChar = Json.GetInt(d, "readMsPerChar", 60);
            c.MaxPendingMessages = Json.GetInt(d, "maxPendingMessages", 2);
            c.DefaultLeaseMs = Json.GetInt(d, "defaultLeaseMs", 3000);
            c.MaxEventHistory = Json.GetInt(d, "maxEventHistory", 1000);
            c.IncludeEventText = Json.GetBool(d, "includeEventText", true);
            c.PositionX = Json.GetInt(d, "positionX", -1);
            c.PositionY = Json.GetInt(d, "positionY", -1);
            c.LogLevel = Json.GetString(d, "logLevel", "info");
            object sraw;
            if (Json.TryGet(d, "speech", out sraw))
            {
                IDictionary<string, object> sd = Json.AsObject(sraw);
                if (sd != null)
                {
                    // Assume the legacy flat layout until a profiles block proves
                    // otherwise; AdoptLegacyIntoProfiles() then moves the values
                    // into the selected mode's profile.
                    c.Speech.CloudProfilesVersion = 1;
                    c.Speech.Engine = Json.GetString(sd, "engine", c.Speech.Engine);
                    c.Speech.Voice = Json.GetString(sd, "voice", c.Speech.Voice);
                    c.Speech.Rate = Json.GetInt(sd, "rate", c.Speech.Rate);
                    c.Speech.Volume = Json.GetInt(sd, "volume", c.Speech.Volume);
                    c.Speech.CloudMode = Json.GetString(sd, "cloudMode", c.Speech.CloudMode);
                    c.Speech.CloudEndpoint = Json.GetString(sd, "cloudEndpoint", c.Speech.CloudEndpoint);
                    c.Speech.CloudKey = Json.GetString(sd, "cloudKey", c.Speech.CloudKey);                    c.Speech.CloudRegion = Json.GetString(sd, "cloudRegion", c.Speech.CloudRegion);
                    c.Speech.CloudModel = Json.GetString(sd, "cloudModel", c.Speech.CloudModel);
                    c.Speech.CloudVoice = Json.GetString(sd, "cloudVoice", c.Speech.CloudVoice);
                    c.Speech.CloudTimeoutMs = Json.GetInt(sd, "cloudTimeoutMs", c.Speech.CloudTimeoutMs);
                    c.Speech.CloudStubDelayMs = Json.GetInt(sd, "cloudStubDelayMs", c.Speech.CloudStubDelayMs);
                    c.Speech.CloudFallbackLocal = Json.GetBool(sd, "cloudFallbackLocal", c.Speech.CloudFallbackLocal);
                    object profilesRaw;
                    if (Json.TryGet(sd, "cloudProfiles", out profilesRaw))
                    {
                        IDictionary<string, object> pd = Json.AsObject(profilesRaw);
                        if (pd != null)
                        {
                            object block;
                            if (Json.TryGet(pd, "azure", out block)) ReadProfile(block, c.Speech.Azure);
                            if (Json.TryGet(pd, "qwen", out block)) ReadProfile(block, c.Speech.Qwen);
                            if (Json.TryGet(pd, "http", out block)) ReadProfile(block, c.Speech.Http);
                            c.Speech.CloudProfilesVersion = Json.GetInt(sd, "cloudProfilesVersion", 2);
                        }
                    }
                }
            }
            return c;
        }

        public void Clamp()
        {
            Port = ClampInt(Port, 1024, 65535, 17890);
            PetSize = ClampInt(PetSize, 64, 512, 190);
            PetScalePercent = ClampInt(PetScalePercent, 50, 200, 100);
        if (PetPackPath == null) PetPackPath = "";
        if (PetPackPath.Length > 400) PetPackPath = PetPackPath.Substring(0, 400);
            BubbleWidth = ClampInt(BubbleWidth, 180, 800, 320);
            SegmentChars = ClampInt(SegmentChars, 8, 120, 36);
            DisplayBudgetChars = ClampInt(DisplayBudgetChars, 20, 2000, 120);
            if (DisplayBudgetChars < SegmentChars) DisplayBudgetChars = SegmentChars;
            MaxTextChars = ClampInt(MaxTextChars, 20, 4000, 400);
            MinReadMs = ClampInt(MinReadMs, 300, 10000, 900);
            ReadMsPerChar = ClampInt(ReadMsPerChar, 10, 300, 60);
            MaxPendingMessages = ClampInt(MaxPendingMessages, 0, 8, 2);
            DefaultLeaseMs = ClampInt(DefaultLeaseMs, 0, 60000, 3000);
            MaxEventHistory = ClampInt(MaxEventHistory, 100, 10000, 1000);
            Speech.Rate = ClampInt(Speech.Rate, -10, 10, 0);
            Speech.Volume = ClampInt(Speech.Volume, 0, 100, 90);
            // A config written before per-mode profiles carries the user's real
            // credentials in the flat fields; move them into the selected mode
            // before anything normalises or overwrites them.
            Speech.AdoptLegacyIntoProfiles();
            ClampCloudProfile(Speech.Azure, 3000, "eastasia", "zh-CN-XiaoxiaoNeural", "");
            ClampCloudProfile(Speech.Qwen, 6000, "eastasia", QwenTts.DefaultVoice, QwenTts.DefaultModel);
            ClampCloudProfile(Speech.Http, 3000, "eastasia", "", "");
            if (string.IsNullOrEmpty(Speech.CloudRegion)) Speech.CloudRegion = "eastasia";
            Speech.CloudStubDelayMs = ClampInt(Speech.CloudStubDelayMs, 0, 30000, 2600);
            if (Speech.Engine != "sapi" && Speech.Engine != "silent" && Speech.Engine != "cloud") Speech.Engine = "sapi";
            if (Speech.CloudMode != "stub" && Speech.CloudMode != "http" && Speech.CloudMode != "azure" && Speech.CloudMode != "qwen") Speech.CloudMode = "stub";
            if (string.IsNullOrEmpty(Speech.CloudModel)) Speech.CloudModel = "";
            if (Speech.CloudModel.Length > 64) Speech.CloudModel = Speech.CloudModel.Substring(0, 64);
            // The engines read the flat fields: hand them the selected mode's
            // profile. A Qwen voice id (yezhiqing_v3.1) and an Azure voice name
            // (zh-CN-XiaoyiNeural) are not interchangeable, and each profile keeps
            // its own, so this can no longer overwrite the other mode's choice.
            Speech.SyncActiveToLegacy();
            Speech.NormalizeCloudTimeout();
            if (LogLevel != "debug" && LogLevel != "info" && LogLevel != "warn" && LogLevel != "error" && LogLevel != "silent")
                LogLevel = "info";
        }

        private static int ClampInt(int value, int min, int max, int fallback)
        {
            if (value < min || value > max) return fallback;
            return value;
        }

        /// <summary>
        /// Keep one provider profile self-consistent: its own timeout floor (Qwen
        /// needs two round trips), a default voice, and a Qwen voice that can never
        /// be an Azure name left over from another mode.
        /// </summary>
        private static void ClampCloudProfile(CloudProfile p, int timeoutMin, string region, string voice, string model)
        {
            if (p == null) return;
            if (string.IsNullOrEmpty(p.Region)) p.Region = region;
            if (p.Region.Length > 40) p.Region = p.Region.Substring(0, 40);
            if (p.Voice == null) p.Voice = "";
            if (p.Voice.Length > 120) p.Voice = p.Voice.Substring(0, 120);
            if (p.Model == null) p.Model = "";
            if (p.Model.Length > 64) p.Model = p.Model.Substring(0, 64);
            if (p.Endpoint == null) p.Endpoint = "";
            if (p.Endpoint.Length > 400) p.Endpoint = p.Endpoint.Substring(0, 400);
            if (p.Key == null) p.Key = "";
            if (p.Key.Length > 400) p.Key = p.Key.Substring(0, 400);
            p.TimeoutMs = Math.Max(timeoutMin, Math.Min(15000, p.TimeoutMs));
            // A Qwen voice id and an Azure voice name are not interchangeable. The
            // old single-field layout repaired this destructively; now only the
            // profile that owns the mismatch is repaired.
            if (voice == QwenTts.DefaultVoice && (p.Voice.Length == 0 || p.Voice.StartsWith("zh-CN-", StringComparison.OrdinalIgnoreCase)))
                p.Voice = voice;
            if (p.Voice.Length == 0 && voice.Length > 0) p.Voice = voice;
            if (p.Model.Length == 0 && model.Length > 0) p.Model = model;
        }

        public static string NewToken()
        {
            return RandomHex(24);
        }

        public static string NewId()
        {
            return RandomHex(8);
        }

        private static string RandomHex(int bytes)
        {
            byte[] buffer = new byte[bytes];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buffer);
            }
            StringBuilder sb = new StringBuilder(bytes * 2);
            for (int i = 0; i < buffer.Length; i++) sb.Append(buffer[i].ToString("x2", CultureInfo.InvariantCulture));
            return sb.ToString();
        }

        public void CopyFrom(AppConfig other)
        {
            Profile = other.Profile;
            InstallId = other.InstallId;
            Port = other.Port;
            Token = other.Token;
            RequireToken = other.RequireToken;
            ClickThrough = other.ClickThrough;
            AlwaysOnTop = other.AlwaysOnTop;
            Muted = other.Muted;
            Visible = other.Visible;
            ExcludeFromCapture = other.ExcludeFromCapture;
            PetSize = other.PetSize;
            PetScalePercent = other.PetScalePercent;
            ImagePath = other.ImagePath;
        PetPackPath = other.PetPackPath;
            PetMoveMode = other.PetMoveMode;
            BubbleWidth = other.BubbleWidth;
            SegmentChars = other.SegmentChars;
            DisplayBudgetChars = other.DisplayBudgetChars;
            MaxTextChars = other.MaxTextChars;
            MinReadMs = other.MinReadMs;
            ReadMsPerChar = other.ReadMsPerChar;
            MaxPendingMessages = other.MaxPendingMessages;
            DefaultLeaseMs = other.DefaultLeaseMs;
            MaxEventHistory = other.MaxEventHistory;
            IncludeEventText = other.IncludeEventText;
            PositionX = other.PositionX;
            PositionY = other.PositionY;
            LogLevel = other.LogLevel;
            Speech = other.Speech.Clone();
        }
    }
}
