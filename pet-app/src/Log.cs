using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace DshPet
{
    /// <summary>
    /// File logger. Hard rule: spoken or displayed text is never written to the
    /// log, only its length plus a reason code. Messages are single-line.
    /// </summary>
    public static class Log
    {
        private static readonly object Gate = new object();
        private static string _file;
        private static string _level = "info";
        private static long _writes;

        public static string FilePath
        {
            get { return _file; }
        }

        public static void Init(string logFile, string level)
        {
            lock (Gate)
            {
                _file = logFile;
                _level = Normalize(level);
                try
                {
                    string dir = Path.GetDirectoryName(_file);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                }
                catch
                {
                }
            }
            Info("log", "logger started level=" + _level);
        }

        public static void SetLevel(string level)
        {
            lock (Gate)
            {
                _level = Normalize(level);
            }
            Info("log", "level changed to " + _level);
        }

        public static void Info(string category, string message)
        {
            Write("INFO", category, message);
        }

        public static void Warn(string category, string message)
        {
            Write("WARN", category, message);
        }

        public static void Error(string category, string message)
        {
            Write("ERROR", category, message);
        }

        public static void Debug(string category, string message)
        {
            Write("DEBUG", category, message);
        }

        /// <summary>Logs that text was handled without storing its content.</summary>
        public static void Text(string category, string label, string text, string reason)
        {
            int len = text == null ? 0 : text.Length;
            string line = label + " len=" + len.ToString(CultureInfo.InvariantCulture);
            if (!string.IsNullOrEmpty(reason)) line += " reason=" + reason;
            Write("INFO", category, line);
        }

        public static void Write(string level, string category, string message)
        {
            if (string.IsNullOrEmpty(_file)) return;
            if (!Allowed(level)) return;
            string line = string.Format(CultureInfo.InvariantCulture, "{0} [{1}] {2}: {3}",
                Clock.Iso(Clock.UtcMs()), level, category, OneLine(message));
            lock (Gate)
            {
                try
                {
                    RollIfNeeded();
                    File.AppendAllText(_file, line + "\r\n", Encoding.UTF8);
                }
                catch
                {
                    // Logging must never take the app down.
                }
                _writes++;
            }
        }

        private static string OneLine(string message)
        {
            if (message == null) return "";
            return message.Replace("\r", " ").Replace("\n", " ");
        }

        private static bool Allowed(string level)
        {
            int rank = Rank(level);
            int min = Rank(_level);
            return rank >= min;
        }

        private static int Rank(string level)
        {
            switch (Normalize(level))
            {
                case "debug": return 10;
                case "info": return 20;
                case "warn": return 30;
                case "error": return 40;
                case "silent": return 100;
                default: return 20;
            }
        }

        private static string Normalize(string level)
        {
            if (string.IsNullOrEmpty(level)) return "info";
            return level.Trim().ToLowerInvariant();
        }

        private static void RollIfNeeded()
        {
            try
            {
                if (_writes % 250 != 0) return;
                FileInfo fi = new FileInfo(_file);
                if (!fi.Exists || fi.Length < 5L * 1024L * 1024L) return;
                string old = _file + ".1";
                if (File.Exists(old)) File.Delete(old);
                File.Move(_file, old);
            }
            catch
            {
            }
        }
    }
}
