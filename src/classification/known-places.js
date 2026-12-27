/**
 * What the folders AI apps keep hold, by the app: what a file there is, what is lost without it,
 * and where that is known from. Paths only, no file is opened. One list for the classifier, the
 * review groups, the details pane and the check before a scheduled deletion.
 *
 * It explains, and can raise a label (`raise`); it never makes a file safer to remove or adds one
 * to what is suggested (AGENTS.md rule 4).
 *
 * `basis` says how well a place is known:
 *   documented   the app's own documentation or published source names it (`source`)
 *   known        seen in the app's folders or described publicly, not documented by the app
 *
 * `session: true` marks a rule whose first group is the ID of the session the file belongs to;
 * `sweep` names the app that deletes the file by itself, after `sweep.days` unless set otherwise
 * (or says it in `sweep.text`); `record: true` marks the record of the session itself.
 *
 * Every rule is asked with the '/'-separated lower-case path below the home folder (or below the
 * app's own data folder where a system keeps those elsewhere), so names above it never count.
 */
import { TOOL_ANYWHERE, TOOL_APP_DATA_PLACES, TOOL_HOME_PLACES } from './known-places-tools.js';

const CLAUDE_DOCS = "Claude Code's documentation (Explore the .claude directory)";
const CLAUDE_SETUP = "Claude Code's documentation (Advanced setup)";
// `days: null`: removed without waiting. "By default": the user can set another time, and the
// setting is not read
const CLAUDE_SWEEP = { by: 'Claude Code', days: 30 };
const CODEX_DOCS = "Codex's documentation (learn.chatgpt.com)";
const ANTIGRAVITY_DOCS = "Antigravity's documentation and changelog";
const GEMINI_DOCS = "Gemini CLI's documentation (in its published package)";
// It looks only at the project it runs in
const GEMINI_SWEEP = { by: 'Gemini CLI', days: 30, where: 'when you use it in that project' };
const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

const WORKING_COPY = {
  what: 'In a working copy of a project. It may hold changes that were never committed.',
  lose: 'You lose work that may exist nowhere else. Remove the worktree with Git or in the app instead.',
  basis: 'known', raise: 'HIGH', unlessProject: true
};
const BROWSER_STORE = {
  what: 'Part of a browser store the app keeps: sign-ins, settings and data of its pages. Its numbered .log files are the newest entries of a database, not a log.',
  lose: 'It can sign you out of the app or lose what it has not saved elsewhere.',
  basis: 'known', raise: 'HIGH'
};
const program = (app, more = '') => ({
  what: `Part of ${app} itself: an installed version of the program.${more}`,
  lose: `${app} may stop working until it is installed again.`, raise: 'HIGH'
});

