using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;

namespace DshPet
{
    public sealed class BubbleLayout
    {
        public int Width;
        public int Height;
        public int FontPx;
        public int Padding;
        public int LineHeight;
        public int TailHeight;
        public int Scale1000;
        public bool Truncated;
        public List<string> Lines = new List<string>();
    }

    /// <summary>
    /// Renders the speech bubble as plain text only. No HTML or markup is ever
    /// interpreted: every character is drawn literally after segmentation.
    /// </summary>
    public static class BubbleRenderer
    {
        public const string FontFamily = "Microsoft YaHei UI";
        private static readonly Dictionary<int, Font> Fonts = new Dictionary<int, Font>();
        private static readonly object FontGate = new object();
        private static readonly Color TextColor = Color.FromArgb(255, 38, 42, 52);
        private static readonly Color FillColor = Color.FromArgb(247, 255, 253, 248);
        private static readonly Color BorderColor = Color.FromArgb(235, 242, 158, 64);
        private static readonly Color AccentColor = Color.FromArgb(255, 240, 138, 36);

        public static Font GetFont(int pixelSize)
        {
            if (pixelSize < 8) pixelSize = 8;
            lock (FontGate)
            {
                Font font;
                if (Fonts.TryGetValue(pixelSize, out font)) return font;
                font = new Font(FontFamily, pixelSize, GraphicsUnit.Pixel);
                Fonts[pixelSize] = font;
                return font;
            }
        }

        public static BubbleLayout Layout(Graphics measure, string text, int maxWidthPx, double scale,
            int maxLines, int segmentIndex, int segmentCount, bool truncated)
        {
            BubbleLayout layout = new BubbleLayout();
            layout.Scale1000 = (int)Math.Round(scale * 1000.0);
            layout.FontPx = Math.Max(12, (int)Math.Round(19 * scale));
            layout.Padding = Math.Max(8, (int)Math.Round(14 * scale));
            layout.TailHeight = Math.Max(5, (int)Math.Round(10 * scale));
            layout.Truncated = truncated;
            Font font = GetFont(layout.FontPx);
            int textMaxWidth = Math.Max(40, maxWidthPx - layout.Padding * 2);
            layout.Lines = WrapLines(measure, text, font, textMaxWidth, maxLines);

            float lineHeight = font.GetHeight(measure);
            layout.LineHeight = (int)Math.Ceiling(lineHeight + 3.0 * scale);
            int maxLineWidth = 0;
            for (int i = 0; i < layout.Lines.Count; i++)
            {
                float width = Measure(measure, layout.Lines[i], font);
                int px = (int)Math.Ceiling(width);
                if (px > maxLineWidth) maxLineWidth = px;
            }
            layout.Width = Math.Min(maxWidthPx, maxLineWidth + layout.Padding * 2);
            if (layout.Width < (int)Math.Round(120 * scale)) layout.Width = (int)Math.Round(120 * scale);
            layout.Height = layout.Padding * 2 + layout.LineHeight * Math.Max(1, layout.Lines.Count);
            return layout;
        }

        public static void Draw(Graphics g, BubbleLayout layout, int x, int y, bool speaking, long nowMs,
            bool muted, string emotion)
        {
            Draw(g, layout, x, y, speaking, nowMs, muted, emotion, false);
        }

