<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/mark-dark.svg" />
    <img src=".github/assets/mark-light.svg" width="72" height="72" alt="Artifact Atlas" />
  </picture>
</p>

<h1 align="center">Artifact Atlas</h1>

<p align="center">
  <strong>See what Claude Code, Codex, Cursor and other AI apps leave on your disk,<br />
  which prompt made it, and remove it safely.</strong>
</p>

<p align="center">
  <a href="https://github.com/yazicmert/Artifacts-Atlas/releases/latest/download/ArtifactAtlas-macOS.dmg"><strong>Download for macOS</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/yazicmert/Artifacts-Atlas/releases/latest/download/ArtifactAtlas-Windows-Setup.exe"><strong>Download for Windows</strong></a>
  &nbsp;·&nbsp;
  <a href="https://artifactatlas.muzaffermertyazici.engineer/">Website</a>
</p>

<p align="center"><sub>Free and open source. macOS 14 or later on Apple silicon (not Intel Macs), Windows 10 or 11.</sub></p>

<p align="center">
  <img src=".github/assets/demo.webp" width="860" alt="A 26-second tour on sample data: six prompts leave 203 files and 16 GB behind, the files gather into a map, one file leads back to its prompt, a cleanup that can be undone for 7 days, and the story of files Claude Code, Codex and Antigravity changed in one project." />
</p>

AI coding tools leave far more on disk than the code you asked for: caches, logs, screenshots, old versions, worktrees and a record of every session. Nothing tells you which conversation made what, or what you can delete. Artifact Atlas does: these tools keep a record of what they did, and it reads that record on your computer. Where there is none, it says so.

- **Map.** Everything an app left, by kind and size, with a risk for every file.
- **Prompts.** Each session by the prompt that started it, and what it left behind.
- **Cleanup you can undo.** Files go to a Quarantine first. Nothing is deleted before 7 days, and never without your yes.
- **Network.** Which prompt changed which file, also when Claude Code, Codex, Cursor and Antigravity worked on the same project.
- **Wrapped.** How the work went: corrections, files written again, failed steps, tokens.

It runs on your computer, reads nothing until you allow it, and has no account and no telemetry.

<details>
<summary><strong>Everything it does</strong></summary>
<br />

