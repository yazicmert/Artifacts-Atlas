// The summary beside the clock: the notification area icon and the panel it opens, the same as
// the Mac app's in the menu bar (Sources/ArtifactAtlasCore/Models/MenuSummaryView.swift).
//
// It reads the numbers the backend writes to menu-summary.json (src/graph/menu-summary.js), the
// icons it copied beside them and the logos that ship with the app, and nothing else. It deletes
// nothing; Refresh has the numbers looked at again (SummaryWork in Backend.cs), and whatever else
// is chosen is done in the app's window.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Web.Script.Serialization;

internal interface ITrayOwner
{
    void Start(ShellAction action);
    void Quit();
    bool CanRefresh { get; }
    bool IsRefreshing { get; }
    void RefreshNumbers();
}

internal sealed class Tray : IDisposable
{
    private readonly ITrayOwner owner;
    private readonly string dataDir;
    private readonly string logosDir;
    private readonly NotifyIcon icon = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly Icon picture;
    private readonly Icon markedPicture;
    private ShellState state = new ShellState();
    private string update;
    private SummaryPanel panel;
    private DateTime closedAt;

    internal Tray(ITrayOwner owner, string dataDir, string logosDir, Icon picture)
    {
        this.owner = owner;
        this.dataDir = dataDir;
        this.logosDir = logosDir;
        this.picture = picture;
        try
        {
            using (Bitmap own = picture.ToBitmap()) { markedPicture = UpdateMark.IconOf(UpdateMark.On(own)); }
        }
        catch (Exception) { markedPicture = picture; } // the panel still says it
        icon.Icon = picture;
        icon.Text = "Artifact Atlas";
        icon.ContextMenuStrip = menu;
        menu.Opening += delegate(object sender, System.ComponentModel.CancelEventArgs e)
        {
            Fill();
            e.Cancel = false; // Windows Forms cancels the first opening of a menu that was empty
        };
        icon.MouseClick += delegate(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) { Toggle(); }
        };
        icon.Visible = true;
    }

    internal void Show(ShellState next)
    {
        state = next;
        string newer = UpdateMark.Newer(next.Update, UpdateMark.Running());
        if (newer == update) { return; }
        update = newer;
        icon.Icon = update == null ? picture : markedPicture;
        icon.Text = update == null ? "Artifact Atlas" : UpdateMark.Label;
    }

    private void Fill()
    {
        menu.Items.Clear();
        Add("Open Artifact Atlas", null).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add(new ToolStripSeparator());
        // As in the Mac's Dock menu: one scan at a time, and nothing it would interrupt
        bool idle = state.Scanning == null;
        if (idle)
        {
            foreach (string name in state.Recent) { Add("Scan " + name + " again", new ShellAction("scan-app", name)); }
            Add("Scan an app\u2026", new ShellAction("scan", null));
        }
        else { Add("Scanning " + state.Scanning + "\u2026", null).Enabled = false; }
        menu.Items.Add(new ToolStripSeparator());
        Add("Wrapped", new ShellAction("wrapped", null)).Enabled = idle;
        MenuSummary summary = MenuSummary.Load(dataDir);
        string held = summary != null && summary.HeldBytes > 0 ? " (" + SummaryText.Size(summary.HeldBytes) + ")" : "";
        Add("Quarantine" + held, new ShellAction("quarantine", null)).Enabled = idle;
        menu.Items.Add(new ToolStripSeparator());
        Add(update == null ? "Check for updates" : "Update to " + update + "\u2026", new ShellAction("update", null));
        Add("Settings\u2026", new ShellAction("settings", null));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit", null, delegate { owner.Quit(); });
    }

    private ToolStripItem Add(string text, ShellAction action)
    {
        // An app's name may hold an ampersand, which a menu would take as a shortcut's mark
        return menu.Items.Add(text.Replace("&", "&&"), null, delegate { owner.Start(action); });
    }

    private void Toggle()
    {
        // The click that closed the panel by taking the focus away does not open it again
        if ((DateTime.UtcNow - closedAt).TotalMilliseconds < 300) { return; }
        panel = new SummaryPanel(MenuSummary.Load(dataDir), dataDir, logosDir, DateTime.UtcNow, SummaryColors.ForSystem(), update);
        panel.Opened += delegate(ShellAction action) { panel.Close(); owner.Start(action); };
        panel.QuitAsked += delegate { panel.Close(); owner.Quit(); };
        panel.RefreshAsked += delegate { owner.RefreshNumbers(); ShowRefresh(); };
        ShowRefresh();
        panel.FormClosed += delegate { closedAt = DateTime.UtcNow; };
        panel.PlaceNear(Cursor.Position);
        panel.Show();
        panel.Activate();
    }

    private void ShowRefresh()
    {
        panel.ShowRefresh(owner.CanRefresh, owner.IsRefreshing);
    }

    /// <summary>The check is done: a panel that is open shows what it found.</summary>
    internal void NumbersChanged()
    {
        if (panel == null || panel.IsDisposed) { return; }
        panel.Reload(MenuSummary.Load(dataDir));
        ShowRefresh();
    }

    public void Dispose()
    {
        icon.Visible = false; // else Windows shows it until the pointer passes over it
        icon.Dispose();
        menu.Dispose();
        if (markedPicture != picture) { UpdateMark.Free(markedPicture); }
        if (panel != null && !panel.IsDisposed) { panel.Close(); }
    }
}

/// <summary>
/// The mark for a newer version of the app, on the icon beside the clock and on the taskbar button.
/// The backend finds the version (src/platform/update-check.js); nothing here asks the network.
/// </summary>
internal static class UpdateMark
{
    internal const string Label = "Artifact Atlas, update available";

    /// <summary>The found version when it is newer than the running one, else null; null too when either is not a version.</summary>
    internal static string Newer(string found, string running)
    {
        Version there = VersionOf(found), here = VersionOf(running);
        return there != null && here != null && there > here ? there.ToString(3) : null;
    }

    /// <summary>This program's own version, as the build wrote it into the file.</summary>
    internal static string Running()
    {
        object[] all = typeof(UpdateMark).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false);
        return all.Length == 0 ? null : ((System.Reflection.AssemblyInformationalVersionAttribute)all[0]).InformationalVersion;
    }

    private static Version VersionOf(string text)
    {
        Version version;
        return text != null && Regex.IsMatch(text, "^[0-9]+\\.[0-9]+\\.[0-9]+\\z") && Version.TryParse(text, out version) ? version : null;
    }

    /// <summary>The app's icon with a dot in its corner.</summary>
    internal static Bitmap On(Image picture)
    {
        Bitmap bitmap = new Bitmap(picture.Width, picture.Height, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bitmap))
        {
            g.DrawImage(picture, 0, 0, bitmap.Width, bitmap.Height);
            float size = (float)Math.Round(bitmap.Width * 0.38f);
            Dot(g, bitmap.Width - size, 0, size);
        }
        return bitmap;
    }

    /// <summary>The dot alone, which the taskbar lays over the corner of the button's icon.</summary>
    internal static Bitmap Alone(int side)
    {
        Bitmap bitmap = new Bitmap(side, side, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bitmap)) { Dot(g, side * 0.15f, side * 0.15f, side * 0.7f); }
        return bitmap;
    }

    internal static Icon IconOf(Bitmap bitmap)
    {
        using (bitmap) { return Icon.FromHandle(bitmap.GetHicon()); }
    }

    /// <summary>Light with a dark edge, so it can be seen on a light and on a dark taskbar.</summary>
    private static void Dot(Graphics g, float x, float y, float size)
    {
        SummaryColors light = SummaryColors.Of(false);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        float edge = size * 0.18f;
        using (Brush brush = new SolidBrush(light.Ink)) { g.FillEllipse(brush, x, y, size, size); }
        using (Brush brush = new SolidBrush(light.Surface)) { g.FillEllipse(brush, x + edge, y + edge, size - 2 * edge, size - 2 * edge); }
    }

    /// <summary>An icon made from a bitmap here is not freed by Dispose.</summary>
    internal static void Free(Icon icon)
    {
        IntPtr handle = icon.Handle;
        icon.Dispose();
        DestroyIcon(handle);
    }

    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);
}

/// <summary>What one app is doing now, for its row.</summary>
internal sealed class LiveApp
{
    internal string Name;
    internal long Twin;
    internal DateTime? RecordAt;
    internal long Sessions;
    internal long Files;
    internal long NewFiles;
    internal bool AtLeast;
    internal DateTime? Since;