        /// <summary>
        /// Draw the bubble; `tailUp` puts the tail on top, for a bubble that sits
        /// below the pet because there was no room above.
        /// </summary>
        public static void Draw(Graphics g, BubbleLayout layout, int x, int y, bool speaking, long nowMs,
            bool muted, string emotion, bool tailUp)
        {
            float scale = layout.Scale1000 / 1000.0f;
            Rectangle bubbleRect = new Rectangle(x, y, layout.Width, layout.Height);
            int radius = Math.Max(6, (int)Math.Round(13 * scale));
            int tailHalf = Math.Max(6, (int)Math.Round(9 * scale));
            int centerX = x + layout.Width / 2;

            using (GraphicsPath shadow = RoundedRect(new RectangleF(bubbleRect.X + 1, bubbleRect.Y + 3, bubbleRect.Width, bubbleRect.Height), radius))
            using (SolidBrush shadowBrush = new SolidBrush(Color.FromArgb(36, 10, 12, 18)))
            {
                g.FillPath(shadowBrush, shadow);
            }

            int tailBaseY = tailUp ? bubbleRect.Top + 1 : bubbleRect.Bottom - 1;
            using (GraphicsPath tail = tailUp
                ? TailPathUp(centerX, tailBaseY, tailHalf, layout.TailHeight)
                : TailPath(centerX, tailBaseY, tailHalf, layout.TailHeight))
            using (SolidBrush tailBrush = new SolidBrush(FillColor))
            using (Pen tailPen = new Pen(BorderColor, Math.Max(1f, 1.7f * scale)))
            {
                g.FillPath(tailBrush, tail);
                g.DrawPath(tailPen, tail);
            }

            using (GraphicsPath body = RoundedRect(bubbleRect, radius))
            using (SolidBrush fill = new SolidBrush(FillColor))
            using (Pen border = new Pen(BorderColor, Math.Max(1f, 1.7f * scale)))
            {
                g.FillPath(fill, body);
                g.DrawPath(border, body);
            }

            Font font = GetFont(layout.FontPx);
            using (SolidBrush textBrush = new SolidBrush(TextColor))
            {
                int textX = bubbleRect.Left + layout.Padding;
                int textY = bubbleRect.Top + layout.Padding;
                for (int i = 0; i < layout.Lines.Count; i++)
                {
                    g.DrawString(layout.Lines[i], font, textBrush, textX, textY);
                    textY += layout.LineHeight;
                }
            }

            if (layout.Lines.Count > 1)
            {
                // no extra chrome: the text itself is the content
            }

            if (speaking)
            {
                DrawSpeakingDots(g, bubbleRect, scale, nowMs);
            }
            if (layout.Truncated)
            {
                DrawSmallTag(g, bubbleRect, scale, "节选");
            }
            if (muted)
            {
                DrawMutedMark(g, bubbleRect, scale);
            }
        }