|  |  |
|---|---|
| **Files traced to their prompt** | Claude Code, Codex and Cursor files are linked to the session and the tool call that wrote them, including each Claude Code session's working files in the temp folder. Antigravity, Gemini CLI, Cline, OpenCode, Zed, Kiro, Warp, Kimi, Mistral Vibe, Ollama and other apps whose records it recognises show their sessions and prompts. Conversations an app keeps encoded, such as ChatGPT Classic's, are counted without being opened. Any other app is found by its own data folders, and you can describe where it keeps its session records. |
| **AI extensions in VS Code** | A scan of VS Code tells its AI extensions apart: Copilot, Cline, Roo Code, Claude Code, Codex and others, each with what it stores, its chats, earlier versions the editor no longer uses, and data left by one you removed. Wrapped shows each one on its own too. Those that keep their sessions in a folder of their own, such as Claude Code, Codex and Cline, can be added to the same scan. |
| **What each prompt cost** | Each session shows what it left behind beyond the work it delivered, in files and bytes. |
| **A risk for every file** | Safe to remove, review first, high risk or protected, judged by where a file lives and how it is used. Never by its extension alone. Review-first files are grouped by folder, so you decide a folder at a time. For the folders it knows, Atlas also says what a file is, what you lose without it, whether its session and project are still there and whether the app deletes it by itself, and shows when that comes from the app's own documentation. |
| **Cleanup you can undo** | Files go to a Quarantine first and can be put back. The app suggests the folders it has left untouched, and you clear the ones you tick in one step: they are deleted after 7 days (or a longer wait you choose) unless their app makes them again. Each file says what speaks for and against removing it, a folder you put files back from is not suggested again unless you ask, and Insights shows by how much your free space would grow. |
| **Projects two apps share** | When Claude Code, Codex, Cursor and Antigravity work in the same project, add the other app's session records after a scan: each project is counted once and split into what only one app wrote, what several did, and what no record names. A file an open session of the other app worked on is not moved. |
| **How the work went** | Wrapped tells your sessions back in plain words, with charts you can click. Its results compare how the work was asked and done with what became of it (files written again within a week, failed tool calls, time), and show only differences that hold up. Below them: requests and corrections (estimated from your wording), what became of the files written, skills, languages and tokens, how full the model's context was and when it was compacted, and every week or month by project. At the end is a picture to share, with what the app keeps on your computer: numbers only, saved by you and sent nowhere. Prompts are read in memory and never stored. |
| **Prompts and their files** | Network opens on your newest prompts by day, each with the files it changed and whether its last test, build or check ended with an error. Left Unfinished lists the work whose last run ended with an error, or that you stopped. A prompt gives you the command that opens its chat again, for the apps that have one, and says what `/rewind` in Claude Code would likely leave. It shows what a prompt built on, and which later prompt came back to it. Open a prompt, or search for it, to follow its chain file by file: whose lines it changed, and which later prompts changed its lines since, where the records say it. How it got there shows, for the prompt you open, what the AI had in front of it, what it wrote or thought then, and what it changed next, where the app records it. It is drawn as a vortex you go down through a step at a time: what it wrote or thought stands in the middle, the files and skills it used and the thought before it at one side, and what it changed then at the other. Below are its steps in order: what it looked at and changed, when it ran tests, a build or a check, and the files it returned to. Where several apps changed the same files, Between Apps tells their story: who took over what from whom, and with which prompt. Open a file to read its own story from top to bottom: which app changed it with which prompt, what ended with an error, where another app took over, and, where Claude Code's or Codex's records say it, which prompt changed which lines last. Rest the pointer on a file, or click it to keep it open, and the Preview beside it shows the lines a prompt changed, before and after, as they were then, while the app still has that session's record. File History goes through a file's recorded changes one at a time. What It Knew shows how each chat came to know the project: which files it opened for the first time, and which again because a new chat or a summary had lost them. Handed On shows which note one chat wrote and which later chat, or which other app, opened it after. Skills lists which skill was used in which prompt and project, how it was started, and which files changed after it. Find a file, a prompt or a skill by a word, or open a file's story from the map. Under Links and Numbers, up to six figures say how many files prompts came back to, how many places in files more than one prompt changed, how many prompts a piece of work had, how long until a file was changed again, how many files a prompt changes, and how often files passed between apps; each opens its details. A prompt you wrote while the AI was still at work is told on its own, with a note that what followed may be for either. Another app's prompts show only if you allow them. Drawn only from what the records say; nothing of it is kept. |
| **Insights over time** | What changed since the last scan, worktrees, build outputs, identical files, the caches AI tools share, and a report you can keep. A summary in the Mac's menu bar or beside the Windows clock (off until you turn it on in Settings) shows what can be removed, each app's size at your last scans and the next deletion; click an app there to see what takes its space and to scan it again. Refresh there scans without opening the window, and if you choose so in Settings it looks by itself every few hours and says how many files are new. It can also show which app is at work now and how many files it has written in its own folders, once you turn that on. While the window is open, Atlas can also notice new files and scan again once things are quiet; you turn that on. A dot on the app's icon says when a new version is out. The Dock icon's menu, or the taskbar's on Windows, scans an app again or opens Wrapped, the Quarantine and Settings. |

</details>

## Install

