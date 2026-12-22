// The app's place in the Windows taskbar.
//
// The window is a browser's (Edge or Chrome in app mode), so Windows would show it as that
// browser, pin that browser and offer that browser's list. This gives the window the app's own
// identity, name, icon and start command, and gives the app a list of its own (the jump list,
// on a right click), whose items start ArtifactAtlas.exe with one of the known actions.
//
// Only documented shell interfaces are used, and only on windows of the process this app started.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Taskbar
{
    // Never change it: pinned items and the installer's shortcut are tied to it
    public const string AppId = "ArtifactAtlas.Desktop";

    /// <summary>The visible top-level browser windows of a process.</summary>
    public static List<IntPtr> WindowsOf(int processId)
    {
        List<IntPtr> found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr l)
        {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != (uint)processId || !IsWindowVisible(hwnd)) { return true; }
            StringBuilder name = new StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            if (name.ToString().StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)) { found.Add(hwnd); }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    /// <summary>The identity a window has in the taskbar, or an empty string.</summary>
    public static string IdOf(IntPtr hwnd)
    {
        IPropertyStore store = StoreOf(hwnd);
        if (store == null) { return ""; }
        try { return Read(store, Keys.Id); }
        finally { Marshal.ReleaseComObject(store); }
    }

    /// <summary>Makes a window the app's own in the taskbar. True once it is.</summary>
    public static bool Claim(IntPtr hwnd, string exePath, string appName, IntPtr smallIcon, IntPtr bigIcon)
    {
        IPropertyStore store = StoreOf(hwnd);
        if (store == null) { return false; }
        try
        {
            if (Read(store, Keys.Id) != AppId)
            {
                // The start command and its name count only together, and before the identity is read
                Write(store, Keys.RelaunchCommand, "\"" + exePath + "\"");
                Write(store, Keys.RelaunchName, appName);
                Write(store, Keys.RelaunchIcon, exePath + ",0");
                Write(store, Keys.Id, AppId);
                store.Commit();
            }
        }
        finally { Marshal.ReleaseComObject(store); }
        SetIcon(hwnd, 0, smallIcon);
        SetIcon(hwnd, 1, bigIcon);
        return true;
    }

    private static void SetIcon(IntPtr hwnd, int which, IntPtr icon)
    {
        if (icon == IntPtr.Zero) { return; }
        IntPtr now;
        // Never waits long for a window that is busy
        if (SendMessageTimeout(hwnd, 0x007F, new IntPtr(which), IntPtr.Zero, 0x0002, 200, out now) == IntPtr.Zero || now == icon) { return; }
        SendMessageTimeout(hwnd, 0x0080, new IntPtr(which), icon, 0x0002, 200, out now);
    }

    /// <summary>
    /// Lays a small icon over the window's button, or takes it away when there is none. The taskbar
    /// copies the icon. It forgets it when it makes the button again and the browser may put its
    /// own there, so the caller says it again now and then.
    /// </summary>
    public static void SetOverlay(IntPtr hwnd, IntPtr icon, string spoken)
    {
        ITaskbarList3 list = (ITaskbarList3)new TaskbarList();
        try
        {
            list.HrInit();
            list.SetOverlayIcon(hwnd, icon, spoken);
        }
        finally { Marshal.ReleaseComObject(list); }
    }

    /// <summary>A program's own icon in the two sizes this screen uses.</summary>
    public static void IconsOf(string exePath, out System.Drawing.Icon small, out System.Drawing.Icon big)
    {
        IntPtr[] bigs = new IntPtr[1], smalls = new IntPtr[1];
        ExtractIconEx(exePath, 0, bigs, smalls, 1);
        if (bigs[0] == IntPtr.Zero || smalls[0] == IntPtr.Zero) { throw new InvalidOperationException(); }
        big = System.Drawing.Icon.FromHandle(bigs[0]);
        small = System.Drawing.Icon.FromHandle(smalls[0]);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern uint ExtractIconEx(string file, int index, IntPtr[] big, IntPtr[] small, uint count);

    public static void BringToFront(IntPtr hwnd)
    {
        if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); }
        SetForegroundWindow(hwnd);
    }

    public sealed class Item
    {
        public string Title;
        public string Arguments;
        public string Description;
        public Item(string title, string arguments, string description)
        {
            Title = title; Arguments = arguments; Description = description;
        }
    }

    /// <summary>Replaces the app's jump list. A null item is a separator.</summary>
    public static void SetJumpList(string exePath, IList<Item> items)
    {
        ICustomDestinationList list = (ICustomDestinationList)new DestinationList();
        try
        {
            list.SetAppID(AppId);
            uint slots;
            object removed;
            Guid arrayId = typeof(IObjectArray).GUID;
            list.BeginList(out slots, ref arrayId, out removed);
            IObjectCollection tasks = (IObjectCollection)new EnumerableObjectCollection();
            foreach (Item item in items) { tasks.AddObject(MakeLink(exePath, item)); }
            list.AddUserTasks((IObjectArray)tasks);
            list.CommitList();
        }
        finally { Marshal.ReleaseComObject(list); }
    }

    public static void RemoveJumpList()
    {
        ICustomDestinationList list = (ICustomDestinationList)new DestinationList();
        try { list.DeleteList(AppId); }
        finally { Marshal.ReleaseComObject(list); }
    }

    private static object MakeLink(string exePath, Item item)
    {
        IShellLink link = (IShellLink)new ShellLink();
        IPropertyStore store = (IPropertyStore)link;
        if (item == null)
        {
            PropVariant yes = new PropVariant();
            yes.Type = 11; // VT_BOOL
            yes.Value = new IntPtr(0xFFFF);
            PropertyKey separator = Keys.Separator;
            store.SetValue(ref separator, ref yes);
        }
        else
        {
            link.SetPath(exePath);
            link.SetArguments(item.Arguments);
            link.SetDescription(item.Description);
            link.SetIconLocation(exePath, 0);
            Write(store, Keys.Title, item.Title);
        }
        store.Commit();
        return link;
    }

    private static IPropertyStore StoreOf(IntPtr hwnd)
    {
        Guid id = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        return SHGetPropertyStoreForWindow(hwnd, ref id, out store) == 0 ? store : null;
    }

    private static string Read(IPropertyStore store, PropertyKey key)
    {
        PropVariant value;
        store.GetValue(ref key, out value);
        try { return value.Type == 31 ? (Marshal.PtrToStringUni(value.Value) ?? "") : ""; }
        finally { PropVariantClear(ref value); }
    }

    private static void Write(IPropertyStore store, PropertyKey key, string text)
    {
        PropVariant value = new PropVariant();
        value.Type = 31; // VT_LPWSTR
        value.Value = Marshal.StringToCoTaskMemUni(text);
        try { store.SetValue(ref key, ref value); }
        finally { PropVariantClear(ref value); }
    }

    private static class Keys
    {
        private static readonly Guid Model = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        public static readonly PropertyKey RelaunchCommand = new PropertyKey(Model, 2);
        public static readonly PropertyKey RelaunchIcon = new PropertyKey(Model, 3);
        public static readonly PropertyKey RelaunchName = new PropertyKey(Model, 4);
        public static readonly PropertyKey Id = new PropertyKey(Model, 5);
        public static readonly PropertyKey Separator = new PropertyKey(Model, 6);
        public static readonly PropertyKey Title = new PropertyKey(new Guid("F29F85E0-4FF9-1068-AB91-08002B27B3D9"), 2);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid Format;
        public uint Id;
        public PropertyKey(Guid format, uint id) { Format = format; Id = id; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariant
    {
        public ushort Type;
        public ushort Reserved1;
        public ushort Reserved2;
        public ushort Reserved3;
        public IntPtr Value;
        public IntPtr Value2;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }

    [ComImport, Guid("92CA9DCD-5622-4BBA-A805-5E9F541BD8C9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IObjectArray
    {
        void GetCount(out uint count);
        void GetAt(uint index, ref Guid id, [MarshalAs(UnmanagedType.Interface)] out object value);
    }

    [ComImport, Guid("5632B1A4-E38A-400A-928A-D4CD63230295"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IObjectCollection
    {
        void GetCount(out uint count);
        void GetAt(uint index, ref Guid id, [MarshalAs(UnmanagedType.Interface)] out object value);
        void AddObject([MarshalAs(UnmanagedType.Interface)] object value);
        void AddFromArray(IObjectArray source);
        void RemoveObjectAt(uint index);
        void Clear();
    }

    [ComImport, Guid("6332DEBF-87B5-4670-90C0-5E57B408A49E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ICustomDestinationList
    {
        void SetAppID([MarshalAs(UnmanagedType.LPWStr)] string appId);
        void BeginList(out uint minSlots, ref Guid id, [MarshalAs(UnmanagedType.Interface)] out object removed);
        void AppendCategory([MarshalAs(UnmanagedType.LPWStr)] string name, IObjectArray items);
        void AppendKnownCategory(int category);
        void AddUserTasks(IObjectArray items);
        void CommitList();
        void GetRemovedDestinations(ref Guid id, [MarshalAs(UnmanagedType.Interface)] out object removed);
        void DeleteList([MarshalAs(UnmanagedType.LPWStr)] string appId);
        void AbortList();
    }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLink
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr list);
        void SetIDList(IntPtr list);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out ushort key);
        void SetHotkey(ushort key);
        void GetShowCmd(out int show);
        void SetShowCmd(int show);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    // The methods before SetOverlayIcon only keep its place in the interface; they are not called
    [ComImport, Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList3
    {
        void HrInit();
        void AddTab(IntPtr hwnd);
        void DeleteTab(IntPtr hwnd);
        void ActivateTab(IntPtr hwnd);
        void SetActiveAlt(IntPtr hwnd);
        void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
        void SetProgressValue(IntPtr hwnd, ulong completed, ulong total);
        void SetProgressState(IntPtr hwnd, int state);
        void RegisterTab(IntPtr tab, IntPtr window);
        void UnregisterTab(IntPtr tab);
        void SetTabOrder(IntPtr tab, IntPtr before);
        void SetTabActive(IntPtr tab, IntPtr window, uint reserved);
        void ThumbBarAddButtons(IntPtr hwnd, uint count, IntPtr buttons);
        void ThumbBarUpdateButtons(IntPtr hwnd, uint count, IntPtr buttons);
        void ThumbBarSetImageList(IntPtr hwnd, IntPtr images);
        void SetOverlayIcon(IntPtr hwnd, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string description);
    }

    [ComImport, Guid("56FDF344-FD6D-11D0-958A-006097C9A090")]
    private class TaskbarList { }

    [ComImport, Guid("77F10CF0-3DB5-4966-B520-B7C54FD35ED6")]
    private class DestinationList { }

    [ComImport, Guid("2D3468C1-36A7-43B6-AC24-D3F02FD9607A")]
    private class EnumerableObjectCollection { }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink { }

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr l);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr l);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid id, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PropVariant value);
}
