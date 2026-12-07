using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace DshPet
{
    /// <summary>
    /// Small dependency-free JSON reader/writer. Values are represented as
    /// Dictionary&lt;string, object&gt;, List&lt;object&gt;, string, double, bool or null.
    /// The writer keeps non-ASCII characters intact because all on-wire and
    /// on-disk payloads are UTF-8.
    /// </summary>
    public static class Json
    {
        private const int MaxDepth = 24;

        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("json: null text");
            Parser p = new Parser(text);
            object value = p.ParseValue();
            p.SkipWhitespace();
            if (!p.AtEnd) throw new FormatException("json: trailing data at " + p.Position.ToString(CultureInfo.InvariantCulture));
            return value;
        }

        public static bool TryParse(string text, out object value, out string error)
        {
            value = null;
            error = null;
            try
            {
                value = Parse(text);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static string Serialize(object value)
        {
            return Serialize(value, false);
        }

        public static string Serialize(object value, bool pretty)
        {
            StringBuilder sb = new StringBuilder(1024);
            WriteValue(sb, value, pretty, 0);
            return sb.ToString();
        }

        public static IDictionary<string, object> AsObject(object value)
        {
            return value as IDictionary<string, object>;
        }

        public static List<object> AsArray(object value)
        {
            return value as List<object>;
        }

        public static bool TryGet(IDictionary<string, object> obj, string key, out object value)
        {
            value = null;
            if (obj == null || key == null) return false;
            return obj.TryGetValue(key, out value);
        }

        public static string GetString(IDictionary<string, object> obj, string key, string fallback)
        {
            object raw;
            if (!TryGet(obj, key, out raw)) return fallback;
            string s = raw as string;
            return s == null ? fallback : s;
        }

        public static bool GetBool(IDictionary<string, object> obj, string key, bool fallback)
        {
            object raw;
            if (!TryGet(obj, key, out raw)) return fallback;
            if (raw is bool) return (bool)raw;
            return fallback;
        }

        public static long GetLong(IDictionary<string, object> obj, string key, long fallback)
        {
            object raw;
            if (!TryGet(obj, key, out raw)) return fallback;
            long v;
            if (TryToLong(raw, out v)) return v;
            return fallback;
        }

        public static int GetInt(IDictionary<string, object> obj, string key, int fallback)
        {
            long v = GetLong(obj, key, fallback);
            if (v < int.MinValue) return int.MinValue;
            if (v > int.MaxValue) return int.MaxValue;
            return (int)v;
        }

        public static bool TryToLong(object raw, out long value)
        {
            value = 0;
            if (raw is double)
            {
                double d = (double)raw;
                if (double.IsNaN(d) || double.IsInfinity(d)) return false;
                if (d < -9007199254740992.0 || d > 9007199254740992.0) return false;
                if (Math.Floor(d) != d) return false;
                value = (long)d;
                return true;
            }
            if (raw is int) { value = (int)raw; return true; }
            if (raw is long) { value = (long)raw; return true; }
            return false;
        }

        private static void WriteValue(StringBuilder sb, object value, bool pretty, int indent)
        {
            if (value == null)
            {
                sb.Append("null");
                return;
            }
            string s = value as string;
            if (s != null)
            {
                WriteString(sb, s);
                return;
            }
            if (value is bool)
            {
                sb.Append(((bool)value) ? "true" : "false");
                return;
            }
            if (value is int || value is long || value is short || value is byte || value is sbyte ||
                value is uint || value is ulong || value is ushort)
            {
                sb.Append(Convert.ToInt64(value, CultureInfo.InvariantCulture).ToString(CultureInfo.InvariantCulture));
                return;
            }
            if (value is double)
            {
                WriteDouble(sb, (double)value);
                return;
            }
            if (value is float)
            {
                WriteDouble(sb, (float)value);
                return;
            }
            IDictionary<string, object> map = value as IDictionary<string, object>;
            if (map != null)
            {
                WriteObject(sb, map, pretty, indent);
                return;
            }
            IEnumerable seq = value as IEnumerable;
            if (seq != null)
            {
                WriteArray(sb, seq, pretty, indent);
                return;
            }
            WriteString(sb, value.ToString());
        }

        private static void WriteDouble(StringBuilder sb, double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d))
            {
                sb.Append("null");
                return;
            }
            if (Math.Floor(d) == d && Math.Abs(d) < 1e15)
            {
                sb.Append(((long)d).ToString(CultureInfo.InvariantCulture));
                return;
            }
            sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
        }

        private static void WriteObject(StringBuilder sb, IDictionary<string, object> map, bool pretty, int indent)
        {
            sb.Append('{');
            int i = 0;
            foreach (KeyValuePair<string, object> pair in map)
            {
                if (i > 0) sb.Append(',');
                if (pretty)
                {
                    sb.Append('\n');
                    Indent(sb, indent + 1);
                }
                WriteString(sb, pair.Key);
                sb.Append(':');
                if (pretty) sb.Append(' ');
                WriteValue(sb, pair.Value, pretty, indent + 1);
                i++;
            }
            if (i > 0 && pretty)
            {
                sb.Append('\n');
                Indent(sb, indent);
            }
            sb.Append('}');
        }

        private static void WriteArray(StringBuilder sb, IEnumerable seq, bool pretty, int indent)
        {
            sb.Append('[');
            int i = 0;
            foreach (object item in seq)
            {
                if (i > 0) sb.Append(',');
                if (pretty)
                {
                    sb.Append('\n');
                    Indent(sb, indent + 1);
                }
                WriteValue(sb, item, pretty, indent + 1);
                i++;
            }
            if (i > 0 && pretty)
            {
                sb.Append('\n');
                Indent(sb, indent);
            }
            sb.Append(']');
        }

        private static void Indent(StringBuilder sb, int indent)
        {
            for (int i = 0; i < indent; i++) sb.Append("  ");
        }

        private static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
        }

        private sealed class Parser
        {
            private readonly string _s;
            private int _i;
            private int _depth;

            public Parser(string s)
            {
                _s = s;
            }

            public bool AtEnd
            {
                get { return _i >= _s.Length; }
            }

            public int Position
            {
                get { return _i; }
            }

            public object ParseValue()
            {
                SkipWhitespace();
                if (AtEnd) throw Error("unexpected end");
                char c = _s[_i];
                switch (c)
                {
                    case '{': return ParseObject();
                    case '[': return ParseArray();
                    case '"': return ParseString();
                    case 't': Expect("true"); return true;
                    case 'f': Expect("false"); return false;
                    case 'n': Expect("null"); return null;
                    default:
                        if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber();
                        throw Error("unexpected character '" + c + "'");
                }
            }

            public void SkipWhitespace()
            {
                while (_i < _s.Length)
                {
                    char c = _s[_i];
                    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') _i++;
                    else break;
                }
            }

            private object ParseObject()
            {
                Enter();
                _i++; // {
                Dictionary<string, object> map = new Dictionary<string, object>(StringComparer.Ordinal);
                SkipWhitespace();
                if (!AtEnd && _s[_i] == '}')
                {
                    _i++;
                    Leave();
                    return map;
                }
                while (true)
                {
                    SkipWhitespace();
                    if (AtEnd || _s[_i] != '"') throw Error("expected object key");
                    string key = ParseString();
                    SkipWhitespace();
                    if (AtEnd || _s[_i] != ':') throw Error("expected ':'");
                    _i++;
                    object value = ParseValue();
                    map[key] = value;
                    SkipWhitespace();
                    if (AtEnd) throw Error("unterminated object");
                    char c = _s[_i];
                    if (c == ',') { _i++; continue; }
                    if (c == '}') { _i++; Leave(); return map; }
                    throw Error("expected ',' or '}'");
                }
            }

            private object ParseArray()
            {
                Enter();
                _i++; // [
                List<object> list = new List<object>();
                SkipWhitespace();
                if (!AtEnd && _s[_i] == ']')
                {
                    _i++;
                    Leave();
                    return list;
                }
                while (true)
                {
                    list.Add(ParseValue());
                    SkipWhitespace();
                    if (AtEnd) throw Error("unterminated array");
                    char c = _s[_i];
                    if (c == ',') { _i++; continue; }
                    if (c == ']') { _i++; Leave(); return list; }
                    throw Error("expected ',' or ']'");
                }
            }

            private string ParseString()
            {
                _i++; // opening quote
                StringBuilder sb = new StringBuilder(32);
                while (true)
                {
                    if (AtEnd) throw Error("unterminated string");
                    char c = _s[_i++];
                    if (c == '"') return sb.ToString();
                    if (c != '\\')
                    {
                        sb.Append(c);
                        continue;
                    }
                    if (AtEnd) throw Error("unterminated escape");
                    char e = _s[_i++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (_i + 4 > _s.Length) throw Error("bad unicode escape");
                            int code = 0;
                            for (int k = 0; k < 4; k++)
                            {
                                int d = HexDigit(_s[_i + k]);
                                if (d < 0) throw Error("bad unicode escape");
                                code = (code << 4) | d;
                            }
                            _i += 4;
                            sb.Append((char)code);
                            break;
                        default:
                            throw Error("unknown escape");
                    }
                }
            }

            private object ParseNumber()
            {
                int start = _i;
                if (!AtEnd && _s[_i] == '-') _i++;
                while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') _i++;
                if (!AtEnd && _s[_i] == '.')
                {
                    _i++;
                    while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') _i++;
                }
                if (!AtEnd && (_s[_i] == 'e' || _s[_i] == 'E'))
                {
                    _i++;
                    if (!AtEnd && (_s[_i] == '+' || _s[_i] == '-')) _i++;
                    while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') _i++;
                }
                string token = _s.Substring(start, _i - start);
                if (token.Length == 0 || token == "-") throw Error("bad number");
                double d;
                if (!double.TryParse(token, NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                    throw Error("bad number");
                return d;
            }

            private void Expect(string literal)
            {
                if (_i + literal.Length > _s.Length) throw Error("expected " + literal);
                if (string.CompareOrdinal(_s, _i, literal, 0, literal.Length) != 0) throw Error("expected " + literal);
                _i += literal.Length;
            }

            private static int HexDigit(char c)
            {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                if (c >= 'A' && c <= 'F') return c - 'A' + 10;
                return -1;
            }

            private void Enter()
            {
                _depth++;
                if (_depth > MaxDepth) throw Error("too deep");
            }

            private void Leave()
            {
                _depth--;
            }

            private Exception Error(string message)
            {
                return new FormatException("json: " + message + " at " + _i.ToString(CultureInfo.InvariantCulture));
            }
        }
    }
}
