# Artifact Atlas — Product & Engineering Roadmap

## Milestone 0 — Repository Foundation (Completed)
- [x] Initialize repository structure, `.gitignore`, `package.json`, and `Package.swift`.
- [x] Document architecture (`ARCHITECTURE.md`), roadmap (`ROADMAP.md`), and agent instructions (`AGENTS.md`).
- [x] Establish automated test and verification harness (`npm test` / `swift test`).

## Milestone 1 — Functional User Interface (Completed)
- [x] Minimal Empty Workspace with central `.app` drag-and-drop zone, "Choose Application" picker, "Analyze Workspace Directory" picker, and Settings modal.
- [x] Obsidian-inspired Interactive Knowledge Graph (HTML5 Canvas with physics layout, zoom, pan, node dragging, hover tooltips, focus mode, cluster gravity, and dark/light theme support).
- [x] Provenance Path Highlighting (dims unrelated nodes, traces upstream/downstream provenance hops with distinct visual styling for `VERIFIED`, `INFERRED`, and `UNKNOWN` edges).
- [x] Right-hand Contextual Provenance & Evidence Inspector and bottom Contextual Action Toolbar.

## Milestone 2 — Real Artifact Discovery (Completed)
- [x] Passive `.app` bundle recognition via `Contents/Info.plist` parsing without executing binaries.
- [x] Permission-aware, cancellable filesystem scanner with symlink boundary protection and physical inode (`dev:ino`) hardlink deduplication.
- [x] Multi-factor deterministic `ClassificationEngine` covering all 10 artifact types and 4 risk categories (`LOW`, `REVIEW`, `HIGH`, `PROTECTED`).

## Milestone 3 — Provenance Engine & Validated Adapters (Completed)
- [x] Explicit `Evidence` model (`VERIFIED`, `INFERRED`, `UNKNOWN`) that never fabricates conversation-to-file links from timestamp proximity alone.
- [x] Validated session-aware adapters for **Claude Code** (`.claude/projects/.../*.jsonl` tool ledger), **Cursor** (`workspaceStorage` & composer metadata), **Codex CLI** (`rollout-*.jsonl` patch/shell ledger), and **Generic macOS Applications**.
- [x] Full support for many-to-many provenance (overlapping conversations creating and modifying shared files) and explicit `UNKNOWN_ORIGIN` nodes.

## Milestone 4 — Safe Cleanup & Quarantine Vault (Completed)
- [x] 10-step pre-removal verification (re-statting inode/mtime/size, symlink traversal rejection, protected location block, shared dependency warnings).
- [x] Recoverable Quarantine Vault with durable SQLite + JSON manifest persistence (`manifest.json`).
- [x] Cleanup decisions that use what became of earlier cleanups (put back, made again), the reasons for and against each file, and the free space a cleanup gives back.
- [x] Conflict-aware restoration (`FAIL_IF_EXISTS`, `RENAME_RESTORED`, `OVERWRITE_IF_EXPLICIT`).

## Milestone 5 — Polish, Space Treemap & End-to-End Validation (Completed)
- [x] Interactive Space Treemap view with physical inode deduplication and click-to-focus synchronization with the Knowledge Graph.
- [x] Search, multi-facet filtering (Node Type, Risk Level, Confidence, Artifact Type), keyboard navigation, and accessibility support.
- [x] Comprehensive automated test suite covering all 17 safety, scanning, provenance, graph, and quarantine scenarios.

---

## Post-MVP Horizons

### Milestone 5.5 — Real-Disk Scanning for Any Application (Completed, needs validation on real Macs)
- [x] Consent-gated "live" data scope with a permissions window and one documentation page per permission.
- [x] Generic footprint discovery for any `.app` (Library containers, sandbox and group containers, hidden home and XDG folders).
- [x] Live scan progress showing the folder currently being read.
- [x] Binary `Info.plist` support; Cursor sessions read from the real `state.vscdb` composer index.
- [ ] Validate adapters and known-app locations against real installs of each supported application.
- [x] Cursor and Codex file-level provenance from their real on-disk formats.

