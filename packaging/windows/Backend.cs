// The bundled Node.js backend, and the lines it and ArtifactAtlas.exe say to each other
// (src/ui/shell-bridge.js): the state of the menus one way, a chosen action the other.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class Backend
{
    internal delegate void StateHandler(Backend from, ShellState state);

    private readonly ManualResetEvent ready = new ManualResetEvent(false);
    private readonly Process process = new Process();
    private readonly object input = new object();
    // The interface opens only with this key, made anew for every start
    private readonly string key = NewKey();
    internal string Url;

    /// <summary>The address the app's own window opens.</summary>
    internal string PageUrl { get { return Url + "/?token=" + key; } }

    private static string NewKey()
    {
        byte[] bytes = new byte[32];
        using (RandomNumberGenerator random = RandomNumberGenerator.Create()) { random.GetBytes(bytes); }
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }

    internal Backend(string node, string cli, string dataDir, StateHandler onState)
    {
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = node;
        // The backend stops by itself when this program is gone (--parent-pid, --watch-stdin)
        // Scans have no file limit: room for a few million listed files
        info.Arguments = "--max-old-space-size=8192 " + Quote(cli) + " serve --port 0 --data-dir " + Quote(dataDir)
            + " --parent-pid " + Process.GetCurrentProcess().Id + " --watch-stdin";
        info.WorkingDirectory = Path.GetDirectoryName(node);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.EnvironmentVariables["ATLAS_WINDOWS_SHELL"] = "1";
        info.EnvironmentVariables["ATLAS_API_TOKEN"] = key;
        process.StartInfo = info;
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (e.Data == null)
            {
                ready.Set(); // it ended; waiting longer would not help
                return;
            }
            if (e.Data.StartsWith("ATLAS_SERVER_READY:", StringComparison.Ordinal))
            {
                Match match = Regex.Match(e.Data, "\"url\":\"(http://127\\.0\\.0\\.1:\\d+)\"");
                if (match.Success)
                {
                    Url = match.Groups[1].Value;
                    ready.Set();
                }
            }
            else if (onState != null && e.Data.StartsWith(ShellState.Prefix, StringComparison.Ordinal))
            {
                ShellState state = ShellState.Parse(e.Data);
                if (state != null) { onState(this, state); }
            }
        };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { };
        process.Start();
        // Both streams are read for as long as the backend runs so it never blocks on output
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    internal bool HasExited
    {
        get { try { return process.HasExited; } catch (InvalidOperationException) { return true; } }
    }

    internal bool WaitUntilReady()
    {
        return ready.WaitOne(TimeSpan.FromSeconds(45)) && Url != null;
    }

    internal void Send(ShellAction action)
    {
        // Plain ASCII bytes: the console's code page never gets to change a name
        byte[] line = Encoding.ASCII.GetBytes(action.ToLine() + "\n");
        lock (input)
        {
            try
            {
                process.StandardInput.BaseStream.Write(line, 0, line.Length);
                process.StandardInput.BaseStream.Flush();
            }
            catch (IOException) { }
            catch (InvalidOperationException) { }
        }
    }

    internal bool IsHealthy()
    {
        try
        {
            using (WebClient client = new WebClient())
            {
                client.Proxy = null;
                return client.DownloadString(Url + "/api/health").Contains("\"ready\"");
            }
        }
        catch (Exception) { return false; }
    }

    /// <summary>Lets it finish the file in hand and close its records, for a moment, then ends it.</summary>
    internal void Stop()
    {
        lock (input)
        {
            try { process.StandardInput.Close(); } catch (Exception) { }
        }
        try
        {
            if (!process.WaitForExit(1500)) { process.Kill(); process.WaitForExit(3000); }
        }
        catch (Exception) { }
    }

    internal static string Quote(string value)
    {
        return "\"" + value.TrimEnd('\\') + "\"";
    }
}

/// <summary>
/// Works for the summary while no window is open, without a port: `check` scans its apps once more,
/// writes their new numbers and ends by itself (src/monitoring/background-check.js); `live` says
/// which of them is at work now until it is stopped (src/monitoring/live-activity.js).
/// </summary>
internal sealed class SummaryWork
{
    internal delegate void DoneHandler(SummaryWork from);
    private readonly Process process = new Process();

    internal SummaryWork(string command, string node, string cli, string dataDir, DoneHandler onDone)
    {
        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = node;
        info.Arguments = "--max-old-space-size=" + (command == "check" ? 8192 : 512) + " " + Backend.Quote(cli) + " " + command + " --data-dir " + Backend.Quote(dataDir)
            + " --parent-pid " + Process.GetCurrentProcess().Id + " --watch-stdin";
        info.WorkingDirectory = Path.GetDirectoryName(node);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        process.StartInfo = info;
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { };
        process.EnableRaisingEvents = true;
        process.Exited += delegate { onDone(this); };
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    /// <summary>It ends within a moment; a check keeps nothing of the scan it was in.</summary>
    internal void Stop()
    {
        try { process.StandardInput.Close(); } catch (Exception) { }
    }
}

/// <summary>What the menus have to offer, as the backend says it: names and yes or no, nothing else.</summary>
internal sealed class ShellState
{
    internal const string Prefix = "ATLAS_SHELL:";
    internal List<string> Recent = new List<string>();
    internal string Scanning;
    internal string Update;
    internal bool MenuBar;
    internal bool Closing;