    /// <summary>
    /// Which app is at work now, as the backend writes it while the user has it on
    /// (src/monitoring/live-activity.js). A file that is not renewed any more says nothing.
    /// </summary>
    internal static void Put(MenuSummary summary, string dataDir, DateTime now)
    {
        string text = null;
        try { if (summary.Live) { text = File.ReadAllText(Path.Combine(dataDir, "live.json"), Encoding.UTF8); } }
        catch (Exception) { }
        Put(summary, Parse(text, now));
    }

    internal static void Put(MenuSummary summary, List<LiveApp> live)
    {
        foreach (MenuSummary.App app in summary.Apps)
        {
            app.Live = live.Find(delegate(LiveApp one) { return one.Name == app.Name && one.Twin == app.Twin; });
        }
    }

    internal static List<LiveApp> Parse(string text, DateTime now)
    {
        List<LiveApp> live = new List<LiveApp>();
        try
        {
            Dictionary<string, object> raw = text == null ? null : new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
            DateTime? at = raw == null ? null : MenuSummary.Date(Json.Text(raw, "at"));
            if (!at.HasValue || Json.Number(raw, "version") != 1 || (now - at.Value).TotalSeconds >= 150) { return live; }
            foreach (object entry in Json.List(raw, "apps"))
            {
                Dictionary<string, object> from = entry as Dictionary<string, object>;
                LiveApp app = new LiveApp();
                app.Name = Json.Text(from, "name");
                app.Twin = Json.Number(from, "twin") ?? 0;
                app.RecordAt = MenuSummary.Date(Json.Text(from, "recordAt"));
                app.Sessions = Json.Number(from, "sessions") ?? 0;
                app.Files = Json.Number(from, "files") ?? 0;
                app.NewFiles = Json.Number(from, "newFiles") ?? 0;
                app.AtLeast = Json.Yes(from, "atLeast");
                app.Since = MenuSummary.Date(Json.Text(raw, "since"));
                live.Add(app);
            }
        }
        catch (Exception) { live.Clear(); }
        return live;
    }
}

/// <summary>menu-summary.json as the panel needs it.</summary>
internal sealed class MenuSummary
{
    internal sealed class App
    {
        internal string Name;
        /// <summary>Which of several apps of this name; 0 when there is only one.</summary>
        internal long Twin;
        internal string Icon;
        internal string Logo;
        internal DateTime? ScannedAt;
        internal long Bytes;
        /// <summary>The size without project folders, which the changes are of; null when the scan did not keep its parts.</summary>
        internal long? Leftovers;
        internal long? Delta;
        internal DateTime? Since;
        internal bool CleanedUp;
        internal long? WeekDelta;
        internal DateTime? WeekSince;
        internal bool WeekCleanedUp;
        /// <summary>Files new since the last scan the user started, after a check without a window; else 0.</summary>
        internal long NewFiles;
        internal long NewBytes;
        internal DateTime? NewSince;
        internal string Uncompared;
        internal long? Removable;
        internal List<long> History = new List<long>();
        /// <summary>What the size consists of; empty for a scan made before 0.39.</summary>
        internal List<KeyValuePair<string, long>> Parts = new List<KeyValuePair<string, long>>();
        internal string Grew;
        internal long GrewBytes;
        /// <summary>What it is doing now; null while nobody looks.</summary>
        internal LiveApp Live;
    }

    internal List<App> Apps = new List<App>();
    internal int MoreApps;
    internal long RemovableBytes;
    internal int RemovableApps;
    internal string OnlyApp;
    internal int UnknownApps;
    internal long HeldBytes;
    internal long ReadyBytes;
    internal long ScheduledBytes;
    internal DateTime? NextDueAt;
    internal long WaitingBytes;
    internal DateTime? NextReadyAt;
    /// <summary>How often the apps are looked at without a window, in minutes; 0 only when asked.</summary>
    internal long CheckEvery;
    internal DateTime? CheckedAt;
    /// <summary>The user wants to see which app is at work.</summary>
    internal bool Live;
    /// <summary>Apps the last check left to the window.</summary>
    internal List<string> NeedWindow = new List<string>();

    /// <summary>A check that did not finish is tried again after the same time, not at once.</summary>
    internal bool IsCheckDue(DateTime startedAt, DateTime now)
    {
        DateTime last = CheckedAt.HasValue && CheckedAt.Value > startedAt ? CheckedAt.Value : startedAt;
        return CheckEvery > 0 && (now - last).TotalMinutes >= CheckEvery;
    }

    internal static MenuSummary Load(string dataDir)
    {
        try { return Parse(File.ReadAllText(Path.Combine(dataDir, "menu-summary.json"), Encoding.UTF8)); }
        catch (Exception) { return null; }
    }

    internal static MenuSummary Parse(string text)
    {
        Dictionary<string, object> raw = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
        if (Json.Number(raw, "version") != 1) { return null; }
        MenuSummary summary = new MenuSummary();
        summary.Live = Json.Yes(raw, "live");
        foreach (object entry in Json.List(raw, "apps"))
        {
            Dictionary<string, object> from = entry as Dictionary<string, object>;
            string name = Json.Text(from, "name");
            if (string.IsNullOrEmpty(name)) { continue; }
            App app = new App();
            app.Name = name;
            app.Twin = Json.Number(from, "twin") ?? 0;
            app.Icon = Json.Text(from, "icon");
            app.Logo = Json.Text(from, "logo");
            app.ScannedAt = Date(Json.Text(from, "scannedAt"));
            app.Bytes = Json.Number(from, "bytes") ?? 0;
            app.Delta = Json.Number(from, "deltaBytes");
            app.Since = Date(Json.Text(from, "since"));
            app.CleanedUp = Flag(from, "cleanedUp");
            app.Leftovers = Json.Number(from, "leftoverBytes");
            Dictionary<string, object> week = Json.Object(from, "week");
            app.WeekDelta = Json.Number(week, "deltaBytes");
            app.WeekSince = Date(Json.Text(week, "since"));
            app.WeekCleanedUp = Flag(week, "cleanedUp");
            Dictionary<string, object> changed = Json.Object(from, "changed");
            app.NewFiles = Json.Number(changed, "newFiles") ?? 0;
            app.NewBytes = Json.Number(changed, "newBytes") ?? 0;
            app.NewSince = Date(Json.Text(changed, "since"));
            app.Uncompared = Json.Text(from, "uncompared");
            app.Removable = Json.Number(from, "removableBytes");
            foreach (object point in Json.List(from, "history"))
            {
                long? bytes = Json.Number(point as Dictionary<string, object>, "bytes");
                if (bytes.HasValue) { app.History.Add(bytes.Value); }
            }
            foreach (object entryOf in Json.List(from, "parts"))
            {
                Dictionary<string, object> part = entryOf as Dictionary<string, object>;
                string id = Json.Text(part, "id");
                long? bytes = Json.Number(part, "bytes");
                if (SummaryText.PartName(id) != null && bytes.HasValue) { app.Parts.Add(new KeyValuePair<string, long>(id, bytes.Value)); }
            }
            Dictionary<string, object> grew = Json.Object(from, "grew");
            app.Grew = Json.Text(grew, "id");
            app.GrewBytes = Json.Number(grew, "bytes") ?? 0;
            summary.Apps.Add(app);
        }
        summary.MoreApps = (int)(Json.Number(raw, "moreApps") ?? 0);
        Dictionary<string, object> removable = Json.Object(raw, "removable");
        summary.RemovableBytes = Json.Number(removable, "bytes") ?? 0;
        summary.RemovableApps = (int)(Json.Number(removable, "apps") ?? 0);
        summary.OnlyApp = Json.Text(removable, "onlyApp");
        summary.UnknownApps = (int)(Json.Number(removable, "unknownApps") ?? 0);
        Dictionary<string, object> quarantine = Json.Object(raw, "quarantine");
        summary.HeldBytes = Json.Number(quarantine, "heldBytes") ?? 0;
        summary.ReadyBytes = Json.Number(quarantine, "readyBytes") ?? 0;
        summary.ScheduledBytes = Json.Number(quarantine, "scheduledBytes") ?? 0;
        summary.NextDueAt = Date(Json.Text(quarantine, "nextDueAt"));
        summary.WaitingBytes = Json.Number(quarantine, "waitingBytes") ?? 0;
        summary.NextReadyAt = Date(Json.Text(quarantine, "nextReadyAt"));
        Dictionary<string, object> check = Json.Object(raw, "check");
        summary.CheckEvery = Json.Number(check, "everyMinutes") ?? 0;
        summary.CheckedAt = Date(Json.Text(check, "at"));
        foreach (object entry in Json.List(check, "needWindow"))
        {
            string name = entry as string;
            if (!string.IsNullOrEmpty(name)) { summary.NeedWindow.Add(name); }
        }
        return summary;
    }

