Artifact Atlas for Windows
==========================

Start
  Installed with ArtifactAtlas-Windows-Setup.exe: start Artifact Atlas from the Start Menu.
  The installer puts it in %LOCALAPPDATA%\Programs\ArtifactAtlas for your account only and
  needs no administrator rights. Remove it in Settings > Apps > Installed apps.

  From the ZIP: double-click ArtifactAtlas.exe. Keep it in this folder: it needs the
  "runtime" and "app" folders next to it. You can move the whole folder anywhere and make a
  shortcut to ArtifactAtlas.exe. Nothing is installed.

First start
  If Windows shows "Windows protected your PC", choose "More info", then "Run anyway".
  You can compare the download's SHA-256 with the one published on the release page first.

What it does
  Artifact Atlas shows what an application left on this PC (caches, logs, models, session
  files), which AI session created each file, and lets you move files to a Quarantine
  folder that you can restore from. Applications are read, never started. Nothing about
  you or your files leaves this PC; the only network use is the check for a new version,
  which you can turn off in Settings.

Window
  The interface opens in a window of its own using Microsoft Edge (or Chrome), with a
  separate profile kept in the app's data folder. Closing the window quits Artifact Atlas.
  Right-click its taskbar icon to scan an app again or open Wrapped, the Quarantine or
  Settings.

Summary beside the clock
  Off until you turn it on in Settings > General. Click the icon to see what can be removed
  and each app's size at your last scans; click an app there to see what takes its space and
  to scan it again. With it on, the icon stays when you close the window; choose Quit there
  to quit. While the window is closed, Refresh scans the apps in the list again and shows how
  many files are new. Settings > General can do that by itself every few hours. It removes
  nothing. Turn on "Show which app is at work now" there to see in the list which app is
  writing its session records and how many files it has written in its own folders.

Something wrong, or an idea?
  Settings > Help makes a report from what you write and shows all of it. You submit it on
  GitHub in your own browser; the app itself sends nothing.

Updates
  A dot on the taskbar icon, and on the icon beside the clock, says that a new version is
  out. Nothing is downloaded until you choose it in the window.
  The update button in the app replaces this copy in place, wherever it is, after checking
  the download against the SHA-256 published with the release. A copy in a folder you cannot
  write to is installed in %LOCALAPPDATA%\Programs\ArtifactAtlas instead.

Data
  Settings, the index and the Quarantine folder are kept in
  %LOCALAPPDATA%\ArtifactAtlas. Uninstalling, or deleting this program folder, does not
  delete them.

More
  https://artifactatlas.muzaffermertyazici.engineer/