### Milestone 6 — Opt-In Live Provenance Monitor
- Implement `LiveMonitorProvider` using macOS `FSEvents` + active session JSONL tailing so file mutations occurring during an active Claude Code or Cursor tool invocation are correlated in real time.
- Maintain strict opt-in consent and zero privileged kernel hooks.

### Milestone 7 — Expanded AI Ecosystem Adapters
- [x] Definitions written from each app's source, read as likely (not verified) sessions: Gemini CLI, Antigravity (its transcripts; the encoded conversations are never opened), Jan, Windsurf Cascade, LM Studio and ChatGPT Classic (never opened), GitHub Copilot CLI, Qwen Code, Cline, Roo Code and Kilo Code inside the editors they run in, Continue, OpenCode, Kilo Code 7, Goose, and Copilot Chat in VS Code (the last four through readers in code: databases read-only, only the fields named).
- [x] Sixteen more, written from the tools' published packages or published readers of their files: Zed, Warp, Kiro (command line and editor), Factory Droid, Amp, Auggie, Kimi, Mistral Vibe, Pi, OpenClaw, Grok, OpenHands, CodeBuddy, Hermes Agent, Ollama's own window, and GPT4All (never opened); iFlow and Qoder by the shape of their records. Their folders are explained and labelled, with Crush, Junie, Letta, Amazon Q, AnythingLLM and Cherry Studio. Not yet compared with real files.
- [x] VS Code, VS Code Insiders and VSCodium split by AI extension: on the map and in Insights, with earlier versions the editor replaced and data of extensions no longer installed. Not yet checked against a real VS Code folder.
- [x] Wrapped's results: how the work was asked and done against what became of it, from traces only, with only the differences that hold up.
- [x] A problem report written in Help, read in full before it opens as a GitHub issue in the user's own browser.
- [x] The Network view: which files each prompt looked at and changed, with the files commands changed as Claude Code lists them, and the later prompts that came back.
- [x] The path of a prompt in the Network view: its steps in order, the files it returned to, and the piece of work it belongs to.
- [x] The story of files several apps changed, told down the page: who took over what from whom, with which prompt, and what came of it.
- [x] Several apps in the Network view: the files they both changed, a file's story across them, and another app's prompts when the user allows them.
- [x] Finding a file or a prompt in the Network view, and a file's story from the map.
- [x] Which prompt changed which lines of a file last, from line numbers in Claude Code's and Codex's records, with the lines it cannot tell shown as unknown.
- [x] One change opened as it was made, before and after, also when the file is different today: read from the record at that click and kept nowhere.
- [x] File History in the Network view: one file change by change, from the first recorded to the last, each step read only when it is opened.
- [x] The opened change easier to read: the words that changed, before and after side by side, where in the file each step was, and a copy of either side.
- [x] A picture to share in Wrapped: Artifact Atlas's mark as a figure carrying what an app keeps, numbers only, saved on this computer and sent nowhere.
- [x] Network opens on the newest prompts by day, each with the files it changed and whether its last test, build or check ended with an error.
- [x] A Preview beside the Network view: rest the pointer on a file, or click it to keep it open, to see the lines a prompt changed in it, as they were then. Without one, Network has the whole window.
- [x] Every view has tools of its own at the top, and the side panel only what belongs to it: the scan beside the map, the chosen row beside the sizes, nothing beside Insights and Wrapped until a file's details are asked for.
- [ ] Antigravity's transcripts compared with real files (what it changed is shown as likely).
- [x] Going on from a prompt in the Network view: work that seems unfinished, the command that opens a chat again in its own app, and what that app's undo likely leaves.
- [x] The chain of a prompt in the Network view: whose lines it changed and which later prompts changed its lines, places several prompts changed, and how many prompts a piece of work had.
- [x] Prompts written while Claude Code or Codex was still at work, each told on its own in the Network view.
- [x] Skills in the Network view: in which prompts and projects each was used, how it was started, and which files changed after it; Wrapped names the projects.
- [x] Results that also see files changed by commands, where Claude Code lists them.
- [x] Wrapped for each AI extension of an editor on its own, with those whose sessions are kept outside it named.
- [x] The folders AI extensions keep outside the editor, added to its scan after the user says so, and each extension's own icon.
- [x] Projects Claude Code, Codex, Cursor and Antigravity share, counted once and told apart by who wrote what, from session records the user adds.
- [x] A definition whose files are found but give no session is reported: the app may have changed its format.
- [ ] Check each definition against real files (`checked: true`).
- [ ] Not read yet: Trae, Junie, Amazon Q's command line, AnythingLLM and Cherry Studio (formats not confirmed), Crush and Aider (their sessions are inside each project), Copilot Chat before VS Code 1.99 (in `state.vscdb`), OpenCode's JSON files before 1.2, and the tool calls Cline and Roo Code wrote into the AI's text before they recorded them natively.
- Add validated adapters for **Windsurf**, **Continue.dev**, **Aider** (`.aider.chat.history.md`), **Ollama** (`~/.ollama/models` blob/manifest deduplication), and **LM Studio** (`~/.cache/lm-studio`).
- Content-addressable weight blob awareness so shared GGUF/Safetensors layers across multiple model manifests are visualized accurately.

