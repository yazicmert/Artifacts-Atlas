/**
 * Folder names inside an AI app's own data folder that say what the files below them are.
 * One list for the classifier and the suggested cleanup, so they never disagree.
 */

/** Where people keep things in an app's folder: skills, agents, commands, memory, backups, plug-ins. */
export const KEPT_FOLDERS = new Set(['backups', 'backup', 'skills', 'plugins', 'agents', 'commands', 'memory', 'settings', 'projects', 'sessions', 'prompts', 'rules', 'worktrees', 'scratch', 'attachments', 'conversations', 'automations', 'hooks', 'themes', 'outputs']);

/** Folders whose contents the app makes again: temporary files, caches and logs. */
export const REMADE_FOLDERS = new Set([
  'tmp', '.tmp', 'temp', '.temp', 'cache', '.cache', 'caches', 'code cache', 'gpucache', 'shadercache',
  'dawncache', 'grshadercache', 'log', 'logs', 'crashpad', 'crashes'
]);

/** Such a folder by its name: those above, and an app's own log folder (`server-logs`). */
export const isRemadeFolder = (name) => REMADE_FOLDERS.has(name) || /[-_]logs?$/.test(name);

/** The dot-folders AI coding tools keep in the home folder. */
export const AI_APP_HOMES = [
  'claude', 'codex', 'cursor', 'gemini', 'antigravity', 'antigravity-ide', 'windsurf', 'codeium', 'continue', 'kiro', 'trae', 'trae-cn', 'aider', 'agents',
  'qwen', 'cline', 'copilot', 'factory', 'augment', 'kimi', 'kimi-code', 'vibe', 'pi', 'openclaw', 'clawdbot', 'moltbot', 'moldbot', 'grok', 'openhands',
  'hermes', 'iflow', 'codebuddy', 'qoder', 'qoder-cn', 'junie', 'letta', 'warp', 'cherrystudio'
];

/** A plug-in or extension installed in one of them, or in an editor. */
export const PLUGIN_FOLDER_RX = new RegExp(`/\\.(?:${[...AI_APP_HOMES, 'vscode', 'vscode-insiders', 'vscode-oss', 'vscode-oss-insiders'].join('|')})/(?:plugins|extensions)/`);

const homeSegment = `/\\.(?:${AI_APP_HOMES.join('|')})/`;
// Built once: the classifier asks for every file (no 'g' flag, so they keep no state)
const KEPT_FOLDER_RX = new RegExp(`${homeSegment}([^/]+)/`);
const APP_HOME_TOP_LEVEL_RX = new RegExp(`${homeSegment}[^/]+$`);

/** What a folder that people keep things in holds, by its name. */
const KEPT_DESCRIPTIONS = {
  skills: 'Skills you added to the app',
  agents: 'Agents you defined for the app',
  commands: 'Commands you defined for the app',
  memory: 'Memory the app keeps for you',
  rules: 'Rules you set for the app',
  prompts: 'Prompts you saved in the app',
  backups: 'Backups the app made of your settings',
  backup: 'Backups the app made of your settings'
};

/**
 * For a '/'-separated lower-case path: the kept folder right below an AI app's home folder
 * (`~/.claude/skills/...` gives 'skills'), or null.
 */
export function keptFolderInAppHome(lowerPath) {
  const m = KEPT_FOLDER_RX.exec(lowerPath);
  // OpenClaw's `agents` holds its sessions and sign-ins, not agents the person defined (known-places-tools.js)
  if (m && m[1] === 'agents' && /\/\.(?:openclaw|clawdbot|moltbot|moldbot)\/agents\/$/.test(lowerPath.slice(0, m.index + m[0].length))) return null;
  return m && KEPT_DESCRIPTIONS[m[1]] ? m[1] : null;
}

export function keptFolderDescription(name) {
  return KEPT_DESCRIPTIONS[name] || null;
}

/** True for a file directly in an AI app's home folder (`~/.claude/x.json`): its settings and state. */
export function isAppHomeTopLevelFile(lowerPath) {
  return APP_HOME_TOP_LEVEL_RX.test(lowerPath);
}