    private static bool Flag(Dictionary<string, object> from, string key)
    {
        object value;
        return from != null && from.TryGetValue(key, out value) && value is bool && (bool)value;
    }

    internal static DateTime? Date(string text)
    {
        DateTime date;
        if (text == null || !DateTime.TryParse(text, CultureInfo.InvariantCulture,
            DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out date)) { return null; }
        return date;
    }
}

/// <summary>The panel's sentences, word for word those of the Mac app (MenuSummaryText).</summary>
internal static class SummaryText
{
    private static readonly CultureInfo English = CultureInfo.GetCultureInfo("en-US");
    private const string Minus = "\u2212";

    internal static string Size(long bytes)
    {
        string[] units = new string[] { "bytes", "KB", "MB", "GB", "TB" };
        double value = Math.Max(0, bytes);
        int unit = 0;
        while (value >= 1024 && unit < units.Length - 1) { value /= 1024; unit++; }
        int decimals = unit < 2 ? 0 : unit == 2 ? 1 : 2;
        // The user's own decimal sign, as in File Explorer
        return Math.Round(value, decimals).ToString(decimals == 0 ? "#,0" : decimals == 1 ? "#,0.#" : "#,0.##", CultureInfo.CurrentCulture) + " " + units[unit];
    }

    internal static string Change(MenuSummary.App app)
    {
        if (!app.Delta.HasValue)
        {
            return app.Uncompared == "FIRST_SCAN" ? "first scan" : app.Uncompared == "DIFFERENT_SCOPE" ? "change after next scan" : null;
        }
        long delta = app.Delta.Value;
        string period = Period(app.Since, app.ScannedAt);
        string over = period == null ? "" : " in " + period;
        if (IsLittle(delta, app)) { return "little change" + over; }
        if (delta > 0) { return "+" + Size(delta) + over; }
        return Minus + Size(-delta) + (app.CleanedUp ? " after cleanup" : over);
    }

    private static bool IsLittle(long delta, MenuSummary.App app)
    {
        return Math.Abs(delta) < Math.Max(1024 * 1024, (app.Leftovers ?? app.Bytes) / 1000);
    }

    /// <summary>
    /// Below what an opened app consists of: its size without project folders, and how that changed
    /// over about a week and a month. Each line names the time between the two scans.
    /// </summary>
    internal static List<KeyValuePair<string, string>> Leftovers(MenuSummary.App app)
    {
        List<KeyValuePair<string, string>> lines = new List<KeyValuePair<string, string>>();
        if (app.NewFiles > 0 && app.NewSince.HasValue)
        {
            lines.Add(new KeyValuePair<string, string>("New since " + app.NewSince.Value.ToLocalTime().ToString("MMM d", English), Files(app.NewFiles) + ", " + Size(app.NewBytes)));
        }
        if (!app.Leftovers.HasValue) { return lines; }
        if (app.Leftovers.Value < app.Bytes) { lines.Add(new KeyValuePair<string, string>("Without project folders", Size(app.Leftovers.Value))); }
        AddChange(lines, app, app.WeekDelta, app.WeekSince, app.WeekCleanedUp);
        AddChange(lines, app, app.Delta, app.Since, app.CleanedUp);
        if (!app.Delta.HasValue) { lines.Add(new KeyValuePair<string, string>("Change", "after next scan")); }
        return lines;
    }

    private static string Files(long count)
    {
        return count == 1 ? "1 file" : count.ToString("#,0", CultureInfo.CurrentCulture) + " files";
    }

    /// <summary>What the last check left to the window, or null.</summary>
    internal static string NeedWindow(MenuSummary s)
    {
        if (s == null || s.NeedWindow.Count == 0) { return null; }
        return "Open the window to refresh " + (s.NeedWindow.Count == 1 ? s.NeedWindow[0] : s.NeedWindow.Count + " apps");
    }

    private static void AddChange(List<KeyValuePair<string, string>> lines, MenuSummary.App app, long? delta, DateTime? since, bool cleanedUp)
    {
        string period = Period(since, app.ScannedAt);
        if (!delta.HasValue || period == null) { return; }
        string value = IsLittle(delta.Value, app) ? "little"
            : delta.Value > 0 ? "+" + Size(delta.Value) : Minus + Size(-delta.Value) + (cleanedUp ? " after cleanup" : "");
        lines.Add(new KeyValuePair<string, string>("Change in " + period, value));
    }

    /// <summary>The time the change is counted over: "12 days".</summary>
    private static string Period(DateTime? from, DateTime? to)
    {
        if (!from.HasValue || !to.HasValue || to.Value < from.Value) { return null; }
        long minutes = (long)(to.Value - from.Value).TotalMinutes;
        if (minutes < 60) { return Math.Max(1, minutes) + " min"; }
        if (minutes < 24 * 60) { return minutes / 60 + " hr"; }
        long days = (long)Math.Round(minutes / (24.0 * 60), MidpointRounding.AwayFromZero);
        return days == 1 ? "1 day" : days + " days";
    }

    /// <summary>What an app has to remove, or that this is not known.</summary>
    internal static string Removable(MenuSummary.App app)
    {
        if (!app.Removable.HasValue) { return "not checked yet"; }
        return app.Removable.Value > 0 ? Size(app.Removable.Value) + " removable" : "nothing suggested";
    }

    internal const string NoParts = "Scan it again to see what takes the space.";

    /// <summary>What a part is called; null for one this version does not know.</summary>
    internal static string PartName(string id)
    {
        switch (id)
        {
            case "sessions": return "Session records";
            case "projects": return "Project folders";
            case "temp": return "Caches, logs, temp";
            case "models": return "AI models";
            case "other": return "Other files";
            default: return null;
        }
    }

    /// <summary>Beside the part that grew most, over the time the last change below is of.</summary>
    internal static string PartLabel(string id, MenuSummary.App app)
    {
        return PartName(id) + (app.Grew == id ? " \u00B7 grew most, +" + Size(app.GrewBytes) : "");
    }

    /// <summary>How wide each part of the bar is (MenuSummaryBar): a small one stays visible, the largest gives up what that takes.</summary>
    internal static float[] Widths(List<KeyValuePair<string, long>> parts, float total, float gap, float least)
    {
        double sum = 0;
        int largest = 0;
        for (int i = 0; i < parts.Count; i++)
        {
            sum += parts[i].Value;
            if (parts[i].Value > parts[largest].Value) { largest = i; }
        }
        float[] widths = new float[sum > 0 ? parts.Count : 0];
        float room = total - gap * (parts.Count - 1), used = 0;
        for (int i = 0; i < widths.Length; i++) { widths[i] = Math.Max(least, (float)(room * parts[i].Value / sum)); used += widths[i]; }
        if (widths.Length > 0) { widths[largest] -= used - room; }
        return widths;
    }

    /// <summary>"Working now · 12 files written", also for ten minutes after; else null.</summary>
    internal static string Working(LiveApp app, DateTime now)
    {
        if (app == null || !app.RecordAt.HasValue) { return null; }
        double seconds = (now - app.RecordAt.Value).TotalSeconds;
        if (seconds >= 600) { return null; }
        string state = seconds < 60 ? "Working now" : "At work " + (int)(seconds / 60) + " min ago";
        return app.Files > 0 ? state + " \u00B7 " + Written(app) + " written" : state;
    }

    private static string Written(LiveApp app)
    {
        return app.AtLeast ? app.Files.ToString("#,0", CultureInfo.CurrentCulture) + "+ files" : Files(app.Files);
    }

