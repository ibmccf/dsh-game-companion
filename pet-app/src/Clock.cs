using System;
using System.Diagnostics;
using System.Globalization;

namespace DshPet
{
    /// <summary>UTC wall clock in milliseconds since the Unix epoch, used for
    /// protocol timestamps and event ids. Durations are measured with the same
    /// clock because all components live in one process on one machine.</summary>
    public static class Clock
    {
        private static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        private static readonly Stopwatch Watch = Stopwatch.StartNew();

        public static long UtcMs()
        {
            return (long)(DateTime.UtcNow - Epoch).TotalMilliseconds;
        }

        public static long MonoMs()
        {
            return Watch.ElapsedMilliseconds;
        }

        public static string Iso(long utcMs)
        {
            return Epoch.AddMilliseconds(utcMs).ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        }
    }
}
