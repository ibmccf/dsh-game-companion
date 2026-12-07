using System;
using System.Drawing;
using System.Windows.Forms;

namespace DshPet
{
    /// <summary>Tray icon and menu. The pet window is click-through, so the tray
    /// is the primary way for the user to reach every control.</summary>
    public sealed class TrayController : IDisposable
    {
        private readonly NotifyIcon _icon;
        private readonly ContextMenuStrip _menu;
        private readonly ToolStripMenuItem _showItem;
        private readonly ToolStripMenuItem _muteItem;
        private readonly ToolStripMenuItem _skipItem;
        private readonly ToolStripMenuItem _moveItem;
        private readonly Icon _iconImage;
        private bool _disposed;
        private string _lastText = "";

        public event Action<string> Command;

        public TrayController()
        {
            _menu = new ContextMenuStrip();
            _menu.ShowImageMargin = false;

            _showItem = new ToolStripMenuItem("显示桌宠");
            _showItem.Click += delegate { Raise("toggle-visible"); };
            _muteItem = new ToolStripMenuItem("静音");
            _muteItem.Click += delegate { Raise("toggle-mute"); };
            _skipItem = new ToolStripMenuItem("跳过当前播报");
            _skipItem.Click += delegate { Raise("skip"); };
            _moveItem = new ToolStripMenuItem("移动模式");
            _moveItem.Click += delegate { Raise("move-mode"); };

            ToolStripMenuItem settingsItem = new ToolStripMenuItem("设置...");
            settingsItem.Click += delegate { Raise("settings"); };
            ToolStripMenuItem logsItem = new ToolStripMenuItem("打开日志目录");
            logsItem.Click += delegate { Raise("logs"); };
            ToolStripMenuItem tokenItem = new ToolStripMenuItem("复制配对令牌");
            tokenItem.Click += delegate { Raise("copy-token"); };
            ToolStripMenuItem quitItem = new ToolStripMenuItem("退出");
            quitItem.Click += delegate { Raise("quit"); };

            _menu.Items.Add(_showItem);
            _menu.Items.Add(_muteItem);
            _menu.Items.Add(_skipItem);
            _menu.Items.Add(_moveItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(settingsItem);
            _menu.Items.Add(logsItem);
            _menu.Items.Add(tokenItem);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(quitItem);

            _iconImage = LoadAppIcon();
            _icon = new NotifyIcon();
            _icon.Icon = _iconImage;
            _icon.Text = "肥鱼桌宠";
            _icon.Visible = true;
            _icon.ContextMenuStrip = _menu;
            _icon.DoubleClick += delegate { Raise("toggle-visible"); };
        }

        public void Sync(PetUiState ui, bool serverRunning)
        {
            if (_disposed) return;
            _showItem.Checked = ui.Visible;
            _muteItem.Checked = ui.Muted;
            _moveItem.Checked = ui.MoveMode;
            _skipItem.Enabled = true;

            string text = "肥鱼桌宠 " + AppInfo.Version + " · " + (ui.Visible ? "显示" : "隐藏");
            if (ui.Muted) text += " · 静音";
            if (!serverRunning) text += " · 端口异常";
            if (text.Length > 63) text = text.Substring(0, 63);
            if (text != _lastText)
            {
                _icon.Text = text;
                _lastText = text;
            }
        }

        public void Balloon(string title, string text)
        {
            if (_disposed) return;
            try
            {
                _icon.BalloonTipTitle = title;
                _icon.BalloonTipText = text;
                _icon.ShowBalloonTip(4000);
            }
            catch
            {
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try
            {
                _icon.Visible = false;
                _icon.Dispose();
            }
            catch
            {
            }
            try
            {
                _menu.Dispose();
            }
            catch
            {
            }
            try
            {
                if (_iconImage != null) _iconImage.Dispose();
            }
            catch
            {
            }
        }

        private void Raise(string command)
        {
            if (Command != null)
            {
                try { Command(command); } catch { }
            }
        }

        private static Icon LoadAppIcon()
        {
            try
            {
                Icon extracted = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (extracted != null) return extracted;
            }
            catch
            {
            }
            return (Icon)SystemIcons.Application.Clone();
        }
    }
}