    /// <summary>What an opened row says of it.</summary>
    internal static List<KeyValuePair<string, string>> LiveLines(LiveApp app, DateTime now)
    {
        List<KeyValuePair<string, string>> lines = new List<KeyValuePair<string, string>>();
        if (app == null) { return lines; }
        if (app.Sessions > 1 && app.RecordAt.HasValue && (now - app.RecordAt.Value).TotalSeconds < 60)
        {
            lines.Add(new KeyValuePair<string, string>("Sessions at work", app.Sessions.ToString(CultureInfo.CurrentCulture)));
        }
        if (app.Files > 0 && app.Since.HasValue)
        {
            DateTime since = app.Since.Value.ToLocalTime();
            string time = (now - app.Since.Value).TotalHours >= 12 ? since.ToString("MMM d", English) : since.ToString("t", CultureInfo.CurrentCulture);
            lines.Add(new KeyValuePair<string, string>("Written since " + time, Written(app) + (app.NewFiles > 0 ? ", " + app.NewFiles.ToString("#,0", CultureInfo.CurrentCulture) + " new" : "")));
        }
        return lines;
    }

    /// <summary>The line under an app's name.</summary>
    internal static string Detail(MenuSummary.App app, DateTime now)
    {
        string working = Working(app.Live, now);
        if (working != null) { return working; }
        // New files say more than the change in size, which the opened row still has
        string change = app.NewFiles > 0 ? (app.NewFiles == 1 ? "1 new file" : app.NewFiles.ToString("#,0", CultureInfo.CurrentCulture) + " new files") : Change(app);
        return Ago(app.ScannedAt, now) + (change == null ? "" : " \u00B7 " + change);
    }

    internal static string Ago(DateTime? at, DateTime now)
    {
        if (!at.HasValue) { return "Scanned"; }
        long minutes = (long)(now - at.Value).TotalMinutes;
        if (minutes < 1) { return "just now"; }
        if (minutes < 60) { return minutes + " min ago"; }
        if (minutes < 24 * 60) { return minutes / 60 + " hr ago"; }
        long days = minutes / (24 * 60);
        if (days < 30) { return days == 1 ? "1 day ago" : days + " days ago"; }
        return at.Value.ToLocalTime().ToString(days < 300 ? "MMM d" : "MMM d, yyyy", English);
    }

    /// <summary>True when the title is an amount.</summary>
    internal static bool Headline(MenuSummary s, out string title, out string detail)
    {
        int count = s.Apps.Count + s.MoreApps;
        string unknown = " \u00B7 " + s.UnknownApps + " not checked yet";
        if (s.RemovableBytes > 0)
        {
            bool one = s.RemovableApps == 1;
            title = (one ? "" : "Up to ") + Size(s.RemovableBytes);
            detail = (one ? "In " + (s.OnlyApp ?? "1 app") : "In " + s.RemovableApps + " of " + count + " apps")
                + (s.UnknownApps > 0 ? unknown : one ? ", at its last scan" : ", at their last scans");
            return true;
        }
        title = "Nothing suggested to remove";
        if (s.UnknownApps == 0) { detail = count == 1 ? "At the last scan of " + s.Apps[0].Name : "At the last scans of " + count + " apps"; }
        else if (s.UnknownApps >= count)
        {
            title = count == 1 ? "1 app scanned" : count + " apps scanned";
            detail = "Scan again to see what can be removed";
        }
        else { detail = "In " + (count - s.UnknownApps) + " of " + count + " apps" + unknown; }
        return false;
    }

    internal static List<string> Quarantine(MenuSummary s, DateTime now)
    {
        List<string> lines = new List<string>();
        if (s.ScheduledBytes > 0 && s.NextDueAt.HasValue)
        {
            lines.Add(Size(s.ScheduledBytes) + (s.NextDueAt.Value <= now
                ? " due when you open Artifact Atlas"
                : " scheduled, next " + s.NextDueAt.Value.ToLocalTime().ToString("MMM d", English)));
        }
        if (s.ReadyBytes > 0) { lines.Add(Size(s.ReadyBytes) + " can be emptied now"); }
        if (s.WaitingBytes > 0 && s.NextReadyAt.HasValue && s.NextReadyAt.Value > now)
        {
            lines.Add(Size(s.WaitingBytes) + " can be emptied, from " + s.NextReadyAt.Value.ToLocalTime().ToString("MMM d", English) + " on");
        }
        if (lines.Count == 0) { lines.Add("Files can be put back"); }
        return lines;
    }

    internal static string UpdateAvailable(string version)
    {
        return "Version " + version + " is available";
    }

    /// <summary>Where an app's line goes, 0 to 1; little change is drawn flat (MenuSummaryLine).</summary>
    internal static double[] Heights(List<long> values)
    {
        if (values.Count < 2) { return new double[0]; }
        long low = long.MaxValue, high = long.MinValue;
        foreach (long v in values) { low = Math.Min(low, v); high = Math.Max(high, v); }
        double span = Math.Max(high - low, Math.Max(high * 0.1, 32.0 * 1024 * 1024));
        double middle = ((double)low + high) / 2;
        double[] heights = new double[values.Count];
        for (int i = 0; i < heights.Length; i++) { heights[i] = 0.5 + (values[i] - middle) / span; }
        return heights;
    }
}

/// <summary>The window's own inks (src/ui/public/styles.css), light or dark as the taskbar is.</summary>
internal sealed class SummaryColors
{
    internal Color Surface, Ink, Ink2, Line, Fill, PrimaryHover;

    internal static SummaryColors Of(bool dark)
    {
        SummaryColors c = new SummaryColors();
        c.Surface = dark ? Hex(0x1A1A19) : Hex(0xFCFCFB);
        c.Ink = dark ? Hex(0xEDEDEB) : Hex(0x1B1B1A);
        c.Ink2 = dark ? Hex(0xB4B4AF) : Hex(0x5C5C58);
        c.Line = dark ? Hex(0x3A3A37) : Hex(0xDCDCD7);
        c.Fill = Color.FromArgb(dark ? 23 : 15, c.Ink);
        c.PrimaryHover = Color.FromArgb(219, c.Ink);
        return c;
    }