    internal static ShellState Parse(string line)
    {
        try
        {
            Dictionary<string, object> raw = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line.Substring(Prefix.Length));
            ShellState state = new ShellState();
            object[] names = Json.List(raw, "recent");
            for (int i = 0; i < names.Length && i < 3; i++)
            {
                string name = names[i] as string;
                if (!string.IsNullOrEmpty(name)) { state.Recent.Add(name); }
            }
            state.Scanning = Json.Text(raw, "scanning");
            state.Update = Json.Text(raw, "update");
            state.MenuBar = Json.Yes(raw, "menuBar");
            state.Closing = Json.Yes(raw, "closing");
            return state;
        }
        catch (Exception) { return null; }
    }
}

/// <summary>Something chosen in a menu; the window does it. The backend knows the same few names.</summary>
internal sealed class ShellAction
{
    private static readonly string[] Known = new string[] { "scan", "scan-app", "new-files", "wrapped", "quarantine", "settings", "update" };
    internal readonly string Action;
    internal readonly string Name;
    /// <summary>Which of several apps of that name; 0 when there is only one.</summary>
    internal readonly long Twin;

    internal ShellAction(string action, string name) : this(action, name, 0) { }

    internal ShellAction(string action, string name, long twin)
    {
        Twin = twin;
        Action = action;
        Name = name ?? "";
    }

    /// <summary>From "--open=quarantine", or "--open=scan-app --name=Claude%20Code"; null for a plain start.</summary>
    internal static ShellAction FromArguments(string[] args)
    {
        string action = null;
        string name = "";
        foreach (string arg in args)
        {
            if (arg.StartsWith("--open=", StringComparison.Ordinal)) { action = arg.Substring(7); }
            if (arg.StartsWith("--name=", StringComparison.Ordinal))
            {
                try { name = Uri.UnescapeDataString(arg.Substring(7)); } catch (Exception) { }
            }
        }
        return Array.IndexOf(Known, action) >= 0 ? new ShellAction(action, name) : null;
    }

    internal string ToArguments()
    {
        return "--open=" + Action + (Name.Length > 0 ? " --name=" + Uri.EscapeDataString(Name) : "");
    }

    internal string ToLine()
    {
        StringBuilder json = new StringBuilder("ATLAS_SHELL_ACTION:{\"action\":\"" + Action + "\",\"name\":\"");
        foreach (char c in Name)
        {
            if (c < 32 || c > 126 || c == '"' || c == '\\') { json.Append("\\u" + ((int)c).ToString("x4")); }
            else { json.Append(c); }
        }
        json.Append("\"");
        if (Twin > 0) { json.Append(",\"twin\":").Append(Twin.ToString(System.Globalization.CultureInfo.InvariantCulture)); }
        return json.Append("}").ToString();
    }

    private static string FileIn(string dataDir)
    {
        return Path.Combine(dataDir, "shell-action.txt");
    }

    /// <summary>Left by a second start for the copy that is running, which takes it at once.</summary>
    internal void Leave(string dataDir)
    {
        try { File.WriteAllText(FileIn(dataDir), ToArguments()); } catch (Exception) { }
    }

    internal static ShellAction Take(string dataDir)
    {
        string file = FileIn(dataDir);
        try
        {
            if (!File.Exists(file)) { return null; }
            string text = File.ReadAllText(file);
            File.Delete(file);
            return FromArguments(text.Split(' '));
        }
        catch (Exception) { return null; }
    }

    internal static List<Taskbar.Item> JumpList(ShellState state)
    {
        List<Taskbar.Item> items = new List<Taskbar.Item>();
        foreach (string name in state.Recent)
        {
            items.Add(new Taskbar.Item("Scan " + name + " again", new ShellAction("scan-app", name).ToArguments(), "Scan it again and see what changed"));
        }
        items.Add(new Taskbar.Item("Scan an app", "--open=scan", "Choose an app to see what it left behind"));
        items.Add(null);
        items.Add(new Taskbar.Item("Wrapped", "--open=wrapped", "How the work with an app went"));
        items.Add(new Taskbar.Item("Quarantine", "--open=quarantine", "Removed files, which can be put back"));
        items.Add(null);
        string newer = UpdateMark.Newer(state.Update, UpdateMark.Running());
        items.Add(newer == null
            ? new Taskbar.Item("Check for updates", "--open=update", "Look for a new version")
            : new Taskbar.Item("Update to " + newer, "--open=update", "Shows the new version in the window, which asks first"));
        items.Add(new Taskbar.Item("Settings", "--open=settings", "Settings of Artifact Atlas"));
        return items;
    }
}

internal static class Json
{
    internal static string Text(Dictionary<string, object> from, string key)
    {
        object value;
        return from != null && from.TryGetValue(key, out value) ? value as string : null;
    }

    internal static bool Yes(Dictionary<string, object> from, string key)
    {
        object value;
        return from != null && from.TryGetValue(key, out value) && value is bool && (bool)value;
    }

    /// <summary>A number, or null when there is none.</summary>
    internal static long? Number(Dictionary<string, object> from, string key)
    {
        object value;
        if (from == null || !from.TryGetValue(key, out value) || value == null || value is string || value is bool) { return null; }
        try { return Convert.ToInt64(value); } catch (Exception) { return null; }
    }

    internal static object[] List(Dictionary<string, object> from, string key)
    {
        object value;
        if (from == null || !from.TryGetValue(key, out value)) { return new object[0]; }
        System.Collections.ArrayList list = value as System.Collections.ArrayList;
        return list != null ? list.ToArray() : (value as object[]) ?? new object[0];
    }

    internal static Dictionary<string, object> Object(Dictionary<string, object> from, string key)
    {
        object value;
        return from != null && from.TryGetValue(key, out value) ? value as Dictionary<string, object> : null;
    }
}
