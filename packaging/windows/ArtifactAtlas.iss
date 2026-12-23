; Artifact Atlas for Windows: the per-user installer (Inno Setup 6).
;
; Built by scripts\package-windows-installer.ps1 from the same folder as the ZIP
; (dist\ArtifactAtlas). It needs no administrator rights: the app goes into
; %LOCALAPPDATA%\Programs\ArtifactAtlas, the folder the in-app updater installs into
; (src\platform\self-update-windows.js), with a Start Menu shortcut and an uninstall entry
; under HKCU. Uninstalling removes the app's own files and leaves the user's data folder
; (%LOCALAPPDATA%\ArtifactAtlas: settings, index, Quarantine) alone.
;
; The packaging script passes these on the command line (/D...):
;   AppVersion      the version shown to the user (e.g. 0.21.0)
;   NumericVersion  the same as four numbers, for the file's version resource
;   AppFolder       the app folder to install (dist\ArtifactAtlas)
;   Architectures   x64compatible or arm64, as the bundled runtime

#ifndef AppVersion
  #error AppVersion must be defined (/DAppVersion=...)
#endif
#ifndef NumericVersion
  #error NumericVersion must be defined (/DNumericVersion=...)
#endif
#ifndef AppFolder
  #error AppFolder must be defined (/DAppFolder=...)
#endif
#ifndef Architectures
  #define Architectures "x64compatible"
#endif

[Setup]
; Never change the AppId: Windows finds the installed copy by it, and the in-app updater
; keeps its listed version up to date through the uninstall key it names
; (WINDOWS_UNINSTALL_KEY in src\platform\self-update-windows.js; a test compares them).
AppId={{F2973FD4-72F3-4DB3-8417-C147B86E457A}
AppName=Artifact Atlas
AppVersion={#AppVersion}
AppVerName=Artifact Atlas {#AppVersion}
AppPublisher=Artifact Atlas Contributors
AppPublisherURL=https://artifactatlas.muzaffermertyazici.engineer/
AppSupportURL=https://github.com/yazicmert/Artifacts-Atlas/issues
AppUpdatesURL=https://github.com/yazicmert/Artifacts-Atlas/releases
AppCopyright=Copyright (c) 2026 Artifact Atlas Contributors. MIT License.
VersionInfoVersion={#NumericVersion}
VersionInfoProductVersion={#NumericVersion}
VersionInfoDescription=Artifact Atlas Setup
; Per user, no administrator rights, always in the user's own programs folder
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\ArtifactAtlas
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
UsePreviousAppDir=no
ArchitecturesAllowed={#Architectures}
MinVersion=10.0
; Asks to close a running copy (the launcher holds this mutex) before files are replaced or removed
AppMutex=Local\ArtifactAtlasDesktop
CloseApplications=yes
RestartApplications=no
SetupIconFile=ArtifactAtlas.ico
UninstallDisplayIcon={app}\ArtifactAtlas.exe
UninstallDisplayName=Artifact Atlas
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputBaseFilename=ArtifactAtlas-Windows-Setup
SetupLogging=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; The same entries the in-app updater replaces (WINDOWS_INSTALL_ENTRIES)
Source: "{#AppFolder}\ArtifactAtlas.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFolder}\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AppFolder}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AppFolder}\README.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFolder}\LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
; The identity the app gives its window (AppId in Taskbar.cs), so a pinned icon and the open window are one
Name: "{autoprograms}\Artifact Atlas"; Filename: "{app}\ArtifactAtlas.exe"; WorkingDir: "{app}"; AppUserModelID: "ArtifactAtlas.Desktop"; Comment: "See what an application left behind, and remove it safely."
Name: "{autodesktop}\Artifact Atlas"; Filename: "{app}\ArtifactAtlas.exe"; WorkingDir: "{app}"; AppUserModelID: "ArtifactAtlas.Desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\ArtifactAtlas.exe"; Description: "{cm:LaunchProgram,Artifact Atlas}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
; The taskbar's list for the app names the apps scanned last
Filename: "{app}\ArtifactAtlas.exe"; Parameters: "--forget-menus"; Flags: runhidden skipifdoesntexist; RunOnceId: "ForgetMenus"

[InstallDelete]
; Files a previous version had and this one does not: the app's own folders are replaced whole
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"

[UninstallDelete]
; An in-app update can add files the uninstall log does not list; the app's own folders go whole.
; The data folder (%LOCALAPPDATA%\ArtifactAtlas) is a different folder and is never touched.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"
Type: dirifempty; Name: "{app}"