    internal static SummaryColors ForSystem()
    {
        if (SystemInformation.HighContrast)
        {
            SummaryColors c = new SummaryColors();
            c.Surface = SystemColors.Window;
            c.Ink = c.Ink2 = c.Line = c.PrimaryHover = SystemColors.WindowText;
            c.Fill = Color.FromArgb(48, SystemColors.WindowText);
            return c;
        }
        bool dark = false;
        try
        {
            // The taskbar's own choice, which the panel sits on
            object light = Microsoft.Win32.Registry.GetValue(
                "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "SystemUsesLightTheme", 1);
            dark = light is int && (int)light == 0;
        }
        catch (Exception) { }
        return Of(dark);
    }

    /// <summary>A part of an app's size, always in the same shade of the ink: it says what the files are, not what may be removed.</summary>
    internal Color Part(string id)
    {
        double share = id == "sessions" ? 1 : id == "projects" ? 0.68 : id == "temp" ? 0.46 : id == "models" ? 0.31 : 0.2;
        return Color.FromArgb((int)(255 * share), Ink);
    }

    private static Color Hex(int rgb) { return Color.FromArgb(255, (rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255); }
}

/// <summary>What the icon opens. Drawn by hand in units of 1/96 inch, scaled to the screen.</summary>
internal sealed class SummaryPanel : Form
{
    internal delegate void ActionHandler(ShellAction action);
    internal event ActionHandler Opened;
    internal event EventHandler QuitAsked;
    internal event EventHandler RefreshAsked;

    private const int PanelWidth = 392;
    private const int RowHeight = 46;

    private sealed class Target
    {
        internal RectangleF Area;
        internal string Label;
        internal MethodInvoker Do;
        internal MenuSummary.App App;
    }

    private MenuSummary summary;
    private DateTime now;
    private readonly string dataDir;
    private readonly string logosDir;
    private bool refreshOffered;
    private bool refreshing;
    private readonly SummaryColors colors;
    private readonly string update;
    private readonly float scale;
    private readonly List<Target> targets = new List<Target>();
    private readonly Dictionary<MenuSummary.App, Image> icons = new Dictionary<MenuSummary.App, Image>();
    private readonly Dictionary<MenuSummary.App, GraphicsPath> logos = new Dictionary<MenuSummary.App, GraphicsPath>();
    /// <summary>The app whose row is open, one at a time.</summary>
    private MenuSummary.App opened;
    private readonly System.Windows.Forms.Timer liveTimer = new System.Windows.Forms.Timer();
    private Point? click;
    private int hovered = -1;
    private int focused = -1;

    internal SummaryPanel(MenuSummary summary, string dataDir, string logosDir, DateTime now, SummaryColors colors, string update)
    {
        this.update = update;
        this.dataDir = dataDir;
        this.logosDir = logosDir;
        this.summary = summary;
        this.now = now;
        this.colors = colors;
        using (Graphics screen = Graphics.FromHwnd(IntPtr.Zero)) { scale = Math.Max(1f, screen.DpiX / 96f); }
        Text = "Artifact Atlas summary";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        KeyPreview = true;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = colors.Surface;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
        if (summary != null)
        {
            LiveApp.Put(summary, dataDir, now);
            LoadPictures();
        }
        liveTimer.Interval = 2000;
        liveTimer.Tick += delegate { ReadLive(); };
        liveTimer.Start();
        Measure();
        AccessibleName = Text;
        AccessibleDescription = Spoken();
    }

    /// <summary>As tall as what it shows; also finds the places that can be chosen.</summary>
    private void Measure()
    {
        using (Bitmap probe = new Bitmap(1, 1))
        using (Graphics g = Graphics.FromImage(probe))
        {
            g.ScaleTransform(scale, scale);
            ClientSize = new Size((int)Math.Ceiling(PanelWidth * scale), (int)Math.Ceiling(Draw(g) * scale));
        }
    }

    /// <summary>Whether Refresh is there, and whether it is at work.</summary>
    internal void ShowRefresh(bool offered, bool running)
    {
        refreshOffered = offered;
        refreshing = running;
        Remeasure();
        if (running) { AccessibleDescription = "Refreshing"; }
    }

    /// <summary>The new numbers in place of the old ones; the row that was open stays open.</summary>
    internal void Reload(MenuSummary next)
    {
        if (next == null) { return; }
        MenuSummary.App open = opened;
        FreePictures();
        summary = next;
        now = DateTime.UtcNow;
        LiveApp.Put(summary, dataDir, now);
        opened = next.Apps.Find(delegate(MenuSummary.App app) { return open != null && app.Name == open.Name && app.Twin == open.Twin; });
        LoadPictures();
        Remeasure();
        AccessibleDescription = Spoken();
    }

    /// <summary>Which app is at work, every two seconds while this is open; drawn again only when it says something else.</summary>
    private void ReadLive()
    {
        if (summary == null || !summary.Live) { return; }
        string before = LiveSaid();
        now = DateTime.UtcNow;
        LiveApp.Put(summary, dataDir, now);
        if (LiveSaid() != before) { Remeasure(); }
    }

    private string LiveSaid()
    {
        List<string> said = new List<string>();
        foreach (MenuSummary.App app in summary.Apps)
        {
            said.Add(SummaryText.Detail(app, now));
            foreach (KeyValuePair<string, string> line in SummaryText.LiveLines(app.Live, now)) { said.Add(line.Key + line.Value); }
        }
        return string.Join("\n", said.ToArray());
    }

    private void Remeasure()
    {
        Measure();
        if (click.HasValue) { PlaceNear(click.Value); }
        focused = Math.Min(focused, targets.Count - 1);
        hovered = Visible ? At(PointToClient(Cursor.Position)) : -1;
        Invalidate();
    }

    private void FreePictures()
    {
        foreach (Image image in icons.Values) { image.Dispose(); }
        foreach (GraphicsPath path in logos.Values) { path.Dispose(); }
        icons.Clear();
        logos.Clear();
    }

    /// <summary>Opens or closes an app's row in place.</summary>
    internal void Toggle(MenuSummary.App app)
    {
        opened = opened == app ? null : app;
        bool byKeyboard = focused >= 0;
        Measure();
        if (click.HasValue) { PlaceNear(click.Value); }
        // The rows moved: the keyboard stays on this one, the pointer is on whatever is now there
        focused = byKeyboard ? targets.FindIndex(delegate(Target t) { return t.App == app; }) : -1;
        hovered = Visible ? At(PointToClient(Cursor.Position)) : -1;
        AccessibleDescription = opened == null ? app.Name + ", closed" : SpokenParts(app);
        Invalidate();
    }

    private static string SpokenParts(MenuSummary.App app)
    {
        if (app.Parts.Count == 0) { return app.Name + ". " + SummaryText.NoParts; }
        List<string> said = new List<string>();
        said.Add(app.Name);
        foreach (KeyValuePair<string, long> part in app.Parts) { said.Add(SummaryText.PartLabel(part.Key, app) + " " + SummaryText.Size(part.Value)); }
        foreach (KeyValuePair<string, string> line in SummaryText.Leftovers(app)) { said.Add(line.Key + " " + line.Value); }
        return string.Join(". ", said.ToArray());
    }

    private void LoadPictures()
    {
        foreach (MenuSummary.App app in summary.Apps)
        {
            try
            {
                if (app.Icon != null && Regex.IsMatch(app.Icon, "^[0-9a-f]{24}\\.png$"))
                {
                    byte[] data = File.ReadAllBytes(Path.Combine(dataDir, "menu-icons", app.Icon));
                    using (MemoryStream stream = new MemoryStream(data))
                    using (Image read = Image.FromStream(stream)) { icons[app] = new Bitmap(read); }
                    continue;
                }
            }
            catch (Exception) { }
            try
            {
                if (app.Logo != null && Regex.IsMatch(app.Logo, "^[a-z0-9]+$"))
                {
                    logos[app] = SvgPath.Load(Path.Combine(logosDir, app.Logo + ".svg"));
                }
            }
            catch (Exception) { }
        }
    }

    /// <summary>Beside the taskbar, near the icon that was clicked, wherever the taskbar is.</summary>
    internal void PlaceNear(Point click)
    {
        this.click = click;
        Rectangle area = Screen.FromPoint(click).WorkingArea;
        int gap = (int)(12 * scale);
        int x = Math.Max(area.Left + gap, Math.Min(click.X - Width / 2, area.Right - Width - gap));
        int y = Math.Max(area.Top + gap, Math.Min(click.Y - Height / 2, area.Bottom - Height - gap));
        if (click.Y >= area.Bottom) { y = area.Bottom - Height - gap; }
        else if (click.Y <= area.Top) { y = area.Top + gap; }
        // An opened row makes it taller: its top never leaves the screen
        Location = new Point(x, Math.Max(area.Top, y));
    }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams p = base.CreateParams;
            p.ClassStyle |= 0x00020000; // the system's shadow
            p.ExStyle |= 0x00000080; // not in Alt+Tab
            return p;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int round = 2; // Windows 11 rounds the corners itself; Windows 10 keeps them square
            DwmSetWindowAttribute(Handle, 33, ref round, 4);
        }
        catch (Exception) { }
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        Close();
    }