        public static GraphicsPath RoundedRect(RectangleF rect, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float diameter = Math.Max(1f, radius * 2f);
            if (diameter > rect.Width) diameter = rect.Width;
            if (diameter > rect.Height) diameter = rect.Height;
            path.AddArc(rect.X, rect.Y, diameter, diameter, 180, 90);
            path.AddArc(rect.Right - diameter, rect.Y, diameter, diameter, 270, 90);
            path.AddArc(rect.Right - diameter, rect.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(rect.X, rect.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static GraphicsPath TailPath(int centerX, int bottom, int halfWidth, int height)
        {
            GraphicsPath path = new GraphicsPath();
            path.AddLine(centerX - halfWidth, bottom - 2, centerX + halfWidth, bottom - 2);
            path.AddLine(centerX + halfWidth, bottom - 2, centerX, bottom + height);
            path.AddLine(centerX, bottom + height, centerX - halfWidth, bottom - 2);
            path.CloseFigure();
            return path;
        }

        /// <summary>The tail when the bubble hangs below the pet.</summary>
        public static GraphicsPath TailPathUp(int centerX, int top, int halfWidth, int height)
        {
            GraphicsPath path = new GraphicsPath();
            path.AddLine(centerX - halfWidth, top + 2, centerX + halfWidth, top + 2);
            path.AddLine(centerX + halfWidth, top + 2, centerX, top - height);
            path.AddLine(centerX, top - height, centerX - halfWidth, top + 2);
            path.CloseFigure();
            return path;
        }

        private static void DrawSpeakingDots(Graphics g, Rectangle rect, float scale, long nowMs)
        {
            int radius = Math.Max(2, (int)Math.Round(2.4 * scale));
            int gap = radius * 3;
            int startX = rect.Right - radius * 2 - 3 * gap;
            int y = rect.Bottom - radius * 2 - 4;
            for (int i = 0; i < 3; i++)
            {
                double phase = (nowMs / 220.0) + i * 0.8;
                int alpha = 60 + (int)(140 * ((Math.Sin(phase) + 1.0) / 2.0));
                using (SolidBrush brush = new SolidBrush(Color.FromArgb(alpha, AccentColor)))
                {
                    g.FillEllipse(brush, startX + i * gap, y, radius * 2, radius * 2);
                }
            }
        }

        private static void DrawSmallTag(Graphics g, Rectangle rect, float scale, string text)
        {
            Font font = GetFont(Math.Max(10, (int)Math.Round(11 * scale)));
            SizeF size = g.MeasureString(text, font);
            int w = (int)Math.Ceiling(size.Width) + 8;
            int h = (int)Math.Ceiling(size.Height) + 2;
            Rectangle tag = new Rectangle(rect.Right - w - 6, rect.Bottom - h - 6, w, h);
            using (SolidBrush brush = new SolidBrush(Color.FromArgb(200, 245, 236, 220)))
            {
                g.FillRectangle(brush, tag);
            }
            using (SolidBrush textBrush = new SolidBrush(Color.FromArgb(230, 120, 96, 60)))
            {
                g.DrawString(text, font, textBrush, tag.Left + 4, tag.Top);
            }
        }

        private static void DrawMutedMark(Graphics g, Rectangle rect, float scale)
        {
            int size = Math.Max(12, (int)Math.Round(16 * scale));
            Rectangle box = new Rectangle(rect.Right - size - 8, rect.Top + 8, size, size);
            using (SolidBrush brush = new SolidBrush(Color.FromArgb(190, 110, 110, 118)))
            {
                g.FillEllipse(brush, box);
            }
            using (Pen pen = new Pen(Color.White, Math.Max(1.2f, 1.4f * scale)))
            {
                g.DrawLine(pen, box.Left + size * 0.28f, box.Top + size * 0.28f,
                    box.Right - size * 0.28f, box.Bottom - size * 0.28f);
            }
        }

        private static List<string> WrapLines(Graphics g, string text, Font font, int maxWidth, int maxLines)
        {
            List<string> lines = new List<string>();
            if (string.IsNullOrEmpty(text)) return lines;
            string[] paragraphs = text.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n');
            for (int p = 0; p < paragraphs.Length; p++)
            {
                string paragraph = paragraphs[p];
                if (paragraph.Length == 0)
                {
                    if (lines.Count > 0) lines.Add("");
                    continue;
                }
                string current = "";
                System.Globalization.TextElementEnumerator enumerator =
                    System.Globalization.StringInfo.GetTextElementEnumerator(paragraph);
                while (enumerator.MoveNext())
                {
                    string element = enumerator.GetTextElement();
                    string candidate = current + element;
                    if (current.Length > 0 && Measure(g, candidate, font) > maxWidth)
                    {
                        int lastSpace = current.LastIndexOf(' ');
                        if (lastSpace > 0)
                        {
                            string head = current.Substring(0, lastSpace);
                            string tail = current.Substring(lastSpace + 1);
                            if (tail.Length > 0) lines.Add(head);
                            else lines.Add(head);
                            current = tail + element;
                        }
                        else
                        {
                            lines.Add(current);
                            current = element;
                        }
                    }
                    else
                    {
                        current = candidate;
                    }
                }
                if (current.Length > 0) lines.Add(current);
            }

            if (lines.Count > maxLines && maxLines > 0)
            {
                lines = lines.GetRange(0, maxLines);
                lines[maxLines - 1] = lines[maxLines - 1] + "…";
            }
            return lines;
        }

        private static float Measure(Graphics g, string text, Font font)
        {
            if (string.IsNullOrEmpty(text)) return 0;
            StringFormat format = StringFormat.GenericTypographic;
            SizeF size = g.MeasureString(text, font, new PointF(0, 0), format);
            return size.Width;
        }
    }
}