/** Rules by the folder they are below. The first that matches counts. */
const claude = [
  { id: 'claude-transcript', rx: `^projects/[^/]+/${ID}(?:\\.jsonl$|/subagents/)`, session: true, record: true, sweep: true, type: 'SESSION_HISTORY', raise: 'HIGH', sweepNote: 'It keeps those of sessions held in the Claude desktop app.', what: 'The record of a session: the conversation and what was done in it.', lose: 'You can no longer go back to that session, and its files lose their link to it.' },
  { id: 'claude-transcript-aside', rx: `^projects/[^/]+/${ID}(?:\\.orphaned-[^/]*\\.jsonl|\\.jsonl\\.superseded-[^/]*)$`, session: true, sweep: true, type: 'SESSION_HISTORY', raise: 'HIGH', what: 'An earlier transcript of a session that Claude Code set aside instead of deleting it. It is not in the list of sessions.', lose: 'You lose that earlier version of the conversation.' },
  { id: 'claude-connector-downloads', rx: '^projects/[^/]+/connector-downloads/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Files Claude saved from a connected app.', lose: 'You lose these copies of the files.' },
  { id: 'claude-tool-results', rx: `^projects/[^/]+/${ID}/tool-results/`, session: true, sweep: true, what: 'Large results of tool calls in a session, kept apart from its transcript, and long messages you sent.', lose: 'You lose the full text of those results if you go back to the session.' },
  { id: 'claude-mcp-tasks', rx: `^projects/[^/]+/${ID}/mcp-tasks/`, session: true, sweep: true, what: 'What a session needs to follow its running MCP tasks again.', lose: 'You lose results of tasks the session has not read yet.' },
  { id: 'claude-file-history', rx: `^file-history/${ID}/`, session: true, sweep: true, type: 'CHECKPOINT', raise: 'HIGH', what: 'Copies of files from before Claude changed them, used to rewind a session.', lose: 'You can no longer rewind that session. One of these may be the only copy of an earlier version.' },
  { id: 'claude-plans', rx: '^plans/', sweep: true, what: 'Plans written in plan mode.', lose: 'Nothing Claude Code needs; the text of the plans themselves.' },
  { id: 'claude-debug', rx: `^debug/(?:${ID}\\.txt$)?`, session: true, sweep: true, what: 'Debug logs of sessions, written while debug logging is on.', lose: 'Nothing you would see in Claude Code.' },
  { id: 'claude-child-logs', rx: '^child-logs/', sweep: true, what: 'Logs of sessions run by claude remote-control.', lose: 'You lose those logs.' },
  { id: 'claude-paste-cache', rx: '^paste-cache/', sweep: true, what: 'The contents of large pastes in your prompts.', lose: 'You lose the pasted text when you recall such a prompt.' },
  { id: 'claude-image-cache', rx: `^image-cache/${ID}/`, session: true, sweep: 'soon', what: 'Pictures you attached, saved by an earlier version of Claude Code. Current versions no longer write here.', lose: 'Nothing Claude Code still uses.' },
  { id: 'claude-uploads', rx: `^uploads/${ID}/`, session: true, sweep: true, what: 'Files and photos you attached to a session from the web or your phone.', lose: 'You lose the attachments that session refers to. The original may be on the device you sent it from.' },
  { id: 'claude-dev-mods', rx: '^dev-mods/', sweep: true, type: 'USER_CONTENT', raise: 'HIGH', what: 'Mods Claude wrote for you during a session.', lose: 'You lose those mods, unless you installed or copied them.' },
  { id: 'claude-session-env', rx: '^session-env/', sweep: true, what: 'Environment variables your hooks saved for a session.', lose: 'You lose those variables for that session.' },
  { id: 'claude-tasks', rx: '^tasks/', sweep: true, what: 'Task lists Claude keeps while it works.', lose: 'You lose your task lists, including any still in use.' },
  { id: 'claude-shell-snapshots', rx: '^shell-snapshots/', sweep: true, what: 'Your shell\'s aliases and functions, kept for the commands Claude runs. Removed when a session ends normally.', lose: 'Nothing you would see in Claude Code.' },
  { id: 'claude-backups', rx: '^backups/', sweep: true, what: 'Earlier versions of Claude Code\'s settings file (.claude.json).', lose: 'You lose the copies you could restore your settings from.' },
  { id: 'claude-feedback-bundles', rx: '^feedback-bundles/', sweep: true, what: 'Archives of sessions made by /feedback, for sending to your account team.', lose: 'You lose reports you have not sent yet.' },
  { id: 'claude-feedback-drafts', rx: '^feedback/drafts/', sweep: true, what: 'Feedback drafts you have not sent.', lose: 'You lose those drafts.' },
  { id: 'claude-usage-data', rx: '^usage-data/', sweep: true, what: 'Reports made by /insights and the numbers behind them.', lose: 'You lose past reports; the numbers are worked out again.' },
  { id: 'claude-legacy', rx: '^(?:todos|statsig|logs)/', sweep: true, what: 'A folder current versions of Claude Code no longer write to.', lose: 'Nothing Claude Code still uses.' },
  { id: 'claude-changelog', rx: '^cache/changelog\\.md$', what: 'A copy of the list of changes shown by /release-notes.', lose: 'Nothing. It is fetched again.' },
  { id: 'claude-seed-admin', rx: '^seed-admin/', what: 'Temporary Git folders made while your repository is packaged for the cloud. Removed when the upload ends.', lose: 'Nothing, unless an upload is running.' },
  { id: 'claude-agent-memory', rx: '^agent-memory/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'What a subagent remembers between sessions.', lose: 'You lose that memory. Claude Code says to keep it.' },
  { id: 'claude-daemon', rx: '^daemon/', type: 'USER_CONTENT', raise: 'HIGH', what: 'The state of Claude Code\'s background sessions.', lose: 'Claude Code may lose track of its background sessions; it says to keep it.' },
  { id: 'claude-personal', rx: '^(?:themes|output-styles|workflows)/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Something you set up: a theme, an output style or a saved workflow.', lose: 'You lose what you set up; it is not made again.' },
  { id: 'claude-running', rx: '^sessions/', what: 'Small files Claude Code uses to know which sessions are running.', lose: 'It may lose track of a session that is running.' },
  { id: 'claude-hooks', rx: '^hooks/', basis: 'known', type: 'USER_CONTENT', raise: 'HIGH', what: 'Scripts or files in a hooks folder, usually written by you for Claude Code\'s hooks.', lose: 'A hook in your settings may need it.' },
  { id: 'claude-ide', rx: '^ide/[^/]+\\.lock$', basis: 'known', what: 'Marks an editor window Claude Code can connect to.', lose: 'The connection is lost until the editor makes it again.' },
  { id: 'claude-telemetry', rx: '^telemetry/', basis: 'known', what: 'Usage reports Claude Code has not sent yet.', lose: 'You lose those reports.' }
].map((r) => ({ basis: 'documented', source: r.basis === 'known' ? null : CLAUDE_DOCS, ...r, sweep: r.sweep ? { ...CLAUDE_SWEEP, ...(r.sweep === 'soon' ? { days: null } : {}) } : null }));

const codex = [
  {
    id: 'codex-worktree', rx: '^worktrees/', ...WORKING_COPY, basis: 'documented', source: CODEX_DOCS,
    sweep: { by: 'Codex', text: 'The ChatGPT desktop app keeps the 15 newest worktrees Codex made, unless you set another number, and saves a snapshot before it deletes one.' }
  },
  { id: 'codex-transcript', rx: `^(?:sessions|archived_sessions)/(?:.*/)?rollout-[^/]*${ID}\\.jsonl(?:\\.zst)?$`, basis: 'documented', source: CODEX_DOCS, session: true, record: true, what: 'The record of a session: the conversation and what was done in it.', lose: 'You can no longer go back to that session, and its files lose their link to it.' },
  { id: 'codex-history', rx: '^history\\.jsonl$', basis: 'documented', source: CODEX_DOCS, what: 'The history Codex keeps of what you typed.', lose: 'You lose that history; it is not made again.' },
  { id: 'codex-memories', rx: '^memories(?:_v2)?/', basis: 'documented', source: CODEX_DOCS, type: 'USER_CONTENT', raise: 'HIGH', what: 'What Codex remembers from earlier chats.', lose: 'You lose that memory.' },
  { id: 'codex-hooks', rx: '^hooks/', basis: 'documented', source: CODEX_DOCS, type: 'USER_CONTENT', raise: 'HIGH', what: 'Scripts or files for Codex\'s hooks, usually written by you.', lose: 'A hook in your settings may need it.' },
  { id: 'codex-sandbox-secrets', rx: '^\\.sandbox-secrets/', basis: 'documented', source: CODEX_DOCS, type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Secrets of the sandbox Codex runs commands in on Windows.', lose: 'The sandbox may stop working until it is set up again.' },
  { id: 'codex-log', rx: '^log/', basis: 'documented', source: CODEX_DOCS, what: 'Codex\'s own log files.', lose: 'You lose those logs.' },
  { id: 'codex-automations', rx: '^automations/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Automations you set up in Codex.', lose: 'You lose what you set up; it is not made again.' },
  { id: 'codex-themes', rx: '^themes/', basis: 'documented', source: CODEX_DOCS, type: 'USER_CONTENT', raise: 'PROTECTED', what: 'A color theme you added to Codex.', lose: 'You lose the theme.' },
  { id: 'codex-attachments', rx: '^attachments/', what: 'Pictures and text you attached to a chat.', lose: 'You lose the attachments when you look back at the chat. One may be the only copy.' },
  { id: 'codex-shell-snapshots', rx: `^shell_snapshots/${ID}`, session: true, what: 'Your shell\'s aliases and functions, kept for the commands Codex runs in a session.', lose: 'Codex makes a new one for a new session.' },
  { id: 'codex-program', rx: '^packages/standalone/', basis: 'documented', source: CODEX_DOCS, ...program('Codex') },
  { id: 'codex-curated-skills', rx: '^vendor_imports/skills/', what: 'The list of skills Codex offers to install, fetched from the internet.', lose: 'You lose the list, until Codex fetches it again.' },
  { id: 'codex-logs-db', rx: '^(?:sqlite/)?logs(?:_\\d+)?\\.(?:db|sqlite)(?:-wal|-shm|-journal)?$', what: 'A database Codex writes its own log to.', lose: 'You lose that log.' },
  { id: 'codex-temp', rx: '^(?:\\.tmp|tmp)/', what: 'Codex\'s own temporary folder.', lose: 'A running session may still use it.' }
];

const cursor = [
  { id: 'cursor-worktree', rx: '^worktrees/', ...WORKING_COPY },
  { id: 'cursor-cli-chat', rx: '^chats/', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'A conversation with Cursor\'s agent in the terminal.', lose: 'You lose that conversation.' },
  { id: 'cursor-terminals', rx: '^projects/[^/]+/terminals/', what: 'Output of terminals, written so Cursor\'s agent can read it.', lose: 'You lose that output; Cursor writes it again for new terminals.' },
  { id: 'cursor-agent-tools', rx: '^projects/[^/]+/agent-tools/', what: 'Large results of tool calls Cursor\'s agent made.', lose: 'You lose the full text of those results if you go back to the chat.' },
  { id: 'cursor-mcps', rx: '^projects/[^/]+/mcps/', what: 'Descriptions of the tools your MCP servers offer.', lose: 'Nothing lasting: Cursor asks the servers again.' },
  { id: 'cursor-assets', rx: '^projects/[^/]+/assets/', what: 'Pictures used in a chat.', lose: 'You lose the pictures when you look back at the chat. One may be the only copy.' },
  { id: 'cursor-ai-tracking', rx: '^ai-tracking/', what: 'Cursor\'s count of which code its AI wrote.', lose: 'You lose those numbers.' }
];

const gemini = [
  { id: 'antigravity-scratch', rx: '^antigravity(?:-ide|-cli|-backup)?/(?:scratch|playground)/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Work Antigravity did in a conversation without a project. This may be its only copy.', lose: 'You lose that work; the app does not make it again.' },
  // The caches in it are made again; the rest is the profile
  { id: 'antigravity-browser-profile', rx: '^antigravity-browser-profile/(?!(?:.*/)?(?:cache|code cache|gpucache|shadercache|grshadercache|dawn[a-z]*cache)/)', type: 'USER_CONTENT', raise: 'HIGH', what: 'The profile, with its sign-ins, of the browser Antigravity\'s agent used in earlier versions.', lose: 'The agent may be signed out of the sites you signed in to.' },
  { id: 'antigravity-browser-cache', rx: '^antigravity-browser-profile/', what: 'A cache of the browser Antigravity\'s agent used in earlier versions.', lose: 'Nothing lasting: a browser fills its cache again.' },
  { id: 'antigravity-recordings', rx: `^antigravity(?:-ide|-cli|-backup)?/browser_recordings/${ID}/`, session: true, what: 'Pictures of what Antigravity\'s agent did in its browser. They can add up to a lot of space.', lose: 'You can no longer watch that recording.' },
  { id: 'antigravity-knowledge', rx: '^antigravity(?:-ide|-cli|-backup)?/knowledge/', basis: 'documented', source: ANTIGRAVITY_DOCS, type: 'USER_CONTENT', raise: 'HIGH', what: 'What Antigravity\'s agent learned and keeps for later conversations.', lose: 'You lose that knowledge.' },
  { id: 'antigravity-skills', rx: '^antigravity(?:-ide|-cli|-backup)?/(?:skills|global_workflows)/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Skills and workflows you added to Antigravity.', lose: 'You lose what you set up; it is not made again.' },
  { id: 'antigravity-settings', rx: '^antigravity(?:-ide|-cli|-backup)?/(?:mcp_config\\.json|user_settings\\.pb|installation_id|settings\\.json|keybindings\\.json)$', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Antigravity\'s settings. The list of MCP servers can hold keys.', lose: 'You lose what you set up in Antigravity.' },
  { id: 'antigravity-worktree', rx: '^antigravity(?:-ide|-cli|-backup)?/brain/[^/]+/\\.system_generated/worktrees/', ...WORKING_COPY, basis: 'documented', source: ANTIGRAVITY_DOCS },
  { id: 'antigravity-chat-scratch', rx: `^antigravity(?:-ide|-cli|-backup)?/brain/${ID}/scratch/`, basis: 'documented', source: ANTIGRAVITY_DOCS, session: true, what: 'Temporary files the agent made in a conversation: helper scripts, notes, a repository it cloned. They are deleted with the conversation.', lose: 'You lose those files. A forked conversation may still use them.' },
  { id: 'antigravity-artifacts', rx: `^antigravity(?:-ide|-cli|-backup)?/brain/${ID}/`, basis: 'documented', source: ANTIGRAVITY_DOCS, session: true, what: 'What belongs to one conversation: its plans, walkthroughs, pictures and log.', lose: 'You lose it when you look back at the conversation. One may be the only copy.' },
  { id: 'antigravity-conversation', rx: `^antigravity(?:-ide|-cli|-backup)?/conversations/${ID}`, basis: 'documented', source: ANTIGRAVITY_DOCS, session: true, record: true, what: 'A saved conversation. Antigravity keeps them all until you delete them; earlier versions kept the newest 500.', lose: 'You lose that conversation. To delete old ones together with their files, use Antigravity itself.' },
  { id: 'antigravity-changelog', rx: '^antigravity-cli/cache/changelog\\.md$', basis: 'documented', source: ANTIGRAVITY_DOCS, what: 'A copy of Antigravity\'s list of changes.', lose: 'Nothing. It is fetched again.' },
  { id: 'antigravity-plugins', rx: '^config/plugins/', basis: 'documented', source: ANTIGRAVITY_DOCS, type: 'USER_CONTENT', raise: 'HIGH', what: 'A plug-in you installed in Antigravity.', lose: 'You would have to install it again.' },
  { id: 'antigravity-config', rx: '^config/', basis: 'documented', source: ANTIGRAVITY_DOCS, type: 'USER_CONTENT', raise: 'PROTECTED', what: 'What you set up in Antigravity for all your projects: rules, skills, agents, hooks and MCP servers.', lose: 'You lose what you set up; it is not made again.' },
  { id: 'gemini-shell-history', rx: '^tmp/[^/]+/shell_history$', basis: 'documented', source: GEMINI_DOCS, type: 'USER_CONTENT', raise: 'HIGH', what: 'The shell commands you typed in Gemini CLI for one project.', lose: 'You lose that history; it is not made again.' },
  { id: 'gemini-tool-outputs', rx: '^tmp/[^/]+/tool-outputs/', basis: 'documented', source: GEMINI_DOCS, sweep: GEMINI_SWEEP, what: 'Large results of tool calls Gemini CLI made.', lose: 'You lose the full text of those results if you go back to the chat.' },
  { id: 'gemini-chats', rx: '^tmp/[^/]+/chats/', basis: 'documented', source: GEMINI_DOCS, sweep: GEMINI_SWEEP, what: 'The record of a chat in Gemini CLI.', lose: 'You can no longer go back to that chat.' },
  { id: 'gemini-plans', rx: '^tmp/[^/]+/(?:[^/]+/)?plans/', basis: 'documented', source: GEMINI_DOCS, sweep: GEMINI_SWEEP, what: 'A plan Gemini CLI wrote in plan mode. It is deleted with its chat.', lose: 'You lose the text of that plan.' },
  { id: 'gemini-chat-checkpoints', rx: '^tmp/[^/]+/checkpoints/', basis: 'documented', source: GEMINI_DOCS, what: 'The conversation part of a checkpoint, used to undo a change Gemini CLI made.', lose: 'You can no longer go back to that checkpoint.' },
  { id: 'gemini-project-mark', rx: '^tmp/[^/]+/\\.project_root$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'Tells Gemini CLI which project this folder of chats belongs to.', lose: 'Gemini CLI may no longer find the chats beside it for that project.' },
  { id: 'gemini-tracker', rx: '^tmp/[^/]+/(?:[^/]+/)?tracker/', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'The task list Gemini CLI\'s agent kept during a chat.', lose: 'You lose that list if you go back to the chat.' },
  { id: 'gemini-tool-binary', rx: '^tmp/bin/', what: 'A helper program Gemini CLI downloaded, such as its file search.', lose: 'Nothing lasting: it is downloaded again.' },
  { id: 'gemini-checkpoints', rx: '^history/', basis: 'documented', source: GEMINI_DOCS, type: 'CHECKPOINT', raise: 'PROTECTED', what: 'A Git repository Gemini CLI keeps to undo its changes to your files.', lose: 'Removing single files breaks every checkpoint in it.' },
  { id: 'gemini-policies', rx: '^policies/', basis: 'documented', source: GEMINI_DOCS, type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Rules you set for what Gemini CLI may do.', lose: 'You lose those rules.' }
];

const lmStudio = [
  { id: 'lmstudio-logs', rx: '^server-logs/', what: 'Logs of LM Studio\'s local server.', lose: 'You lose those logs.' },
  { id: 'lmstudio-presets', rx: '^config-presets/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'Presets you saved in LM Studio.', lose: 'You lose what you set up; it is not made again.' },
  { id: 'lmstudio-files', rx: '^user-files/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Files you attached to chats in LM Studio.', lose: 'You lose the attachments. One may be the only copy.' },
  { id: 'lmstudio-chats', rx: '^conversations/', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'Your chats in LM Studio.', lose: 'You lose those chats.' },
  { id: 'lmstudio-engines', rx: '^extensions/', type: 'USER_CONTENT', raise: 'HIGH', what: 'An engine or extension LM Studio runs models with. An older version can still be the one selected.', lose: 'LM Studio may not run models until it is downloaded again.' },
  { id: 'lmstudio-program', rx: '^bin/', ...program('LM Studio', ' This is its command line tool.') },
  { id: 'lmstudio-settings', rx: '^\\.internal/', type: 'USER_CONTENT', raise: 'HIGH', what: 'LM Studio\'s own state, with the settings you chose for each model.', lose: 'You lose those settings.' }
];

const ollama = [
  { id: 'ollama-history', rx: '^history$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'The prompts you typed in Ollama.', lose: 'You lose that history; it is not made again.' },
  { id: 'ollama-key', rx: '^id_ed25519(?:\\.pub)?$', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'The key Ollama identifies this computer with.', lose: 'Publishing models needs a new key.' },
  { id: 'ollama-logs', rx: '^logs/', what: 'Logs of Ollama\'s server.', lose: 'You lose those logs.' }
];

/** Folders inside the home folder. */
const HOME_PLACES = [
  { root: '/.claude/', rules: claude },
  { root: '/.local/share/claude/', rules: [{ id: 'claude-program', rx: '^versions/', basis: 'documented', source: CLAUDE_SETUP, ...program('Claude Code', ' It deletes old versions by itself and keeps the newest.') }] },
  { root: '/.codex/', rules: codex },
  { root: '/.cursor/', rules: cursor },
  { root: '/.gemini/', rules: gemini },
  { root: '/.lmstudio/', rules: lmStudio },
  {
    root: '/.cache/lm-studio/',
    rules: [...lmStudio, { id: 'lmstudio-older-home', rx: '^', type: 'USER_CONTENT', raise: 'HIGH', what: 'In LM Studio\'s own folder of older versions. It is named like a cache but holds your chats, presets, attached files and models.', lose: 'It can be a chat or preset that exists nowhere else.' }]
  },
  { root: '/.ollama/', rules: ollama },
  { root: '/.continue/', rules: [{ id: 'continue-index', rx: '^index/', what: 'An index of your projects Continue searches.', lose: 'Nothing lasting: Continue builds it again.' }] },
  ...TOOL_HOME_PLACES
];

/** Folders below the place a system keeps application data (Application Support, AppData). */
const APP_DATA_PLACES = [
  {
    root: 'claude/',
    rules: [
      { id: 'claude-cowork-session', rx: '^local-agent-mode-sessions/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Files of a Claude desktop session that works in its own folder, its results among them.', lose: 'It can be a result of that session.' },
      { id: 'claude-vm', rx: '^vm_bundles/', type: 'USER_CONTENT', raise: 'HIGH', what: 'The disk of the virtual machine the Claude app runs its work in.', lose: 'The Claude app has to download and set it up again, and what is only on that disk is gone.' },
      { id: 'claude-app-program', rx: '^claude-code(?:-vm)?/', ...program('Claude Code', ' The Claude app keeps its own copy.') },
      { id: 'claude-app-extensions', rx: '^claude extensions(?: settings)?/', type: 'USER_CONTENT', raise: 'HIGH', what: 'An extension you installed in the Claude app, or its settings.', lose: 'The extension stops working until you install it again.' }
    ]
  },
  { root: 'com.openai.chat/', rules: [{ id: 'chatgpt-recordings', rx: '^recordings/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Audio you recorded in ChatGPT.', lose: 'You lose the recording. This may be its only copy.' }] },
  { root: 'ollama/', rules: [{ id: 'ollama-app-db', rx: '^db\\.sqlite(?:-wal|-shm|-journal)?$', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'The database of the Ollama app, with your chats and settings.', lose: 'You lose those chats.' }] },
  {
    root: 'jan/data/',
    rules: [
      { id: 'jan-threads', rx: '^threads/', type: 'SESSION_HISTORY', raise: 'HIGH', what: 'A chat in Jan.', lose: 'You lose that chat.' },
      { id: 'jan-assistants', rx: '^assistants/', type: 'USER_CONTENT', raise: 'PROTECTED', what: 'An assistant set up in Jan.', lose: 'You lose what you set up; it is not made again.' },
      { id: 'jan-engines', rx: '^(?:llamacpp|engines|extensions)/', type: 'USER_CONTENT', raise: 'HIGH', what: 'An engine or extension Jan runs models with.', lose: 'Jan may not run models until it is downloaded again.' },
      { id: 'jan-logs', rx: '^logs/', what: 'Jan\'s logs.', lose: 'You lose those logs.' }
    ]
  },
  ...TOOL_APP_DATA_PLACES
];

/** In the data folder of VS Code and any editor built on it (editor-paths.js names them). */
const EDITOR_PLACES = [
  { id: 'copilot-index', rx: '^user/workspacestorage/([^/]+)/github\\.copilot-chat/local-index[^/]*$', what: 'Copilot\'s index of one project.', lose: 'Nothing lasting: Copilot builds it again.' },
  { id: 'copilot-embeddings', rx: '^user/globalstorage/github\\.copilot-chat/[^/]*embeddings[^/]*$', what: 'Data Copilot downloaded to understand what you ask for.', lose: 'Nothing lasting: it is downloaded again.' },
  { id: 'copilot-chat-resources', rx: '^user/workspacestorage/([^/]+)/github\\.copilot-chat/chat-session-resources/', what: 'Large results of tool calls in a Copilot chat.', lose: 'You lose the full text of those results if you go back to the chat.' },
  { id: 'cursor-retrieval', rx: '^user/workspacestorage/([^/]+)/anysphere\\.cursor-retrieval/', what: 'Cursor\'s index of one project.', lose: 'Nothing lasting: Cursor builds it again.' },
  { id: 'cursor-chat-images', rx: '^user/workspacestorage/([^/]+)/images/', what: 'Pictures you pasted into a chat.', lose: 'You lose the pictures when you look back at the chat. One may be the only copy.' },
  { id: 'cline-browser', rx: '^user/globalstorage/[^/]+/puppeteer/', what: 'A browser an AI extension downloaded for its agent.', lose: 'Nothing lasting: it is downloaded again.' },
  { id: 'editor-made-again', rx: '^(?:cachedprofilesdata|cachedconfigurations|webstorage/[^/]+/cachestorage)/', what: 'A cache of the editor.', lose: 'Nothing lasting: the editor fills it again.' },
  { id: 'editor-installers', rx: '^cachedextensionvsixs/', what: 'Installers of extensions the editor downloaded.', lose: 'Nothing lasting: they are downloaded again when needed.' },
  // An extension's folder is its ID, publisher.name; the editor's own folders have no dot
  { id: 'editor-extension-project', rx: '^user/workspacestorage/[^/]+/[^/.]+\\.[^/]+/', what: 'What one extension keeps for one project. The folder is named after the extension.', lose: 'The extension may have to start over for that project, and something it kept may exist nowhere else.' },
  { id: 'editor-extension-data', rx: '^user/globalstorage/[^/.]+\\.[^/]+/', what: 'What one extension keeps for all projects. The folder is named after the extension.', lose: 'The extension may have to start over, and something it kept may exist nowhere else.' }
];

/** Anywhere below the home folder, in any app built on a browser. */
const ANYWHERE = [
  ...TOOL_ANYWHERE,
  { id: 'claude-cowork-session', rx: '/local-agent-mode-sessions/', type: 'USER_CONTENT', raise: 'HIGH', what: 'Files of a Claude desktop session that works in its own folder, its results among them.', lose: 'It can be a result of that session.' },
  // A store below Library/Caches is the system's to clear, and a real cache
  { id: 'browser-store', rx: '^(?!.*/library/caches/).*/(?:local storage|session storage|indexeddb|shared_proto_db|databases|leveldb|[^/]+\\.leveldb)/', ...BROWSER_STORE },
  { id: 'browser-store', rx: '^(?!.*/library/caches/).*/\\d{6}\\.log$', ...BROWSER_STORE },
  { id: 'browser-store', rx: '^(?!.*/library/caches/).*/(?:cookies|login data(?: for account)?|web data)(?:-journal|-wal|-shm)?$', ...BROWSER_STORE },
  { id: 'crash-reports', rx: '/crashpad/', what: 'Crash reports of the app.', lose: 'You lose those reports.' }
];

const ready = (rules) => rules.map((r) => Object.freeze({ basis: 'known', source: null, sweep: null, sweepNote: null, record: false, type: null, raise: null, ...r, rx: new RegExp(r.rx) }));
const HOME = HOME_PLACES.map((g) => ({ root: g.root, rules: ready(g.rules) }));
const APP_DATA = APP_DATA_PLACES.map((g) => ({ root: g.root, rules: ready(g.rules) }));
const EDITOR = ready(EDITOR_PLACES);
const GENERIC = ready(ANYWHERE);
// A Microsoft Store app's data folders are inside its package's own folder
const APP_DATA_ROOT = /^\/(?:library\/application support|appdata\/local\/packages\/[^/]+\/localcache\/(?:roaming|local)|appdata\/(?:roaming|local)|\.config|\.local\/share)\//;
const EDITOR_DATA = /^(?:code|code - insiders|vscodium|vscodium - insiders|cursor|windsurf|devin|trae|kiro|antigravity|antigravity ide)\//;

function* candidates(lowerPath) {
  for (const { root, rules } of HOME) if (lowerPath.startsWith(root)) yield [rules, lowerPath.slice(root.length)];
  const data = APP_DATA_ROOT.exec(lowerPath);
  if (data) {
    const rest = lowerPath.slice(data[0].length);
    for (const { root, rules } of APP_DATA) if (rest.startsWith(root)) yield [rules, rest.slice(root.length)];
    const editor = EDITOR_DATA.exec(rest);
    if (editor) yield [EDITOR, rest.slice(editor[0].length)];
  }
  yield [GENERIC, lowerPath];
}

/**
 * The place a file is in, or null: `{ rule, sessionId, raise }`. `rule` is the closest one and
 * explains the file; `raise` the first rule that asks for more care (the same, or a general one
 * such as a browser store), or null. `sessionId` is the session's ID where the path names it.
 * `lowerPath` is '/'-separated, lower case and starts below the home folder.
 */
export function knownPlace(lowerPath, { inProject = false } = {}) {
  let found = null;
  for (const [rules, rest] of candidates(lowerPath)) {
    for (const rule of rules) {
      if (rule.unlessProject && inProject) continue;
      const m = rule.rx.exec(rest);
      if (!m) continue;
      found ||= { rule, sessionId: rule.session ? m[1] || null : null, raise: null };
      if (!rule.raise) break; // the next, more general list may still ask for more care
      found.raise = rule;
      return found;
    }
  }
  return found;
}

/** Every rule, for the tests: a place without a source must not claim to be documented. */
export const ALL_PLACES = Object.freeze([...HOME, ...APP_DATA].flatMap((g) => g.rules).concat(EDITOR, GENERIC));

const BY_ID = new Map(ALL_PLACES.map((r) => [r.id, r]));
/** The rule a file's `knownPlace.id` names, or null. */
export const placeById = (id) => BY_ID.get(id) || null;

const IDS = new Map();
/** What is kept with a file: the rule's ID and the session's. Shared between files, of which there can be a million. */
export function placeRef(place) {
  if (!place) return null;
  if (place.sessionId) return { id: place.rule.id, sessionId: place.sessionId };
  if (!IDS.has(place.rule.id)) IDS.set(place.rule.id, Object.freeze({ id: place.rule.id, sessionId: null }));
  return IDS.get(place.rule.id);
}