    protected override void OnMouseMove(MouseEventArgs e) { Hover(At(e.Location)); }
    protected override void OnMouseLeave(EventArgs e) { Hover(-1); }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        int at = At(e.Location);
        if (e.Button == MouseButtons.Left && at >= 0) { targets[at].Do(); }
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys key)
    {
        switch (key)
        {
            case Keys.Escape: Close(); return true;
            case Keys.Down:
            case Keys.Tab: Focus(1); return true;
            case Keys.Up:
            case Keys.Shift | Keys.Tab: Focus(-1); return true;
            case Keys.Enter:
            case Keys.Space:
                if (focused >= 0 && focused < targets.Count) { targets[focused].Do(); }
                return true;
        }
        return base.ProcessCmdKey(ref msg, key);
    }

    private void Focus(int step)
    {
        if (targets.Count == 0) { return; }
        focused = focused < 0 ? (step > 0 ? 0 : targets.Count - 1) : (focused + step + targets.Count) % targets.Count;
        AccessibleDescription = targets[focused].Label;
        Invalidate();
    }

    private int At(Point point)
    {
        for (int i = 0; i < targets.Count; i++)
        {
            if (targets[i].Area.Contains(point.X / scale, point.Y / scale)) { return i; }
        }
        return -1;
    }

    private void Hover(int at)
    {
        if (at == hovered) { return; }
        hovered = at;
        Cursor = at >= 0 ? Cursors.Hand : Cursors.Default;
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.Clear(colors.Surface);
        e.Graphics.ScaleTransform(scale, scale);
        float height = Draw(e.Graphics);
        using (Pen edge = new Pen(colors.Line, 1 / scale))
        {
            e.Graphics.DrawRectangle(edge, 0, 0, PanelWidth - 1 / scale, height - 1 / scale);
        }
    }

    private string Spoken()
    {
        string version = update == null ? "" : ". " + SummaryText.UpdateAvailable(update);
        if (summary == null || summary.Apps.Count == 0) { return "No scan yet" + version; }
        string title, detail;
        bool amount = SummaryText.Headline(summary, out title, out detail);
        return (amount ? "Can be removed, after you review it: " : "") + title + ". " + detail + version;
    }

    // ---- Drawing. Every measure is that of the Mac panel; returns the height it needs.

    private float Draw(Graphics g)
    {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        targets.Clear();
        float y = 0;
        if (summary != null && summary.Apps.Count > 0)
        {
            y = Header(g);
            y = Rule(g, y) + 6;
            foreach (MenuSummary.App app in summary.Apps)
            {
                y = AppRow(g, app, y);
                if (app == opened) { y = Parts(g, app, y); }
            }
            if (summary.MoreApps > 0)
            {
                Write(g, summary.MoreApps + " more in Artifact Atlas", 11, false, colors.Ink2, 56, y + 5, 280, false);
                y += 25;
            }
            y += 6;
        }
        else
        {
            Write(g, "No scan yet", 15, true, colors.Ink, 16, 18, 340, false);
            Write(g, "Scan an app in Artifact Atlas to see its size here.", 12, false, colors.Ink2, 16, 40, 340, false);
            y = 74;
        }
        if (summary != null && summary.HeldBytes > 0)
        {
            y = Rule(g, y) + 6;
            y = QuarantineRow(g, y) + 6;
        }
        if (update != null)
        {
            y = Rule(g, y) + 6;
            y = UpdateRow(g, y) + 6;
        }
        y = Rule(g, y);
        string need = SummaryText.NeedWindow(summary);
        if (need != null && refreshOffered && !refreshing)
        {
            Write(g, need, 11, false, colors.Ink2, 16, y + 10, 360, false);
            y += 17;
        }
        return Footer(g, y);
    }

    private float Header(Graphics g)
    {
        string title, detail;
        float y = 14;
        bool amount = SummaryText.Headline(summary, out title, out detail);
        if (amount)
        {
            // No risk color: files to review first are part of the amount
            Write(g, "Can be removed, after you review it", 11, false, colors.Ink2, 16, y, 340, false);
            y += 16;
        }
        Write(g, title, amount ? 26 : 17, true, colors.Ink, amount ? 15 : 16, y, 340, false);
        y += amount ? 35 : 24;
        Write(g, detail, 11, false, colors.Ink2, 16, y, 340, false);
        return y + 15 + 12;
    }

    private float AppRow(Graphics g, MenuSummary.App app, float y)
    {
        string name = app.Name;
        Row(g, y, RowHeight, name + ", " + SummaryText.Size(app.Bytes) + (SummaryText.Working(app.Live, now) == null ? "" : ", " + SummaryText.Working(app.Live, now)) + (app == opened ? ", hide" : ", show") + " what takes the space", delegate { Toggle(app); });
        targets[targets.Count - 1].App = app;
        Image icon;
        GraphicsPath logo;
        if (icons.TryGetValue(app, out icon)) { g.DrawImage(icon, new RectangleF(16, y + 8, 30, 30)); }
        else
        {
            Badge(g, 18, y + 10);
            if (logos.TryGetValue(app, out logo)) { FillIn(g, logo, 23, y + 15, 16, colors.Ink); }
            else { WindowSign(g, 24, y + 17); }
        }
        bool line = app.History.Count > 1;
        // The lines stand under each other, beside the longest size
        Write(g, app.Name, 13, false, colors.Ink, 56, y + 6, line ? 176 : 216, false, FontStyle.Regular, true);
        if (line) { Sparkline(g, app, 240, y + 6); }
        Write(g, SummaryText.Size(app.Bytes), 13, true, colors.Ink, 280, y + 6, 76, true);
        bool some = app.Removable.HasValue && app.Removable.Value > 0;
        float status = Write(g, SummaryText.Removable(app), 11, false, some ? colors.Ink : colors.Ink2, 206, y + 24, 150, true);
        Write(g, SummaryText.Detail(app, now), 11, false, colors.Ink2, 56, y + 24, 300 - status - 8, false);
        Chevron(g, 371, y + RowHeight / 2f, app == opened);
        return y + RowHeight;
    }

    /// <summary>Below an opened row: what the app's space consists of, what grew most, and Scan Again.</summary>
    private float Parts(Graphics g, MenuSummary.App app, float y)
    {
        string name = app.Name;
        y += 2;
        if (app.Parts.Count == 0)
        {
            Write(g, SummaryText.NoParts, 11, false, colors.Ink2, 56, y, 300, false);
            y += 15;
        }
        else
        {
            float[] widths = SummaryText.Widths(app.Parts, 300, 2, 3);
            float x = 56;
            for (int i = 0; i < widths.Length; i++)
            {
                FillRound(g, new RectangleF(x, y, widths[i], 8), Math.Min(2, widths[i] / 2), colors.Part(app.Parts[i].Key));
                x += widths[i] + 2;
            }
            y += 14;
            foreach (KeyValuePair<string, long> part in app.Parts)
            {
                FillRound(g, new RectangleF(56, y + 4, 8, 8), 2, colors.Part(part.Key));
                Write(g, SummaryText.PartLabel(part.Key, app), 11, false, colors.Ink2, 71, y, 218, false);
                Write(g, SummaryText.Size(part.Value), 11, false, colors.Ink, 292, y, 64, true);
                y += 16;
            }
            List<KeyValuePair<string, string>> leftovers = SummaryText.LiveLines(app.Live, now);
            leftovers.AddRange(SummaryText.Leftovers(app));
            if (leftovers.Count > 0)
            {
                using (Brush brush = new SolidBrush(colors.Line)) { g.FillRectangle(brush, 56, y + 4, 300, 1); }
                y += 9;
            }
            foreach (KeyValuePair<string, string> line in leftovers)
            {
                Write(g, line.Key, 11, false, colors.Ink2, 56, y, 150, false);
                Write(g, line.Value, 11, false, colors.Ink, 206, y, 150, true);
                y += 16;
            }
        }
        bool some = app.NewFiles > 0;
        // The files themselves are shown in the window, never here
        Button(g, new RectangleF(56, y + 8, some ? 124 : 88, 24), some ? "Show New Files" : "Scan Again", false, delegate { Ask(new ShellAction(some ? "new-files" : "scan-app", name, app.Twin)); });
        targets[targets.Count - 1].Label = some ? "Show the new files of " + name : "Scan " + name + " again";
        return y + 8 + 24 + 10;
    }

    private void Chevron(Graphics g, float x, float y, bool down)
    {
        using (Pen pen = new Pen(colors.Ink2, 1.5f))
        {
            pen.LineJoin = LineJoin.Round;
            pen.StartCap = pen.EndCap = LineCap.Round;
            g.DrawLines(pen, down
                ? new PointF[] { new PointF(x - 4, y - 2), new PointF(x, y + 2), new PointF(x + 4, y - 2) }
                : new PointF[] { new PointF(x - 2, y - 4), new PointF(x + 2, y), new PointF(x - 2, y + 4) });
        }
    }

    private float QuarantineRow(Graphics g, float y)
    {
        List<string> lines = SummaryText.Quarantine(summary, now);
        float height = RowHeight + (lines.Count - 1) * 15;
        Row(g, y, height, "Quarantine", delegate { Ask(new ShellAction("quarantine", null)); });
        float middle = y + height / 2;
        Badge(g, 18, middle - 13);
        ShieldSign(g, 31, middle);
        Write(g, "Quarantine", 13, false, colors.Ink, 56, y + 6, 200, false, FontStyle.Regular, true);
        for (int i = 0; i < lines.Count; i++) { Write(g, lines[i], 11, false, colors.Ink2, 56, y + 24 + i * 15, 230, false); }
        Write(g, SummaryText.Size(summary.HeldBytes), 13, true, colors.Ink, 300, middle - 9, 76, true);
        return y + height;
    }

    /// <summary>One quiet line. The window asks before anything is downloaded, as its own button does.</summary>
    private float UpdateRow(Graphics g, float y)
    {
        string title = SummaryText.UpdateAvailable(update);
        Row(g, y, RowHeight, title, delegate { Ask(new ShellAction("update", null)); });
        float middle = y + RowHeight / 2f;
        Badge(g, 18, middle - 13);
        DownSign(g, 31, middle);
        Write(g, title, 13, false, colors.Ink, 56, middle - 9, 300, false, FontStyle.Regular, true);
        return y + RowHeight;
    }

    private float Footer(Graphics g, float y)
    {
        y += 12;
        bool offered = refreshOffered && summary != null && summary.Apps.Count > 0;
        RectangleF open = new RectangleF(16, y, offered ? 188 : 296, 30);
        RectangleF quit = new RectangleF(320, y, 56, 30);
        Button(g, open, "Open Artifact Atlas", true, delegate { Ask(null); });
        if (offered)
        {
            Button(g, new RectangleF(212, y, 100, 30), refreshing ? "Refreshing\u2026" : "Refresh", false, refreshing ? null : (MethodInvoker)delegate { if (RefreshAsked != null) { RefreshAsked(this, EventArgs.Empty); } });
        }
        Button(g, quit, "Quit", false, delegate { if (QuitAsked != null) { QuitAsked(this, EventArgs.Empty); } });
        return y + 30 + 14;
    }

    private void Ask(ShellAction action)
    {
        if (Opened != null) { Opened(action); }
    }

    private void Row(Graphics g, float y, float height, string label, MethodInvoker action)
    {
        RectangleF area = new RectangleF(6, y, PanelWidth - 12, height);
        if (Add(area, label, action)) { FillRound(g, area, 8, colors.Fill); }
    }

    /// <summary>Remembers a place that can be chosen; true when the pointer or the keyboard is on it.</summary>
    private bool Add(RectangleF area, string label, MethodInvoker action)
    {
        Target target = new Target();
        target.Area = area;
        target.Label = label;
        target.Do = action;
        targets.Add(target);
        return targets.Count - 1 == hovered || targets.Count - 1 == focused;
    }

    private void Button(Graphics g, RectangleF area, string text, bool primary, MethodInvoker action)
    {
        // Without an action it only says something
        bool lit = action != null && Add(area, text, action);
        if (primary) { FillRound(g, area, 8, lit ? colors.PrimaryHover : colors.Ink); }
        else
        {
            if (lit) { FillRound(g, area, 8, colors.Fill); }
            RectangleF inner = new RectangleF(area.X + 0.5f, area.Y + 0.5f, area.Width - 1, area.Height - 1);
            using (GraphicsPath shape = Round(inner, 7.5f))
            using (Pen pen = new Pen(colors.Line, 1)) { g.DrawPath(pen, shape); }
        }
        using (Font font = FontOf(13, false, true))
        using (Brush brush = new SolidBrush(primary ? colors.Surface : action == null ? colors.Ink2 : colors.Ink))
        using (StringFormat format = new StringFormat(StringFormat.GenericTypographic))
        {
            format.Alignment = StringAlignment.Center;
            format.LineAlignment = StringAlignment.Center;
            g.DrawString(text, font, brush, area, format);
        }
    }

    private float Rule(Graphics g, float y)
    {
        using (Brush brush = new SolidBrush(colors.Line)) { g.FillRectangle(brush, 16, y, PanelWidth - 32, 1); }
        return y + 1;
    }

    private void Badge(Graphics g, float x, float y)
    {
        FillRound(g, new RectangleF(x, y, 26, 26), 7, colors.Fill);
    }

    private void WindowSign(Graphics g, float x, float y)
    {
        using (GraphicsPath shape = Round(new RectangleF(x, y, 14, 12), 2.5f))
        using (Pen pen = new Pen(colors.Ink2, 1.3f))
        {
            g.DrawPath(pen, shape);
            g.DrawLine(pen, x, y + 3.6f, x + 14, y + 3.6f);
        }
    }

    private void ShieldSign(Graphics g, float x, float y)
    {
        using (GraphicsPath shape = new GraphicsPath())
        using (Pen pen = new Pen(colors.Ink2, 1.3f))
        {
            pen.LineJoin = LineJoin.Round;
            pen.StartCap = pen.EndCap = LineCap.Round;
            shape.AddLines(new PointF[] { new PointF(x - 6, y - 5), new PointF(x, y - 7.5f), new PointF(x + 6, y - 5) });
            shape.AddBezier(x + 6, y - 5, x + 6.4f, y + 2, x + 3.5f, y + 5.5f, x, y + 7.5f);
            shape.AddBezier(x, y + 7.5f, x - 3.5f, y + 5.5f, x - 6.4f, y + 2, x - 6, y - 5);
            g.DrawPath(pen, shape);
            g.DrawLines(pen, new PointF[] { new PointF(x - 2.6f, y + 0.2f), new PointF(x - 0.7f, y + 2.2f), new PointF(x + 2.8f, y - 2f) });
        }
    }

    private void DownSign(Graphics g, float x, float y)
    {
        using (Pen pen = new Pen(colors.Ink2, 1.3f))
        {
            pen.LineJoin = LineJoin.Round;
            pen.StartCap = pen.EndCap = LineCap.Round;
            g.DrawEllipse(pen, x - 6.5f, y - 6.5f, 13, 13);
            g.DrawLine(pen, x, y - 3, x, y + 3);
            g.DrawLines(pen, new PointF[] { new PointF(x - 2.5f, y + 0.7f), new PointF(x, y + 3.2f), new PointF(x + 2.5f, y + 0.7f) });
        }
    }

    private void Sparkline(Graphics g, MenuSummary.App app, float x, float y)
    {
        double[] heights = SummaryText.Heights(app.History);
        PointF[] points = new PointF[heights.Length];
        for (int i = 0; i < points.Length; i++)
        {
            points[i] = new PointF(x + 3 + 34f * i / (points.Length - 1), y + 3 + 12f * (float)(1 - heights[i]));
        }
        using (Pen pen = new Pen(colors.Ink2, 1.5f))
        using (Brush brush = new SolidBrush(colors.Ink))
        {
            pen.LineJoin = LineJoin.Round;
            pen.StartCap = pen.EndCap = LineCap.Round;
            g.DrawLines(pen, points);
            PointF last = points[points.Length - 1];
            g.FillEllipse(brush, last.X - 2.5f, last.Y - 2.5f, 5, 5);
        }
    }

    private static void FillIn(Graphics g, GraphicsPath logo, float x, float y, float size, Color color)
    {
        using (GraphicsPath shape = (GraphicsPath)logo.Clone())
        using (Matrix place = new Matrix(size / 24, 0, 0, size / 24, x, y))
        using (Brush brush = new SolidBrush(color))
        {
            shape.Transform(place);
            g.FillPath(brush, shape);
        }
    }

    private static void FillRound(Graphics g, RectangleF area, float radius, Color color)
    {
        using (GraphicsPath shape = Round(area, radius))
        using (Brush brush = new SolidBrush(color)) { g.FillPath(brush, shape); }
    }

    private static GraphicsPath Round(RectangleF r, float radius)
    {
        float d = radius * 2;
        GraphicsPath path = new GraphicsPath();
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private float Write(Graphics g, string text, float size, bool strong, Color color, float x, float y, float width, bool right)
    {
        return Write(g, text, size, strong, color, x, y, width, right, FontStyle.Regular, false);
    }

    /// <summary>One line, cut with "…" when it does not fit; returns the width it took.</summary>
    private float Write(Graphics g, string text, float size, bool strong, Color color, float x, float y, float width, bool right, FontStyle style, bool medium)
    {
        using (Font font = FontOf(size, strong, medium))
        using (Brush brush = new SolidBrush(color))
        using (StringFormat format = new StringFormat(StringFormat.GenericTypographic))
        {
            format.FormatFlags |= StringFormatFlags.NoWrap;
            format.FormatFlags |= StringFormatFlags.NoClip;
            format.Trimming = StringTrimming.None;
            format.Alignment = right ? StringAlignment.Far : StringAlignment.Near;
            float needed = g.MeasureString(text, font, int.MaxValue, format).Width;
            for (int keep = text.Length - 1; needed > width && keep > 0; keep--)
            {
                string shorter = text.Substring(0, keep).TrimEnd() + "\u2026";
                needed = g.MeasureString(shorter, font, int.MaxValue, format).Width;
                if (needed <= width) { text = shorter; }
            }
            g.DrawString(text, font, brush, new RectangleF(x, y, width, size * 1.7f), format);
            return needed;
        }
    }

    private static readonly string Regular = Family("Segoe UI", "Inter");
    private static readonly string SemiBold = Family("Segoe UI Semibold", "Inter SemiBold");

    private static string Family(string wanted, string other)
    {
        foreach (string name in new string[] { wanted, other })
        {
            try { using (FontFamily family = new FontFamily(name)) { return family.Name; } } catch (ArgumentException) { }
        }
        return null;
    }

    private static Font FontOf(float size, bool strong, bool medium)
    {
        // Segoe UI has no medium weight; semibold is the nearest that still stands apart
        string family = strong || medium ? SemiBold : Regular;
        if (family != null) { return new Font(family, size, FontStyle.Regular, GraphicsUnit.Pixel); }
        return new Font(Regular ?? SystemFonts.MessageBoxFont.FontFamily.Name, size, strong || medium ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            liveTimer.Dispose();
            FreePictures();
        }
        base.Dispose(disposing);
    }

    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}

