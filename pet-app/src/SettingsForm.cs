using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace DshPet
{
    /// <summary>Settings dialog. Applies nothing by itself: the host validates and
    /// applies the returned config so live state and persistence stay in one place.</summary>
    public sealed class SettingsForm : Form
    {
        private readonly AppConfig _config;
        private readonly AppPaths _paths;

        private TextBox _imageBox;
        private TextBox _packBox;
        private Label _packStatus;
        private NumericUpDown _petSizeBox;
        private NumericUpDown _bubbleWidthBox;
        private NumericUpDown _segmentCharsBox;
        private NumericUpDown _budgetBox;
        private CheckBox _clickThroughBox;
        private CheckBox _alwaysOnTopBox;
        private CheckBox _excludeCaptureBox;

        private ComboBox _engineBox;
        private ComboBox _voiceBox;
        private NumericUpDown _rateBox;
        private NumericUpDown _volumeBox;
        private ComboBox _cloudModeBox;
        private TextBox _endpointBox;
        private TextBox _keyBox;
        private TextBox _regionBox;
        private Label _localVoiceLabel, _rateLabel, _volumeLabel;
        private Label _previewHintLabel, _previewLabel;
        private Control _previewHintControl, _previewButton;
        private Label _cloudModeLabel, _endpointLabel, _keyLabel, _regionLabel, _cloudVoiceLabel, _cloudModelLabel, _timeoutLabel, _stubLabel, _fallbackLabel;
        private TextBox _cloudModelBox;
        private CheckBox _fallbackBox;
        private TextBox _testTextBox;
        private Label _speechTestStatus;

        public void ShowSpeechTestStatus(string text)
        {
            if (_speechTestStatus != null) _speechTestStatus.Text = text;
        }
        private TextBox _cloudVoiceBox;
        private NumericUpDown _cloudTimeoutBox;
        private NumericUpDown _cloudStubBox;
        private Label _cloudHintLabel;
        /// <summary>
        /// The dialog's working copy of every cloud mode's settings. Switching the
        /// mode combo commits the visible fields here and loads the target mode's
        /// block, so Qwen and Azure keep separate keys, voices and endpoints.
        /// </summary>
        private readonly Dictionary<string, CloudProfile> _profiles = new Dictionary<string, CloudProfile>(StringComparer.Ordinal);
        /// <summary>Which mode's profile the fields currently show; "" for stub.</summary>
        private string _showingMode = "";
        private bool _switchingMode;

        private NumericUpDown _portBox;
        private TextBox _tokenBox;

        public SettingsForm(AppConfig config, AppPaths paths)
        {
            _config = config;
            _paths = paths;
            Text = "设置 · 肥鱼桌宠 " + AppInfo.Version + " · " + (paths == null ? "" : paths.DataDir);
            BuildUi();
            LoadValues();
        }

        public AppConfig Result { get; private set; }

        

        /** Set by the host: speak a line now, using the values currently in the dialog. */

        public Func<SpeechConfig, string, bool> OnTestSpeech;
        public Func<AppConfig, string> PersistSettings;

        private void BuildUi()
        {
            // Keep the active profile path set by the constructor.
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.None;
            ClientSize = new Size(660, 588);
            Font = new Font("Microsoft YaHei UI", 9F);

            TabControl tabs = new TabControl();
            tabs.Dock = DockStyle.Fill;
            tabs.Padding = new Point(12, 6);
            tabs.TabPages.Add(BuildVisualTab());
            tabs.TabPages.Add(BuildSpeechTab());
            tabs.TabPages.Add(BuildConnectionTab());
            Controls.Add(tabs);

            Panel bottom = new Panel();
            bottom.Dock = DockStyle.Bottom;
            bottom.Height = 54;
            FlowLayoutPanel flow = new FlowLayoutPanel();
            flow.Dock = DockStyle.Fill;
            flow.FlowDirection = FlowDirection.RightToLeft;
            flow.Padding = new Padding(10, 10, 10, 10);
            Button save = new Button();
            save.Text = "保存";
            save.Width = 88;
            save.Click += OnSave;
            Button cancel = new Button();
            cancel.Text = "取消";
            cancel.Width = 88;
            cancel.DialogResult = DialogResult.Cancel;
            flow.Controls.Add(save);
            flow.Controls.Add(cancel);
            bottom.Controls.Add(flow);
            Controls.Add(bottom);
            CancelButton = cancel;
            ApplyDpiScale();
        }

        /// <summary>
        /// WinForms on .NET Framework does not scale a Per-Monitor-V2 dialog by
        /// itself, so the whole layout is scaled once with the monitor DPI.
        /// </summary>
        private void ApplyDpiScale()
        {
            double scale = 1.0;
            try
            {
                using (Graphics graphics = Graphics.FromHwnd(IntPtr.Zero))
                {
                    scale = graphics.DpiX / 96.0;
                }
            }
            catch
            {
                scale = 1.0;
            }
            if (scale < 1.01) return;
            if (scale > 3.0) scale = 3.0;
            float factor = (float)scale;
            SuspendLayout();
            Scale(new SizeF(factor, factor));
            ClientSize = new Size((int)Math.Round(660 * factor), (int)Math.Round(588 * factor));
            Font = new Font("Microsoft YaHei UI", 9F, GraphicsUnit.Point);
            ResumeLayout(true);
        }

        private TabPage BuildVisualTab()
        {
            TabPage page = new TabPage("形象与气泡");
            TableLayoutPanel panel = CreatePanel();

            FlowLayoutPanel imageRow = new FlowLayoutPanel();
            imageRow.AutoSize = true;
            imageRow.WrapContents = false;
            _imageBox = new TextBox();
            _imageBox.Width = 336;
            _imageBox.ReadOnly = true;
            Button browse = new Button();
            browse.Text = "浏览...";
            browse.Width = 72;
            browse.Click += OnBrowseImage;
            Button reset = new Button();
            reset.Text = "内置";
            reset.Width = 56;
            reset.Click += delegate { _imageBox.Text = ""; };
            imageRow.Controls.Add(_imageBox);
            imageRow.Controls.Add(browse);
            imageRow.Controls.Add(reset);
            AddRow(panel, "形象图片", imageRow);

        FlowLayoutPanel packRow = new FlowLayoutPanel();
        packRow.AutoSize = true;
        packRow.WrapContents = false;
        _packBox = new TextBox();
        _packBox.Width = 336;
        _packBox.ReadOnly = true;
        Button packBrowse = new Button();
        packBrowse.Text = "选择包...";
        packBrowse.Width = 88;
        packBrowse.Click += OnBrowsePack;
        Button packReset = new Button();
        packReset.Text = "内置";
        packReset.Width = 56;
        packReset.Click += delegate { _packBox.Text = ""; UpdatePackStatus(); };
        packRow.Controls.Add(_packBox);
        packRow.Controls.Add(packBrowse);
        packRow.Controls.Add(packReset);
        AddRow(panel, "素材包(V4)", packRow);

        _packStatus = new Label();
        _packStatus.AutoSize = true;
        _packStatus.ForeColor = System.Drawing.Color.DimGray;
        AddRow(panel, "素材来源", _packStatus);

            _petSizeBox = MakeNumeric(50, 200, 100);
            AddRow(panel, "大小比例(%)", _petSizeBox);

            _bubbleWidthBox = MakeNumeric(180, 800, 320);
            AddRow(panel, "气泡宽度(px)", _bubbleWidthBox);

            _segmentCharsBox = MakeNumeric(8, 120, 36);
            AddRow(panel, "每段字数", _segmentCharsBox);

            _budgetBox = MakeNumeric(20, 2000, 120);
            AddRow(panel, "总显示预算(字)", _budgetBox);

            _clickThroughBox = new CheckBox();
            _clickThroughBox.Text = "鼠标穿透（推荐）";
            _clickThroughBox.AutoSize = true;
            AddRow(panel, "鼠标", _clickThroughBox);

            _alwaysOnTopBox = new CheckBox();
            _alwaysOnTopBox.Text = "始终置顶";
            _alwaysOnTopBox.AutoSize = true;
            AddRow(panel, "层级", _alwaysOnTopBox);

            _excludeCaptureBox = new CheckBox();
            _excludeCaptureBox.Text = "从屏幕捕获中排除（Win10 2004+）";
            _excludeCaptureBox.AutoSize = true;
            AddRow(panel, "采集", _excludeCaptureBox);

            Label hint = new Label();
            hint.AutoSize = false;
            hint.Height = 46;
            hint.Width = 480;
            hint.Text = "图片使用透明 PNG/JPG，加载失败自动回落到内置形象。\r\n长文本按句子分段，超过总预算时截断并标注「节选」。";
            hint.ForeColor = Color.FromArgb(110, 110, 118);
            AddRow(panel, "说明", hint);

            page.Controls.Add(panel);
            return page;
        }

        private TabPage BuildSpeechTab()
        {
            TabPage page = new TabPage("语音");
            TableLayoutPanel panel = CreatePanel();

            _engineBox = new ComboBox();
            _engineBox.DropDownStyle = ComboBoxStyle.DropDownList;
            _engineBox.Items.Add(new EngineItem("本地离线（SAPI）", "sapi"));
            _engineBox.Items.Add(new EngineItem("仅文字（不朗读）", "silent"));
            _engineBox.Items.Add(new EngineItem("云 TTS（适配器）", "cloud"));
            AddRow(panel, "语音引擎", _engineBox);

            _voiceBox = new ComboBox();
            _voiceBox.DropDownStyle = ComboBoxStyle.DropDown;
            List<string> voices = SpeechCatalog.GetInstalledVoices();
            for (int i = 0; i < voices.Count; i++) _voiceBox.Items.Add(voices[i]);
            _localVoiceLabel = AddRow(panel, "音色", _voiceBox);

            _rateBox = MakeNumeric(-10, 10, 0);
            _rateLabel = AddRow(panel, "语速(-10..10)", _rateBox);

            _volumeBox = MakeNumeric(0, 100, 90);
            _volumeLabel = AddRow(panel, "音量(0..100)", _volumeBox);

            Label previewHint = new Label();
            previewHint.AutoSize = true;
            previewHint.Text = "默认使用系统离线中文音色（如 Microsoft Huihui Desktop）。";
            previewHint.ForeColor = Color.FromArgb(110, 110, 118);
            _previewHintControl = previewHint; _previewHintLabel = AddRow(panel, "提示", previewHint);

            Button preview = new Button();
            preview.Text = "试听当前音色";
            preview.Width = 120;
            preview.Click += OnPreview;
            _previewButton = preview; _previewLabel = AddRow(panel, "试听", preview);

            _cloudModeBox = new ComboBox();
            _cloudModeBox.DropDownStyle = ComboBoxStyle.DropDownList;
            _cloudModeBox.Items.Add(new EngineItem("自测桩（不联网）", "stub"));
            _cloudModeBox.Items.Add(new EngineItem("HTTP 适配器", "http"));
            _cloudModeBox.Items.Add(new EngineItem("Azure（SSML）", "azure"));
            _cloudModeBox.Items.Add(new EngineItem("Qwen（百炼）", "qwen"));
            _cloudModeLabel = AddRow(panel, "云模式", _cloudModeBox);

            _endpointBox = new TextBox();
            _endpointBox.Width = 380;
            _endpointLabel = AddRow(panel, "云 Endpoint", _endpointBox);

            _keyBox = new TextBox();
            _keyBox.Width = 380;
            _keyBox.UseSystemPasswordChar = true;
            _keyLabel = AddRow(panel, "云 API Key", _keyBox);

            _regionBox = new TextBox();
            _regionBox.Width = 220;
            _regionLabel = AddRow(panel, "Azure 区域", _regionBox);

            _cloudModelBox = new TextBox();
            _cloudModelBox.Width = 300;
            _cloudModelLabel = AddRow(panel, "Qwen 模型", _cloudModelBox);

            _cloudVoiceBox = new TextBox();
            _cloudVoiceBox.Width = 220;
            _cloudVoiceLabel = AddRow(panel, "云音色", _cloudVoiceBox);

            _cloudTimeoutBox = MakeNumeric(100, 15000, 1200);
            _timeoutLabel = AddRow(panel, "超时(ms)", _cloudTimeoutBox);

            _cloudStubBox = MakeNumeric(0, 30000, 2600);
            _stubLabel = AddRow(panel, "桩延迟(ms)", _cloudStubBox);
            _fallbackBox = new CheckBox();
            _fallbackBox.Text = "云失败时改用本地音色";
            _fallbackBox.AutoSize = true;
            _fallbackLabel = AddRow(panel, "兜底", _fallbackBox);
            _testTextBox = new TextBox();
            _testTextBox.Width = 380;
            _testTextBox.Text = "你好呀，我是这里的桌宠，语音测试成功。";
            AddRow(panel, "测试台词", _testTextBox);
            Button testSpeak = new Button();
            testSpeak.Text = "语音测试";
            testSpeak.Width = 120;
            testSpeak.Click += OnTestSpeechClick;
            AddRow(panel, "测试", testSpeak);
            _speechTestStatus = new Label();
            _speechTestStatus.AutoSize = true;
            _speechTestStatus.MaximumSize = new Size(400, 0);
            AddRow(panel, "测试结果", _speechTestStatus);
            _engineBox.SelectedIndexChanged += delegate { UpdateSpeechVisibility(); };
            _cloudModeBox.SelectedIndexChanged += delegate { OnCloudModeChanged(); };

            Label cloudHint = new Label();
            cloudHint.AutoSize = false;
            cloudHint.Width = 480;
            cloudHint.Height = 64;
            cloudHint.Text = CloudHintFor("stub");
            cloudHint.ForeColor = Color.FromArgb(110, 110, 118);
            _cloudHintLabel = cloudHint;
            AddRow(panel, "说明", cloudHint);

            page.Controls.Add(panel);
            return page;
        }

        private TabPage BuildConnectionTab()
        {
            TabPage page = new TabPage("连接");
            TableLayoutPanel panel = CreatePanel();

            _portBox = MakeNumeric(1024, 65535, 17890);
            AddRow(panel, "监听端口", _portBox);

            FlowLayoutPanel tokenRow = new FlowLayoutPanel();
            tokenRow.AutoSize = true;
            tokenRow.WrapContents = false;
            _tokenBox = new TextBox();
            _tokenBox.Width = 360;
            _tokenBox.ReadOnly = true;
            Button copy = new Button();
            copy.Text = "复制";
            copy.Width = 64;
            copy.Click += delegate
            {
                try
                {
                    Clipboard.SetText(_config.Token);
                }
                catch
                {
                }
            };
            tokenRow.Controls.Add(_tokenBox);
            tokenRow.Controls.Add(copy);
            AddRow(panel, "配对令牌", tokenRow);

            TextBox dataDir = new TextBox();
            dataDir.Width = 440;
            dataDir.ReadOnly = true;
            dataDir.Text = _paths.DataDir;
            AddRow(panel, "数据目录", dataDir);

            Label hint = new Label();
            hint.AutoSize = false;
            hint.Width = 500;
            hint.Height = 86;
            hint.Text = "服务只监听 127.0.0.1，其他来源连接会被拒绝。\r\n"
                + "修改端口会立即重启本机服务；若端口被占用会在托盘气泡中提示。\r\n"
                + "令牌保存在数据目录的 config.json，仅记录在日志中的长度与原因。";
            hint.ForeColor = Color.FromArgb(110, 110, 118);
            AddRow(panel, "说明", hint);

            page.Controls.Add(panel);
            return page;
        }

        private static TableLayoutPanel CreatePanel()
        {
            TableLayoutPanel panel = new TableLayoutPanel();
            panel.Dock = DockStyle.Top;
            panel.AutoSize = true;
            panel.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            panel.ColumnCount = 2;
            panel.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 118));
            panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            panel.Padding = new Padding(14, 12, 14, 12);
            return panel;
        }

        private static Label AddRow(TableLayoutPanel panel, string label, Control control)
        {
            int row = panel.RowCount;
            panel.RowCount = row + 1;
            panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Label text = new Label();
            text.Text = label;
            text.AutoSize = true;
            text.Anchor = AnchorStyles.Left;
            text.Margin = new Padding(3, 8, 6, 3);
            panel.Controls.Add(text, 0, row);
            control.Margin = new Padding(3, 5, 3, 5);
            control.Anchor = AnchorStyles.Left | AnchorStyles.Right;
            panel.Controls.Add(control, 1, row);
            return text;
        }

        private static NumericUpDown MakeNumeric(int min, int max, int value)
        {
            NumericUpDown box = new NumericUpDown();
            box.Minimum = min;
            box.Maximum = max;
            if (value < min) value = min;
            if (value > max) value = max;
            box.Value = value;
            box.Width = 110;
            return box;
        }

        private void LoadValues()
        {
            _imageBox.Text = _config.ImagePath == null ? "" : _config.ImagePath;
        _packBox.Text = _config.PetPackPath == null ? "" : _config.PetPackPath;
        UpdatePackStatus();
            _petSizeBox.Value = Clamp(_config.PetScalePercent, 50, 200);
            _bubbleWidthBox.Value = Clamp(_config.BubbleWidth, 180, 800);
            _segmentCharsBox.Value = Clamp(_config.SegmentChars, 8, 120);
            _budgetBox.Value = Clamp(_config.DisplayBudgetChars, 20, 2000);
            _clickThroughBox.Checked = _config.ClickThrough;
            _alwaysOnTopBox.Checked = _config.AlwaysOnTop;
            _excludeCaptureBox.Checked = _config.ExcludeFromCapture;

            SelectEngine(_config.Speech.Engine);
            if (_voiceBox.Items.Contains(_config.Speech.Voice)) _voiceBox.SelectedItem = _config.Speech.Voice;
            else _voiceBox.Text = _config.Speech.Voice;
            _rateBox.Value = Clamp(_config.Speech.Rate, -10, 10);
            _volumeBox.Value = Clamp(_config.Speech.Volume, 0, 100);
            SelectCloudMode(_config.Speech.CloudMode);
            // Each mode keeps its own block: seed the working copy from the saved
            // config, then load the selected mode into the fields.
            _profiles.Clear();
            _profiles["azure"] = _config.Speech.Azure.Clone();
            _profiles["qwen"] = _config.Speech.Qwen.Clone();
            _profiles["http"] = _config.Speech.Http.Clone();
            _showingMode = ProfileModeOf(_config.Speech.CloudMode);
            LoadProfileIntoFields(_showingMode);
            UpdateSpeechVisibility();
            _fallbackBox.Checked = _config.Speech.CloudFallbackLocal;
            _cloudStubBox.Value = Clamp(_config.Speech.CloudStubDelayMs, 0, 30000);

            _portBox.Value = Clamp(_config.Port, 1024, 65535);
            _tokenBox.Text = _config.Token;
        }

        /// <summary>The mode a combo value maps to; stub has no profile.</summary>
        private static string ProfileModeOf(string mode)
        {
            if (mode == "azure" || mode == "qwen" || mode == "http") return mode;
            return "";
        }

        /// <summary>
        /// Combo changed: store what the fields currently show under the old mode,
        /// then display the newly selected mode's own block. Without the commit a
        /// switch would silently discard an edit, which is the bug this fixes.
        /// </summary>
        private void OnCloudModeChanged()
        {
            if (_switchingMode) return;
            _switchingMode = true;
            try
            {
                EngineItem mode = _cloudModeBox.SelectedItem as EngineItem;
                string next = mode == null ? "" : ProfileModeOf(mode.Value);
                CommitFieldsToProfile(_showingMode);
                _showingMode = next;
                LoadProfileIntoFields(next);
            }
            finally
            {
                _switchingMode = false;
            }
            if (_cloudHintLabel != null)
            {
                EngineItem mode = _cloudModeBox.SelectedItem as EngineItem;
                _cloudHintLabel.Text = CloudHintFor(mode == null ? "stub" : mode.Value);
            }
            UpdateSpeechVisibility();
        }

        /// <summary>Copy the visible cloud fields into one mode's working block.</summary>
        private void CommitFieldsToProfile(string mode)
        {
            if (string.IsNullOrEmpty(mode)) return;
            CloudProfile p;
            if (!_profiles.TryGetValue(mode, out p) || p == null)
            {
                p = new CloudProfile();
                _profiles[mode] = p;
            }
            p.Endpoint = _endpointBox.Text == null ? "" : _endpointBox.Text.Trim();
            p.Key = _keyBox.Text == null ? "" : _keyBox.Text.Trim();
            p.Region = _regionBox.Text == null ? "" : _regionBox.Text.Trim();
            p.Model = _cloudModelBox.Text == null ? "" : _cloudModelBox.Text.Trim();
            p.Voice = _cloudVoiceBox.Text == null ? "" : _cloudVoiceBox.Text.Trim();
            p.TimeoutMs = (int)_cloudTimeoutBox.Value;
            p.FallbackLocal = _fallbackBox.Checked;
        }

        /// <summary>Show one mode's block, with that mode's own defaults when empty.</summary>
        private void LoadProfileIntoFields(string mode)
        {
            if (string.IsNullOrEmpty(mode))
            {
                _endpointBox.Text = "";
                _keyBox.Text = "";
                _regionBox.Text = "eastasia";
                _cloudModelBox.Text = "";
                _cloudVoiceBox.Text = "";
                _cloudTimeoutBox.Value = Clamp(3000, 100, 15000);
                return;
            }
            CloudProfile p;
            if (!_profiles.TryGetValue(mode, out p) || p == null)
            {
                p = mode == "qwen" ? CloudProfile.ForQwen() : mode == "azure" ? CloudProfile.ForAzure() : CloudProfile.ForHttp();
                _profiles[mode] = p;
            }
            _endpointBox.Text = p.Endpoint == null ? "" : p.Endpoint;
            _keyBox.Text = p.Key == null ? "" : p.Key;
            _regionBox.Text = string.IsNullOrEmpty(p.Region) ? "eastasia" : p.Region;
            // Qwen's model box shows its default instead of an empty box: the
            // field is only a override, and an empty box reads as "broken".
            _cloudModelBox.Text = mode == "qwen" && string.IsNullOrEmpty(p.Model) ? QwenTts.DefaultModel : (p.Model == null ? "" : p.Model);
            _cloudVoiceBox.Text = p.Voice == null ? "" : p.Voice;
            _cloudTimeoutBox.Value = Clamp(p.TimeoutMs, 100, 15000);
        }

        private static string CloudHintFor(string mode)
        {
            if (mode == "azure")
                return "Azure：这里的区域、订阅密钥、音色只属于 Azure，切回去不会动 Qwen 的配置。\r\n音色如 zh-CN-XiaoyiNeural、zh-CN-XiaoxiaoNeural；Endpoint 留空走区域默认地址。";
            if (mode == "qwen")
                return "Qwen（百炼）：这里的 API Key、模型、音色只属于 Qwen，切回去不会动 Azure 的配置。\r\n音色如 yezhiqing_v3.1（叶知晴）；Endpoint 留空用北京默认地址，超时最少 6 秒。";
            if (mode == "http")
                return "HTTP 适配器：Endpoint 必填，Key 可空（非空则作为 Bearer 发送）。\r\n这一份配置独立保存，不影响 Azure / Qwen。";
            return "自测桩不联网，只用于确认气泡与排队逻辑；切换到这个模式不会改动其它云模式的配置。";
        }
        /// <summary>
        /// Show only the rows the chosen engine actually uses: the SAPI voice and
        /// volume are meaningless in cloud mode, and the Azure key is noise in
        /// local mode. Rows are hidden together with their labels so the page
        /// collapses instead of leaving empty gaps.
        /// </summary>
        private void UpdateSpeechVisibility()
        {
            EngineItem engine = _engineBox.SelectedItem as EngineItem;
            bool cloud = engine != null && engine.Value == "cloud";
            EngineItem mode = _cloudModeBox.SelectedItem as EngineItem;
            bool http = cloud && mode != null && mode.Value == "http";
            bool stub = cloud && mode != null && mode.Value == "stub";
            bool azure = cloud && mode != null && mode.Value == "azure";
            bool qwen = cloud && mode != null && mode.Value == "qwen";

            SetRowVisible(cloud, _cloudModeLabel, _cloudModeBox);
            SetRowVisible(cloud, _cloudVoiceLabel, _cloudVoiceBox);
            SetRowVisible(azure, _regionLabel, _regionBox);
            SetRowVisible(qwen, _cloudModelLabel, _cloudModelBox);
            SetRowVisible(cloud, _keyLabel, _keyBox);
            SetRowVisible(cloud, _timeoutLabel, _cloudTimeoutBox);
            SetRowVisible(http || qwen, _endpointLabel, _endpointBox);
            SetRowVisible(stub, _stubLabel, _cloudStubBox);
            SetRowVisible(cloud, _fallbackLabel, _fallbackBox);

            SetRowVisible(!cloud, _localVoiceLabel, _voiceBox);
            SetRowVisible(!cloud, _rateLabel, _rateBox);
            SetRowVisible(!cloud, _volumeLabel, _volumeBox);
            SetRowVisible(!cloud, _previewHintLabel, _previewHintControl);
            SetRowVisible(!cloud, _previewLabel, _previewButton);
        }

        private static void SetRowVisible(bool visible, Label label, Control control)
        {
            if (label != null) label.Visible = visible;
            if (control != null) control.Visible = visible;
        }

        /// <summary>Speech settings as they stand in the dialog, without saving.</summary>
        private SpeechConfig BuildSpeechDraft()
        {
            SpeechConfig draft = _config.Speech.Clone();
            EngineItem engine = _engineBox.SelectedItem as EngineItem;
            if (engine != null) draft.Engine = engine.Value;
            draft.Voice = _voiceBox.Text == null ? "" : _voiceBox.Text.Trim();
            draft.Rate = (int)_rateBox.Value;
            draft.Volume = (int)_volumeBox.Value;
            EngineItem mode = _cloudModeBox.SelectedItem as EngineItem;
            if (mode != null) draft.CloudMode = mode.Value;
            // Take the blocks as the dialog has them, including the visible one
            // (which may not have been committed yet if the user never switched).
            CommitFieldsToProfile(_showingMode);
            ApplyProfiles(draft);
            draft.CloudStubDelayMs = (int)_cloudStubBox.Value;
            return draft;
        }

        /// <summary>Copy the dialog's per-mode blocks onto a config's speech block.</summary>
        private void ApplyProfiles(SpeechConfig target)
        {
            CommitFieldsToProfile(_showingMode);
            CloudProfile p;
            if (_profiles.TryGetValue("azure", out p) && p != null) target.Azure = p.Clone();
            if (_profiles.TryGetValue("qwen", out p) && p != null) target.Qwen = p.Clone();
            if (_profiles.TryGetValue("http", out p) && p != null) target.Http = p.Clone();
            target.CloudProfilesVersion = 2;
            // Mirror the selected mode into the legacy flat fields so the engines
            // and any older reader see the values the dialog just showed.
            target.SyncActiveToLegacy();
        }

        /// <summary>
        /// Speak the test line through the pet: the bubble shows and the engine
        /// currently selected in the dialog does the talking, without saving first.
        /// </summary>
        private void OnTestSpeechClick(object sender, EventArgs e)
        {
            string text = _testTextBox.Text == null ? "" : _testTextBox.Text.Trim();
            if (text == "")
            {
                MessageBox.Show(this, "先写一句测试台词。", "语音测试", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            Func<SpeechConfig, string, bool> handler = OnTestSpeech;
            if (handler == null)
            {
                MessageBox.Show(this, "当前没有可用的桌宠会话。", "语音测试", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            bool ok;
            try
            {
                ok = handler(BuildSpeechDraft(), text);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "语音测试失败：" + ex.GetType().Name, "语音测试", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            ShowSpeechTestStatus(ok ? "等待播放…" : "测试消息未进入队列");
            if (!ok)
            {
                MessageBox.Show(this, "这一句没有送出去，看看日志里的 speech: 行。", "语音测试", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void SelectEngine(string engine)
        {
            for (int i = 0; i < _engineBox.Items.Count; i++)
            {
                EngineItem item = _engineBox.Items[i] as EngineItem;
                if (item != null && item.Value == engine)
                {
                    _engineBox.SelectedIndex = i;
                    return;
                }
            }
            _engineBox.SelectedIndex = 0;
        }

        private void SelectCloudMode(string mode)
        {
            for (int i = 0; i < _cloudModeBox.Items.Count; i++)
            {
                EngineItem item = _cloudModeBox.Items[i] as EngineItem;
                if (item != null && item.Value == mode)
                {
                    _cloudModeBox.SelectedIndex = i;
                    return;
                }
            }
            _cloudModeBox.SelectedIndex = 0;
        }

        private void OnBrowseImage(object sender, EventArgs e)
        {
            using (OpenFileDialog dialog = new OpenFileDialog())
            {
                dialog.Title = "选择桌宠图片";
                dialog.Filter = "图片|*.png;*.jpg;*.jpeg;*.bmp;*.gif|所有文件|*.*";
                dialog.CheckFileExists = true;
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    _imageBox.Text = dialog.FileName;
                }
            }
        }

        private void OnPreview(object sender, EventArgs e)
        {
            string voice = _voiceBox.Text;
            int rate = (int)_rateBox.Value;
            int volume = (int)_volumeBox.Value;
            SpeechCatalog.Preview(voice, rate, volume, "你好，我是肥鱼，盯屏已经连接上了。");
        }

        /// <summary>Pick a pack directory (a folder, not a file).</summary>
        private void OnBrowsePack(object sender, EventArgs e)
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = "选择素材包目录（含 manifest.json）";
                if (_packBox.Text != null && _packBox.Text.Length > 0) dialog.SelectedPath = _packBox.Text;
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                _packBox.Text = dialog.SelectedPath;
                UpdatePackStatus();
            }
        }

        /// <summary>Show the pack name and licence, or the reason it is rejected.</summary>
        private void UpdatePackStatus()
        {
            if (_packStatus == null) return;
            string path = _packBox == null || _packBox.Text == null ? "" : _packBox.Text.Trim();
            if (path.Length == 0)
            {
                _packStatus.Text = "使用内置图";
                return;
            }
            PetPack pack = PetPack.Load(path);
            if (!pack.Ok)
            {
                _packStatus.Text = "不可用：" + pack.Error;
                return;
            }
            _packStatus.Text = pack.Name + " · " + (pack.License.Length == 0 ? "未标注许可" : pack.License) +
                               " · " + pack.Layers.Count + " 层";
        }

        private void OnSave(object sender, EventArgs e)
        {
            AppConfig updated = _config.Clone();
            updated.ImagePath = _imageBox.Text == null ? "" : _imageBox.Text.Trim();
        updated.PetPackPath = _packBox.Text == null ? "" : _packBox.Text.Trim();
        if (updated.PetPackPath.Length > 0)
        {
            // Refuse a pack that would only fall back at startup: the point of
            // the field is that the player knows what is being drawn.
            PetPack chosen = PetPack.Load(updated.PetPackPath);
            if (!chosen.Ok)
            {
                MessageBox.Show(this, "素材包不可用：" + chosen.Error, "无法保存", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
        }
            if (updated.ImagePath.Length > 0 && !File.Exists(updated.ImagePath))
            {
                MessageBox.Show(this, "形象图片不存在：" + updated.ImagePath, "无法保存",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            updated.PetScalePercent = (int)_petSizeBox.Value;
            updated.BubbleWidth = (int)_bubbleWidthBox.Value;
            updated.SegmentChars = (int)_segmentCharsBox.Value;
            updated.DisplayBudgetChars = (int)_budgetBox.Value;
            if (updated.DisplayBudgetChars < updated.SegmentChars)
                updated.DisplayBudgetChars = updated.SegmentChars;
            updated.ClickThrough = _clickThroughBox.Checked;
            updated.AlwaysOnTop = _alwaysOnTopBox.Checked;
            updated.ExcludeFromCapture = _excludeCaptureBox.Checked;

            EngineItem engine = _engineBox.SelectedItem as EngineItem;
            if (engine != null) updated.Speech.Engine = engine.Value;
            updated.Speech.Voice = _voiceBox.Text == null ? "" : _voiceBox.Text.Trim();
            updated.Speech.Rate = (int)_rateBox.Value;
            updated.Speech.Volume = (int)_volumeBox.Value;
            EngineItem cloudMode = _cloudModeBox.SelectedItem as EngineItem;
            if (cloudMode != null) updated.Speech.CloudMode = cloudMode.Value;
            // Every mode's block is written; the visible one is committed first.
            ApplyProfiles(updated.Speech);
            updated.Speech.CloudStubDelayMs = (int)_cloudStubBox.Value;

            updated.Port = (int)_portBox.Value;
            updated.Clamp();
            string error = PersistSettings == null ? null : PersistSettings(updated);
            if (error != null)
            {
                MessageBox.Show(this, error, "无法保存", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            Result = updated;
            DialogResult = DialogResult.OK;
            Close();
        }

        private static decimal Clamp(int value, int min, int max)
        {
            if (value < min) return min;
            if (value > max) return max;
            return value;
        }

        private sealed class EngineItem
        {
            public readonly string Value;
            private readonly string _text;

            public EngineItem(string text, string value)
            {
                _text = text;
                Value = value;
            }

            public override string ToString()
            {
                return _text;
            }
        }
    }
}
