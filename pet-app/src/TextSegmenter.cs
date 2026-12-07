using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace DshPet
{
    /// <summary>
    /// Splits one authorised message into bubble-sized segments. Sentences are
    /// preferred, then clause punctuation, then grapheme boundaries. The total
    /// display budget is enforced with an explicit ellipsis and truncation flag.
    /// </summary>
    public static class TextSegmenter
    {
        private const string SentenceEnders = "。！？!?";
        private const string ClauseBreaks = "，,、；;：:";
        private const string Closers = "”’」』）)】》〉\"'";

        public static int CountChars(string text)
        {
            if (string.IsNullOrEmpty(text)) return 0;
            TextElementEnumerator e = StringInfo.GetTextElementEnumerator(text);
            int count = 0;
            while (e.MoveNext()) count++;
            return count;
        }

        public static List<string> Split(string text, int segmentChars, int budgetChars, out bool truncated, out int originalChars)
        {
            truncated = false;
            originalChars = 0;
            List<string> result = new List<string>();
            if (string.IsNullOrEmpty(text)) return result;

            string normalized = Normalize(text);
            List<string> elems = ToElements(normalized);
            originalChars = elems.Count;
            if (originalChars == 0) return result;

            if (segmentChars < 4) segmentChars = 4;
            if (budgetChars < segmentChars) budgetChars = segmentChars;

            List<string> raw = BuildChunks(elems, segmentChars);
            raw = MergeChunks(raw, segmentChars);

            int remaining = budgetChars;
            for (int i = 0; i < raw.Count; i++)
            {
                List<string> chunkElems = ToElements(raw[i]);
                int count = chunkElems.Count;
                if (count <= remaining)
                {
                    AddClean(result, raw[i]);
                    remaining -= count;
                    if (remaining <= 0)
                    {
                        if (i < raw.Count - 1) truncated = true;
                        break;
                    }
                }
                else
                {
                    int keep = remaining;
                    if (keep < 1) keep = 1;
                    StringBuilder sb = new StringBuilder();
                    for (int k = 0; k < keep - 1 && k < chunkElems.Count; k++) sb.Append(chunkElems[k]);
                    sb.Append("…");
                    AddClean(result, sb.ToString());
                    truncated = true;
                    remaining = 0;
                    break;
                }
            }

            if (result.Count == 0 && elems.Count > 0)
            {
                // Extremely defensive: never return zero segments for valid text.
                StringBuilder sb = new StringBuilder();
                int keep = Math.Min(budgetChars, elems.Count);
                for (int i = 0; i < keep; i++) sb.Append(elems[i]);
                result.Add(sb.ToString());
            }

            return result;
        }

        private static string Normalize(string text)
        {
            string s = text.Replace("\r\n", "\n").Replace("\r", "\n");
            StringBuilder sb = new StringBuilder(s.Length);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '\n' || c == '\t' || c >= 32) sb.Append(c);
            }
            return sb.ToString();
        }

        private static List<string> ToElements(string text)
        {
            List<string> list = new List<string>(text.Length);
            TextElementEnumerator e = StringInfo.GetTextElementEnumerator(text);
            while (e.MoveNext()) list.Add(e.GetTextElement());
            return list;
        }

        private static List<string> BuildChunks(List<string> elems, int segmentChars)
        {
            List<string> chunks = new List<string>();
            StringBuilder current = new StringBuilder();
            int currentChars = 0;

            for (int i = 0; i < elems.Count; i++)
            {
                string e = elems[i];
                current.Append(e);
                currentChars++;

                bool cut = false;
                if (e == "\n") cut = true;
                else if (IsSentenceEnd(e))
                {
                    int k = i + 1;
                    while (k < elems.Count && (IsCloser(elems[k]) || IsSentenceEnd(elems[k])))
                    {
                        current.Append(elems[k]);
                        currentChars++;
                        k++;
                    }
                    i = k - 1;
                    cut = true;
                }
                else if (currentChars >= segmentChars)
                {
                    if (IsClauseBreak(e) || currentChars >= segmentChars * 2 || i == elems.Count - 1) cut = true;
                }
                else if (i == elems.Count - 1)
                {
                    cut = true;
                }

                if (cut)
                {
                    if (current.Length > 0) chunks.Add(current.ToString());
                    current.Length = 0;
                    currentChars = 0;
                }
            }
            if (current.Length > 0) chunks.Add(current.ToString());
            return chunks;
        }

        private static List<string> MergeChunks(List<string> chunks, int segmentChars)
        {
            List<string> merged = new List<string>();
            for (int i = 0; i < chunks.Count; i++)
            {
                string chunk = chunks[i];
                if (merged.Count > 0 && chunk.Length > 0)
                {
                    string prev = merged[merged.Count - 1];
                    if (!prev.EndsWith("\n", StringComparison.Ordinal))
                    {
                        int prevCount = CountChars(prev);
                        int chunkCount = CountChars(chunk);
                        if (prevCount + chunkCount <= segmentChars)
                        {
                            merged[merged.Count - 1] = prev + chunk;
                            continue;
                        }
                    }
                }
                merged.Add(chunk);
            }
            return merged;
        }

        private static void AddClean(List<string> target, string raw)
        {
            string clean = raw.Trim();
            if (clean.Length > 0) target.Add(clean);
        }

        private static bool IsSentenceEnd(string e)
        {
            if (string.IsNullOrEmpty(e)) return false;
            if (e.Length == 1 && SentenceEnders.IndexOf(e[0]) >= 0) return true;
            if (e == "…" || e == "..." || e == "……") return true;
            return false;
        }

        private static bool IsClauseBreak(string e)
        {
            if (string.IsNullOrEmpty(e)) return false;
            char c = e[0];
            if (ClauseBreaks.IndexOf(c) >= 0) return true;
            return e == " " || e == "\t" || e == "\n" || e == "　";
        }

        private static bool IsCloser(string e)
        {
            if (string.IsNullOrEmpty(e)) return false;
            return Closers.IndexOf(e[0]) >= 0;
        }
    }
}