/// <summary>Reads the paths of a logo the app ships (a 24 by 24 SVG) into one that can be filled.</summary>
internal static class SvgPath
{
    internal static GraphicsPath Load(string file)
    {
        string svg = File.ReadAllText(file, Encoding.UTF8);
        GraphicsPath path = new GraphicsPath(svg.Contains("evenodd") ? FillMode.Alternate : FillMode.Winding);
        foreach (Match match in Regex.Matches(svg, "<path[^>]*\\sd=\"([^\"]+)\"")) { new Reader(match.Groups[1].Value, path).Read(); }
        return path;
    }

    private sealed class Reader
    {
        private readonly string text;
        private readonly GraphicsPath path;
        private int at;
        private float x, y, startX, startY, controlX, controlY;

        internal Reader(string text, GraphicsPath path)
        {
            this.text = text;
            this.path = path;
        }

        internal void Read()
        {
            char command = ' ';
            char before = ' ';
            while (Skip())
            {
                if (char.IsLetter(text[at])) { command = text[at++]; }
                Step(command, before);
                before = char.ToUpperInvariant(command);
                // More numbers after a move are lines
                if (command == 'M') { command = 'L'; }
                if (command == 'm') { command = 'l'; }
            }
        }

        private void Step(char command, char before)
        {
            bool relative = char.IsLower(command);
            float ox = relative ? x : 0, oy = relative ? y : 0;
            float x1, y1, x2, y2, x3, y3;
            switch (char.ToUpperInvariant(command))
            {
                case 'M':
                    x = startX = ox + Number(); y = startY = oy + Number();
                    path.StartFigure();
                    break;
                case 'L': x3 = ox + Number(); y3 = oy + Number(); Line(x3, y3); break;
                case 'H': Line(ox + Number(), y); break;
                case 'V': Line(x, oy + Number()); break;
                case 'C':
                    x1 = ox + Number(); y1 = oy + Number(); x2 = ox + Number(); y2 = oy + Number(); x3 = ox + Number(); y3 = oy + Number();
                    Curve(x1, y1, x2, y2, x3, y3);
                    break;
                case 'S':
                    x1 = before == 'C' || before == 'S' ? 2 * x - controlX : x;
                    y1 = before == 'C' || before == 'S' ? 2 * y - controlY : y;
                    x2 = ox + Number(); y2 = oy + Number(); x3 = ox + Number(); y3 = oy + Number();
                    Curve(x1, y1, x2, y2, x3, y3);
                    break;
                case 'Q':
                    x1 = ox + Number(); y1 = oy + Number(); x3 = ox + Number(); y3 = oy + Number();
                    Quadratic(x1, y1, x3, y3);
                    break;
                case 'T':
                    x1 = before == 'Q' || before == 'T' ? 2 * x - controlX : x;
                    y1 = before == 'Q' || before == 'T' ? 2 * y - controlY : y;
                    x3 = ox + Number(); y3 = oy + Number();
                    Quadratic(x1, y1, x3, y3);
                    break;
                case 'A':
                    float rx = Number(), ry = Number(), turn = Number();
                    bool large = Flag(), sweep = Flag();
                    x3 = ox + Number(); y3 = oy + Number();
                    Arc(rx, ry, turn, large, sweep, x3, y3);
                    break;
                case 'Z':
                    path.CloseFigure();
                    x = startX; y = startY;
                    break;
                default: throw new FormatException();
            }
        }

