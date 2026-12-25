// Artifact Atlas for Windows: the program the user starts.
//
// It starts the bundled Node.js backend on a loopback port, shows the interface in a
// window of its own (Microsoft Edge or Chrome in app mode, with a separate profile kept in
// the app's data folder), and stops the backend when that window is closed. With the
// notification area summary on (Settings), it stays there after the window is closed, with
// the backend stopped; the summary's numbers are then looked at again only when the user presses
// Refresh there, or as often as they chose in Settings. It never starts any program other than the bundled runtime and the
// browser.
//
// Written for the C# compiler that ships with Windows (.NET Framework 4), so it avoids
// newer language features.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Launcher
{
    internal const string AppName = "Artifact Atlas";
    private const string SignalName = "Local\\ArtifactAtlasShell";

    [STAThread]
    private static int Main(string[] args)
    {
        bool smokeTest = Array.IndexOf(args, "--smoke-test") >= 0;
        if (Array.IndexOf(args, "--forget-menus") >= 0)
        {
            // Run by the uninstaller: the taskbar's list names the apps scanned last
            try { Taskbar.RemoveJumpList(); } catch (Exception) { }
            return 0;
        }
        try { SetProcessDPIAware(); } catch (Exception) { }
        try { SetCurrentProcessExplicitAppUserModelID(Taskbar.AppId); } catch (Exception) { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(baseDir, "runtime", "node.exe");
        string cli = Path.Combine(baseDir, "app", "src", "cli.js");
        if (!File.Exists(node) || !File.Exists(cli))
        {
            return Fail("Some files are missing. Extract the whole ZIP file, then start ArtifactAtlas.exe from the extracted folder.", smokeTest, 2);
        }

        if (smokeTest) { return SmokeTest(node, cli); }

        string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ArtifactAtlas");
        Directory.CreateDirectory(dataDir);
        ShellAction action = ShellAction.FromArguments(args);

        bool isFirstInstance;
        Mutex mutex = new Mutex(true, "Local\\ArtifactAtlasDesktop", out isFirstInstance);
        try
        {
            if (!isFirstInstance)
            {
                // Already running: that copy shows its window and does what was asked
                return Hand(action, dataDir) ? 0 : Fail(AppName + " is already running.", false, 0);
            }
            using (EventWaitHandle signal = new EventWaitHandle(false, EventResetMode.AutoReset, SignalName))
            using (DesktopApp app = new DesktopApp(node, cli, dataDir, signal))
            {
                app.Start(action);
                Application.Run(app);
                return app.ExitCode;
            }
        }
        finally
        {
            if (isFirstInstance) { mutex.ReleaseMutex(); }
            mutex.Dispose();
        }
    }

    private static bool Hand(ShellAction action, string dataDir)
    {
        // The copy that has just been started may take a moment to listen
        for (int i = 0; i < 50; i++)
        {
            try
            {
                using (EventWaitHandle signal = EventWaitHandle.OpenExisting(SignalName))
                {
                    if (action != null) { action.Leave(dataDir); }
                    // This start came from the user, so the other copy may come to the front
                    AllowSetForegroundWindow(-1);
                    signal.Set();
                    return true;
                }
            }
            catch (WaitHandleCannotBeOpenedException) { Thread.Sleep(100); }
            catch (UnauthorizedAccessException) { return false; }
        }
        return false;
    }

    private static int SmokeTest(string node, string cli)
    {
        string dataDir = Path.Combine(Path.GetTempPath(), "ArtifactAtlasSmoke-" + Process.GetCurrentProcess().Id);
        Directory.CreateDirectory(dataDir);
        Backend backend = new Backend(node, cli, dataDir, null);
        try
        {
            if (!backend.WaitUntilReady()) { return 3; }
            return backend.IsHealthy() ? 0 : 4;
        }
        finally
        {
            backend.Stop();
            try { Directory.Delete(dataDir, true); } catch (Exception) { }
        }
    }

    private static int Fail(string message, bool quiet, int code)
    {
        if (!quiet)
        {
            MessageBox.Show(message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        return code;
    }

    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SetCurrentProcessExplicitAppUserModelID(string appId);
}

/// <summary>The running app: its backend, its window, the taskbar and the notification area.</summary>
internal sealed class DesktopApp : ApplicationContext, ITrayOwner
{
    private readonly string node;
    private readonly string cli;
    private readonly string dataDir;
    private readonly string urlFile;
    private readonly Control ui = new Control();
    private readonly System.Windows.Forms.Timer taskbarTimer = new System.Windows.Forms.Timer();
    private readonly RegisteredWaitHandle signalWait;
    private readonly Icon smallIcon;
    private readonly Icon bigIcon;
    private readonly string exePath = Application.ExecutablePath;

    private Backend backend;
    private Process window;
    private DateTime windowOpenedAt;
    private DateTime taskbarFastUntil;
    private ShellState state = new ShellState();
    private string jumpListShown;
    private Icon updateDot;
    private bool dotShown;
    private Tray tray;
    private readonly System.Windows.Forms.Timer checkTimer = new System.Windows.Forms.Timer();
    private SummaryWork check;
    private SummaryWork live;
    private int liveStarts;
    private DateTime checkStartedAt;
    private bool starting;
    private bool quitting;
    internal int ExitCode;

    internal DesktopApp(string node, string cli, string dataDir, EventWaitHandle signal)
    {
        this.node = node;
        this.cli = cli;
        this.dataDir = dataDir;
        urlFile = Path.Combine(dataDir, "window-url.txt");
        IntPtr handle = ui.Handle; // creates it on this thread, so other threads can post to it
        try
        {
            Taskbar.IconsOf(exePath, out smallIcon, out bigIcon);
        }
        catch (Exception) { smallIcon = bigIcon = SystemIcons.Application; }
        ShellAction.Take(dataDir); // one left by a start that never got through
        signalWait = ThreadPool.RegisterWaitForSingleObject(signal, delegate { Post(OnSignal); }, null, Timeout.Infinite, false);
        taskbarTimer.Tick += delegate { ClaimWindows(); };
        checkTimer.Interval = 60000;
        checkTimer.Tick += delegate { CheckIfDue(); StartLive(); };
        checkTimer.Start();
    }

    private void Post(MethodInvoker work)
    {
        try { ui.BeginInvoke(work); } catch (InvalidOperationException) { }
    }

    /// <summary>Another start of the app: from the Start Menu, a pinned icon or the jump list.</summary>
    private void OnSignal()
    {
        Start(ShellAction.Take(dataDir));
    }

    /// <summary>Shows the window, opening it if there is none, and does what was asked in it.</summary>
    public void Start(ShellAction action)
    {
        if (quitting) { return; }
        if (backend != null && !starting && !backend.HasExited)
        {
            if (action != null) { backend.Send(action); }
            ShowWindow();
            return;
        }
        if (starting)
        {
            if (action != null) { backend.Send(action); }
            return;
        }
        // The window scans for itself
        StopCheck();
        starting = true;
        Backend started;
        try { started = new Backend(node, cli, dataDir, OnState); }
        catch (Exception error)
        {
            Failed(error.Message);
            return;
        }
        backend = started;
        if (action != null) { backend.Send(action); }
        ThreadPool.QueueUserWorkItem(delegate
        {
            bool ready = started.WaitUntilReady();
            Post(delegate { OnBackendReady(started, ready); });
        });
    }

    private void OnBackendReady(Backend started, bool ready)
    {
        starting = false;
        if (quitting || started != backend) { return; }
        if (!ready)
        {
            Failed(null);
            return;
        }
        File.WriteAllText(urlFile, backend.Url);
        OpenWindow();
    }

    private void Failed(string detail)
    {
        starting = false;
        ExitCode = 3;
        MessageBox.Show(Launcher.AppName + " could not start its local service." + (detail == null ? "" : "\n\n" + detail),
            Launcher.AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        Quit();
    }

    private void OpenWindow()
    {
        windowOpenedAt = DateTime.UtcNow;
        window = Browser.Open(backend.PageUrl, dataDir);
        if (window == null)
        {
            OpenInBrowser();
            return;
        }
        Process opened = window;
        opened.EnableRaisingEvents = true;
        opened.Exited += delegate { Post(delegate { OnWindowClosed(opened); }); };
        taskbarFastUntil = DateTime.UtcNow.AddSeconds(20);
        taskbarTimer.Interval = 400;
        taskbarTimer.Start();
    }

    private void OnWindowClosed(Process closed)
    {
        if (closed != window) { return; }
        window = null;
        taskbarTimer.Stop();
        if (quitting) { return; }
        // It handed the page to a browser that was already open
        if ((DateTime.UtcNow - windowOpenedAt).TotalSeconds < 4 && !state.Closing)
        {
            OpenInBrowser();
            return;
        }
        WindowGone();
    }

    /// <summary>No window to wait for: the service runs until the user says they are done.</summary>
    private void OpenInBrowser()
    {
        MessageBox.Show(
            Launcher.AppName + " is open in your browser.\n\nClose this message when you are done to quit " + Launcher.AppName + ".",
            Launcher.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
        if (!quitting) { WindowGone(); }
    }

    private void WindowGone()
    {
        // An update replaces this program next, so it always quits
        if (tray == null || state.Closing)
        {
            Quit();
            return;
        }
        // Only the summary stays: nothing is deleted meanwhile, and nothing scanned unless the
        // user asks for it there or chose a time for it
        StopBackend();
        liveStarts = 0;
        StartLive();
    }

    /// <summary>Only while no window is open: the window has buttons of its own.</summary>
    public bool CanRefresh { get { return backend == null && !starting && !quitting; } }
    public bool IsRefreshing { get { return check != null; } }

    public void RefreshNumbers()
    {
        if (!CanRefresh || check != null || tray == null) { return; }
        checkStartedAt = DateTime.UtcNow;
        try { check = new SummaryWork("check", node, cli, dataDir, delegate(SummaryWork from) { Post(delegate { OnChecked(from); }); }); }
        catch (Exception) { check = null; } // the summary keeps its numbers
    }

    private void CheckIfDue()
    {
        if (!CanRefresh || check != null || tray == null) { return; }
        MenuSummary summary = MenuSummary.Load(dataDir);
        if (summary != null && summary.IsCheckDue(checkStartedAt, DateTime.UtcNow)) { RefreshNumbers(); }
    }

    /// <summary>Says which app is at work, while the user has that on. One that cannot be kept running is not started for ever.</summary>
    private void StartLive()
    {
        if (!CanRefresh || live != null || tray == null || liveStarts >= 5) { return; }
        MenuSummary summary = MenuSummary.Load(dataDir);
        if (summary == null || !summary.Live) { return; }
        liveStarts++;
        try { live = new SummaryWork("live", node, cli, dataDir, delegate(SummaryWork from) { Post(delegate { if (from == live) { live = null; } }); }); }
        catch (Exception) { live = null; }
    }

    private void OnChecked(SummaryWork from)
    {
        if (from != check) { return; }
        check = null;
        if (tray != null) { tray.NumbersChanged(); }
    }

    private void StopCheck()
    {
        SummaryWork running = check, looking = live;
        check = live = null;
        if (running != null) { running.Stop(); }
        if (looking != null) { looking.Stop(); }
    }

    private void ShowWindow()
    {
        if (window == null || window.HasExited)
        {
            // Shown in the default browser: a page there again
            try { Process.Start(backend.PageUrl); } catch (Exception) { }
            return;
        }
        foreach (IntPtr hwnd in Taskbar.WindowsOf(window.Id))
        {
            Taskbar.BringToFront(hwnd);
            return;
        }
    }

    /// <summary>The browser's window becomes the app's own in the taskbar, and stays it.</summary>
    private void ClaimWindows()
    {
        if (window == null || window.HasExited) { return; }
        try
        {
            foreach (IntPtr hwnd in Taskbar.WindowsOf(window.Id))
            {
                Taskbar.Claim(hwnd, exePath, Launcher.AppName, smallIcon.Handle, bigIcon.Handle);
            }
        }
        catch (Exception) { } // the window works without it; tried again at the next tick
        MarkButton();
        // Quick while the browser is still setting its window up, then only now and then
        if (taskbarTimer.Interval < 3000 && DateTime.UtcNow > taskbarFastUntil) { taskbarTimer.Interval = 3000; }
    }

    /// <summary>A dot on the window's taskbar button while a newer version is known.</summary>
    private void MarkButton()
    {
        if (window == null || window.HasExited) { return; }
        bool wanted = UpdateMark.Newer(state.Update, UpdateMark.Running()) != null;
        if (!wanted && !dotShown) { return; }
        try
        {
            if (updateDot == null) { updateDot = UpdateMark.IconOf(UpdateMark.Alone(SystemInformation.SmallIconSize.Width)); }
            foreach (IntPtr hwnd in Taskbar.WindowsOf(window.Id))
            {
                Taskbar.SetOverlay(hwnd, wanted ? updateDot.Handle : IntPtr.Zero, wanted ? UpdateMark.Label : null);
            }
            dotShown = wanted;
        }
        catch (Exception) { } // the button stays as it was; the window itself says it too
    }

    private void OnState(Backend from, ShellState next)
    {
        Post(delegate
        {
            if (quitting || from != backend) { return; }
            state = next;
            UpdateJumpList();
            MarkButton();
            if (state.MenuBar && tray == null) { tray = new Tray(this, dataDir, Path.Combine(Path.GetDirectoryName(cli), "ui", "public", "logos"), smallIcon); }
            if (!state.MenuBar && tray != null)
            {
                tray.Dispose();
                tray = null;
            }
            if (tray != null) { tray.Show(state); }
        });
    }

    private void UpdateJumpList()
    {
        string key = string.Join("\n", state.Recent.ToArray()) + "\n" + state.Update;
        if (key == jumpListShown) { return; }
        try
        {
            Taskbar.SetJumpList(exePath, ShellAction.JumpList(state));
            jumpListShown = key;
        }
        catch (Exception) { } // the taskbar keeps the list it had
    }

    private void StopBackend()
    {
        Backend old = backend;
        backend = null;
        state.Scanning = null; // a scan ends with the service
        try { File.Delete(urlFile); } catch (Exception) { }
        if (old != null) { old.Stop(); }
    }

    public void Quit()
    {
        if (quitting) { return; }
        quitting = true;
        StopCheck();
        if (tray != null) { tray.Dispose(); tray = null; }
        // Closing the window from here, when the user quits from the notification area
        if (window != null && !window.HasExited)
        {
            try { window.CloseMainWindow(); } catch (Exception) { }
        }
        StopBackend();
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            signalWait.Unregister(null);
            taskbarTimer.Dispose();
            checkTimer.Dispose();
            StopCheck();
            if (tray != null) { tray.Dispose(); }
            if (updateDot != null) { UpdateMark.Free(updateDot); }
            StopBackend();
            ui.Dispose();
        }
        base.Dispose(disposing);
    }
}

/// <summary>Opens the interface in a window of its own.</summary>
internal static class Browser
{
    /// <summary>The browser process to wait for, or null when the default browser got the page.</summary>
    internal static Process Open(string url, string dataDir)
    {
        string browser = FindAppModeBrowser();
        if (browser != null)
        {
            try
            {
                ProcessStartInfo info = new ProcessStartInfo();
                info.FileName = browser;
                info.Arguments = "--app=" + url
                    + " --user-data-dir=" + Backend.Quote(Path.Combine(dataDir, "window"))
                    + " --no-first-run --no-default-browser-check --disable-background-mode"
                    + " --window-size=1360,880";
                info.UseShellExecute = false;
                return Process.Start(info);
            }
            catch (Exception) { }
        }
        try { Process.Start(url); } catch (Exception) { }
        return null;
    }

    private static string FindAppModeBrowser()
    {
        string[] roots = new string[]
        {
            Environment.GetEnvironmentVariable("ProgramFiles(x86)"),
            Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        string[] browsers = new string[]
        {
            "Microsoft\\Edge\\Application\\msedge.exe",
            "Google\\Chrome\\Application\\chrome.exe"
        };
        foreach (string browser in browsers)
        {
            foreach (string root in roots)
            {
                if (string.IsNullOrEmpty(root)) { continue; }
                string candidate = Path.Combine(root, browser);
                if (File.Exists(candidate)) { return candidate; }
            }
        }
        return null;
    }
}