**macOS** 14 or later, Apple silicon. Open the [disk image](https://github.com/yazicmert/Artifacts-Atlas/releases/latest/download/ArtifactAtlas-macOS.dmg), and drag the app into Applications. The [install page](https://artifactatlas.muzaffermertyazici.engineer/install/) shows the steps for both systems with pictures.

**Windows** 10 or 11. Run `ArtifactAtlas-Windows-Setup.exe` from the [latest release](https://github.com/yazicmert/Artifacts-Atlas/releases/latest): it installs the app for your account only (no administrator rights) in `%LOCALAPPDATA%\Programs\ArtifactAtlas`, with a Start Menu shortcut, and removes it again from *Settings → Apps*, leaving your data and Quarantine alone. Or extract the [ZIP](https://github.com/yazicmert/Artifacts-Atlas/releases/latest/download/ArtifactAtlas-Windows.zip) and start `ArtifactAtlas.exe`; nothing is installed. At *Windows protected your PC*, choose **More info**, then **Run anyway**: the app has no code signing certificate yet.

The Mac app is signed with a Developer ID and notarized by Apple; the first time, macOS still asks once whether to open an app downloaded from the internet, saying Apple checked it. Every release lists the SHA-256 of its downloads, so you can compare yours first. The app updates itself in place when you click its update button, installed or not. On a Mac it installs only an update signed by the same developer.

## Private by design

Artifact Atlas runs on your computer and reads nothing until you allow it. It never starts the apps it scans, never stores your conversations, and never ties a file to a session on a guess. There is no account and no telemetry; the only network use is the update check, which you can turn off, and the update you click. Read the [privacy policy](https://artifactatlas.muzaffermertyazici.engineer/legal/privacy/) and what each [permission](https://artifactatlas.muzaffermertyazici.engineer/permissions/) allows.

## From inside your AI app

Clone this repository and open it in Claude Code, Codex or Cursor: the **artifact-atlas** skill loads on its own. Ask *"What have you left on my disk?"* and the agent asks once before reading, then shows what that app left behind as text bar charts: totals, what is safe to remove, the largest kinds and the sessions that left the most.

```bash
git clone https://github.com/yazicmert/Artifacts-Atlas.git && cd Artifacts-Atlas && claude
```

The skill only looks; cleanup stays in the app, through the Quarantine. It reads file names, sizes and dates and the structure of the app's session records, never prints or stores conversation text, and writes nothing. Its answer becomes part of your chat, so it holds numbers unless you ask for paths. Needs Node.js 22.13 or newer.

## Read it with an AI

- **The site:** give your AI [llms.txt](https://artifactatlas.muzaffermertyazici.engineer/llms.txt), a short map, or [llms-full.txt](https://artifactatlas.muzaffermertyazici.engineer/llms-full.txt), every page in one file.
- **The code:** open the clone and ask. [AGENTS.md](AGENTS.md) begins with a table that says which file answers which question, and [ARCHITECTURE.md](ARCHITECTURE.md) explains how a scan runs. Good first questions: *"What does this app read before I allow anything?"*, *"Which code can delete a file, and what has to be true first?"*, *"List every network request it can make."*

## Report a problem

**Settings → Help** makes a report from what you write. It adds only the version, the system and whether the sample is shown, and you can change or remove any of it. **Open on GitHub** fills in a new issue in your own browser, where you read it once more and submit it; **Copy Report** gives you the text. The app sends nothing itself. Issues are public, so report a security problem [privately](SECURITY.md).

## Run from source

Node.js 22.13 or newer, no dependencies.

```bash
git clone https://github.com/yazicmert/Artifacts-Atlas.git && cd Artifacts-Atlas
npm start    # prints the address to open; it holds a key made for this run
npm test     # runs on Linux, macOS and Windows
```

<details>
<summary>Command line and building the apps</summary>
<br />

**Command line.** `node src/cli.js leftovers --app claude --read-home` sums up what an AI app left (`--session <id>`, `--details`, `--ascii`, `--json`). `node src/cli.js quarantine <file> --app <app>` prints a review and a confirmation token; run it again with `--confirm <token>` to move the file. `node src/cli.js restore --list` lists the Quarantine.

**macOS** (14 or later, Xcode with Swift 5.10+)

```bash
swift test
npm run package:macos   # app, disk image, ZIP and SHA256SUMS.txt in dist/
npm run verify:macos    # mounts the disk image and checks it end to end
```

**Windows** (10 or 11, nothing extra installed)

```powershell
./scripts/package-windows.ps1            # runtime, ArtifactAtlas.exe, ZIP and its SHA-256
./scripts/verify-windows-bundle.ps1      # extracts the ZIP and checks it end to end
./scripts/package-windows-installer.ps1  # the installer, from the same folder (needs Inno Setup 6)
./scripts/test-windows-installer.ps1     # installs silently, updates in place, uninstalls
```

Windows code signing is prepared but off until it is set up; [packaging/windows/README.md](packaging/windows/README.md) says how.

Continuous integration tests every change on Linux, Windows and macOS, including the in-place update on each system.

</details>

## More

[Architecture](ARCHITECTURE.md) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Terms](https://artifactatlas.muzaffermertyazici.engineer/legal/terms/)

<br />

<p align="center"><sub>MIT licensed · Not affiliated with the makers of the apps it scans.</sub></p>