        private void Line(float toX, float toY)
        {
            path.AddLine(x, y, toX, toY);
            x = toX; y = toY;
        }

        private void Curve(float x1, float y1, float x2, float y2, float x3, float y3)
        {
            path.AddBezier(x, y, x1, y1, x2, y2, x3, y3);
            controlX = x2; controlY = y2; x = x3; y = y3;
        }

        private void Quadratic(float cx, float cy, float x3, float y3)
        {
            path.AddBezier(x, y, x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3, x3 + (cx - x3) * 2 / 3, y3 + (cy - y3) * 2 / 3, x3, y3);
            controlX = cx; controlY = cy; x = x3; y = y3;
        }

        /// <summary>An arc from its two ends (SVG 1.1, F.6.5), as curves of at most a quarter turn.</summary>
        private void Arc(double rx, double ry, double turn, bool large, bool sweep, float toX, float toY)
        {
            rx = Math.Abs(rx); ry = Math.Abs(ry);
            if (rx == 0 || ry == 0) { Line(toX, toY); return; }
            if (toX == x && toY == y) { return; }
            double cos = Math.Cos(turn * Math.PI / 180), sin = Math.Sin(turn * Math.PI / 180);
            double dx = (x - toX) / 2.0, dy = (y - toY) / 2.0;
            double px = cos * dx + sin * dy, py = cos * dy - sin * dx;
            double over = px * px / (rx * rx) + py * py / (ry * ry);
            if (over > 1) { rx *= Math.Sqrt(over); ry *= Math.Sqrt(over); }
            double under = rx * rx * py * py + ry * ry * px * px;
            double k = Math.Sqrt(Math.Max(0, (rx * rx * ry * ry - under) / under)) * (large == sweep ? -1 : 1);
            double cx1 = k * rx * py / ry, cy1 = -k * ry * px / rx;
            double cx = cos * cx1 - sin * cy1 + (x + toX) / 2.0, cy = sin * cx1 + cos * cy1 + (y + toY) / 2.0;
            double from = Math.Atan2((py - cy1) / ry, (px - cx1) / rx);
            double span = Math.Atan2((-py - cy1) / ry, (-px - cx1) / rx) - from;
            if (sweep && span < 0) { span += 2 * Math.PI; }
            if (!sweep && span > 0) { span -= 2 * Math.PI; }
            int parts = (int)Math.Ceiling(Math.Abs(span) / (Math.PI / 2) - 1e-6);
            double part = span / parts, handle = 4.0 / 3 * Math.Tan(part / 4);
            for (int i = 0; i < parts; i++)
            {
                double a = from + i * part, b = a + part;
                PointF one = On(cx, cy, rx, ry, cos, sin, Math.Cos(a) - handle * Math.Sin(a), Math.Sin(a) + handle * Math.Cos(a));
                PointF two = On(cx, cy, rx, ry, cos, sin, Math.Cos(b) + handle * Math.Sin(b), Math.Sin(b) - handle * Math.Cos(b));
                PointF end = i == parts - 1 ? new PointF(toX, toY) : On(cx, cy, rx, ry, cos, sin, Math.Cos(b), Math.Sin(b));
                Curve(one.X, one.Y, two.X, two.Y, end.X, end.Y);
            }
        }

        private static PointF On(double cx, double cy, double rx, double ry, double cos, double sin, double u, double v)
        {
            return new PointF((float)(cx + cos * rx * u - sin * ry * v), (float)(cy + sin * rx * u + cos * ry * v));
        }

        private bool Skip()
        {
            while (at < text.Length && (char.IsWhiteSpace(text[at]) || text[at] == ',')) { at++; }
            return at < text.Length;
        }

        /// <summary>The two flags of an arc may stand without a space between them and the next number.</summary>
        private bool Flag()
        {
            if (!Skip()) { throw new FormatException(); }
            return text[at++] == '1';
        }

        private float Number()
        {
            Skip();
            int start = at;
            if (at < text.Length && (text[at] == '-' || text[at] == '+')) { at++; }
            bool point = false;
            while (at < text.Length)
            {
                char c = text[at];
                if (c == '.' && !point) { point = true; }
                else if ((c == 'e' || c == 'E') && at + 1 < text.Length) { if (text[at + 1] == '-' || text[at + 1] == '+') { at++; } }
                else if (c < '0' || c > '9') { break; }
                at++;
            }
            return float.Parse(text.Substring(start, at - start), NumberStyles.Float, CultureInfo.InvariantCulture);
        }
    }
}