### Milestone 8 — Cross-Platform Native Packaging (In Progress)
- [x] Self-contained `ArtifactAtlas.app` with bundled Node.js runtime, loopback-only token-protected backend, and managed child-process lifecycle.
- [x] Reproducible `scripts/package-macos.sh` (`.app`, `.dmg`, `.zip`, SHA-256) + `scripts/verify-macos-bundle.sh`; macOS CI workflow and manual-only release workflow.
- [x] Green macOS CI run producing verified arm64 `.app`, `.dmg`, and `.zip` artifacts (`PACKAGED_APP_WORKFLOW_VERIFIED: OK`).
- [ ] Separate Intel (`x86_64`) / Universal builds validated on CI.
- [x] Developer ID signing & notarization.
- [x] Windows: `%APPDATA%` / `%LOCALAPPDATA%` locations, Start Menu application list, `ArtifactAtlas.exe` launcher with bundled runtime, ZIP built and verified on CI, tests passing on Windows.
- [x] Windows: Claude Code and Codex inside WSL, from Linux homes the user adds in Settings; online-only files (OneDrive placeholders) counted as no space and never read.
- [x] Windows: in-place update; application icons read from program files; per-user installer (`ArtifactAtlas-Windows-Setup.exe`, no administrator rights, same folder as the updater) installed, updated and uninstalled on CI.
- [x] Windows: known-app locations checked against the apps' own documentation and source (Claude Desktop's MSIX and third-party folders, Ollama, Zed, GitHub Copilot CLI).
- [x] Windows: the app's own taskbar icon with a jump list (scan again, Wrapped, Quarantine, Settings), one window, and the summary beside the clock; the same actions in the Mac's Dock menu.
- [x] The summary in the menu bar and beside the clock says why a number is missing, and shows the change over up to 30 days.
- [x] A row of that summary opens in place: what the app's space consists of, what grew most, and Scan Again.
- [x] Following, off until turned on: new and grown files of the scanned app while the window is open, and with the window closed a look when the user presses Refresh in the summary or as often as they chose.
- [x] Which app is at work now, in the summary, off until turned on: told from the app's own folders by names and dates, without opening a file.
- [x] How full the model's context was at each prompt and when the app compacted it (Claude Code, Codex, Copilot Chat), with the tokens of a session's agents counted apart.
- [x] Network: work in a worktree an app made counts for its project, a prompt's path says what an agent it started did, and a test whose result is not in the record is told so.
- [x] Session records of any size: read line by line, past the 512 MB Node can hold as one text.
- [x] A mark on the app's icon when a new version is out: the Mac's menu bar and Dock, the Windows taskbar and the icon beside the clock.
- [ ] Windows: code signing (prepared with Azure Artifact Signing in the manual workflows; needs the owner's signing account, see `packaging/windows/README.md`).
- [ ] Windows: validate known-app locations against real installs (a winget install on CI would not create the apps' data folders without running them, and GitHub's Windows runners do not include winget).
- Add Linux (`$XDG_CONFIG_HOME` / `$XDG_CACHE_HOME`) platform path adapters on top of the existing `PlatformServices` abstraction.
