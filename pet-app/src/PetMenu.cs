using System;
using System.Windows.Forms;

namespace DshPet
{
    /// <summary>
    /// One menu definition for both entry points: the tray icon and a right-click
    /// on the pet. They used to be two hand-built lists, which is how a tray item
    /// and a window item drift apart.
    /// </summary>
    internal static class PetMenu
    {
        public static ContextMenuStrip Create(PetUiState ui, Action<string> send)
        {
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.ShowImageMargin = false;
            Action<string> raise = delegate (string command)
            {
                try { if (send != null) send(command); } catch { }
            };

            ToolStripMenuItem show = new ToolStripMenuItem(ui != null && ui.Visible ? "隐藏桌宠" : "显示桌宠");
            show.Click += delegate { raise("toggle-visible"); };
            menu.Items.Add(show);

            if (ui != null && ui.MoveMode)
            {
                ToolStripMenuItem move = new ToolStripMenuItem("移动模式（已开启）");
                move.Checked = true;
                move.Click += delegate { raise("move-mode"); };
                menu.Items.Add(move);
            }
            else
            {
                ToolStripMenuItem move = new ToolStripMenuItem("移动模式");
                move.Click += delegate { raise("move-mode"); };
                menu.Items.Add(move);
            }

            ToolStripMenuItem mute = new ToolStripMenuItem(ui != null && ui.Muted ? "取消静音" : "静音");
            mute.Click += delegate { raise("toggle-mute"); };
            menu.Items.Add(mute);

            ToolStripMenuItem skip = new ToolStripMenuItem("跳过当前播报");
            skip.Click += delegate { raise("skip"); };
            menu.Items.Add(skip);

            menu.Items.Add(new ToolStripSeparator());
            ToolStripMenuItem settings = new ToolStripMenuItem("设置...");
            settings.Click += delegate { raise("settings"); };
            menu.Items.Add(settings);
            ToolStripMenuItem logs = new ToolStripMenuItem("打开日志目录");
            logs.Click += delegate { raise("logs"); };
            menu.Items.Add(logs);
            ToolStripMenuItem token = new ToolStripMenuItem("复制配对令牌");
            token.Click += delegate { raise("copy-token"); };
            menu.Items.Add(token);
            menu.Items.Add(new ToolStripSeparator());
            ToolStripMenuItem quit = new ToolStripMenuItem("退出");
            quit.Click += delegate { raise("quit"); };
            menu.Items.Add(quit);
            return menu;
        }
    }
}
