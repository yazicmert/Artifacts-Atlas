/**
 * AI extensions of VS Code and the editors built on it: which there are, which the editor has
 * installed, and which folders are versions it replaced.
 *
 * What is installed is read from the editor's own list, `extensions.json` in the folder of its
 * extensions and one per profile (`User/profiles/<id>/extensions.json`): only each entry's ID,
 * version, folder name and install time. Nothing is said when a list is missing, empty or not
 * understood. No extension is ever run or opened.
 */
import fs from 'node:fs';
import path from 'node:path';
import { EDITORS, parseExtensionFolder } from '../classification/editor-paths.js';

/**
 * The AI extensions, by marketplace ID (lower case). An ID that is wrong or gone matches
 * nothing. `elsewhere` is the known profile whose folder in the home holds its sessions.
 */
export const AI_EXTENSIONS = Object.freeze([
  // Copilot Chat works in the editor's own chat view, so that view's files are shown with it
  { key: 'github-copilot', name: 'GitHub Copilot', ids: ['github.copilot', 'github.copilot-chat'], chat: true, builtIn: true },
  { key: 'claude-code', name: 'Claude Code', ids: ['anthropic.claude-code'], elsewhere: 'claude' },
  { key: 'codex', name: 'Codex', ids: ['openai.chatgpt'], elsewhere: 'codex' },
  { key: 'cline', name: 'Cline', ids: ['saoudrizwan.claude-dev'], elsewhere: 'cline' },
  { key: 'roo-code', name: 'Roo Code', ids: ['rooveterinaryinc.roo-cline'] },
  { key: 'kilo-code', name: 'Kilo Code', ids: ['kilocode.kilo-code'], elsewhere: 'kilo' },
  { key: 'continue', name: 'Continue', ids: ['continue.continue'], elsewhere: 'continue' },
  { key: 'gemini', name: 'Gemini Code Assist', ids: ['google.geminicodeassist', 'google.gemini-cli-vscode-ide-companion'] },
  { key: 'amazon-q', name: 'Amazon Q', ids: ['amazonwebservices.amazon-q-vscode'] },
  { key: 'windsurf-plugin', name: 'Windsurf Plugin (Codeium)', ids: ['codeium.codeium'] },
  { key: 'augment', name: 'Augment', ids: ['augment.vscode-augment'] },
  { key: 'cody', name: 'Cody', ids: ['sourcegraph.cody-ai'] },
  { key: 'amp', name: 'Amp', ids: ['sourcegraph.amp'] },
  { key: 'tabnine', name: 'Tabnine', ids: ['tabnine.tabnine-vscode'] },
  { key: 'supermaven', name: 'Supermaven', ids: ['supermaven.supermaven'] },
  { key: 'qodo', name: 'Qodo Gen', ids: ['codium.codium'] },
  { key: 'blackbox', name: 'Blackbox AI', ids: ['blackboxapp.blackbox', 'blackboxapp.blackboxagent'] },
  { key: 'zencoder', name: 'Zencoder', ids: ['zencoderai.zencoder'] },
  { key: 'lingma', name: 'Lingma', ids: ['alibaba-cloud.tongyi-lingma'] },
  { key: 'qwen-code', name: 'Qwen Code', ids: ['qwenlm.qwen-code-vscode-ide-companion'], elsewhere: 'qwen' },
  { key: 'opencode', name: 'OpenCode', ids: ['sst-dev.opencode'], elsewhere: 'opencode' },
  { key: 'codegpt', name: 'CodeGPT', ids: ['danielsanmedium.dscodegpt'] },
  { key: 'huggingface', name: 'llm-vscode', ids: ['huggingface.huggingface-vscode'] },
  { key: 'intellicode', name: 'IntelliCode', ids: ['visualstudioexptteam.vscodeintellicode', 'visualstudioexptteam.intellicode-api-usage-examples'] },
  { key: 'ai-toolkit', name: 'AI Toolkit', ids: ['ms-windows-ai-studio.windows-ai-studio'] }
]);

const BY_ID = new Map(AI_EXTENSIONS.flatMap((e) => e.ids.map((id) => [id, e])));
export const CHAT_VIEW_OWNER = AI_EXTENSIONS.find((e) => e.chat);

/** The AI extension with this marketplace ID, or null. */
export function aiExtensionById(id) {
  return BY_ID.get(String(id || '').toLowerCase()) || null;
}

const MAX_LIST_BYTES = 8 * 1024 * 1024;
/** A window opened before an update may still run the version it replaced. */
const REPLACED_FOR_MS = 24 * 60 * 60 * 1000;

function lstatSafe(p) {
  try {
    return fs.lstatSync(p, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}

function realFolder(p) {
  return lstatSafe(p)?.isDirectory() || false;
}

function namesIn(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/** An extensions.json as `[{ id, folder, installedAt }]`, or null when it is not understood. */
function readList(file) {
  const st = lstatSafe(file);
  if (!st || !st.isFile() || st.size > MAX_LIST_BYTES) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const e of raw) {
    const id = e?.identifier?.id;
    const at = typeof e?.relativeLocation === 'string' ? e.relativeLocation : typeof e?.location?.path === 'string' ? e.location.path : null;
    // One entry that cannot be placed could be the one using a folder: nothing is said then
    if (typeof id !== 'string' || !at) return null;
    const folder = at.split(/[\\/]/).filter(Boolean).pop();
    if (!folder) return null;
    const installedAt = Number(e?.metadata?.installedTimestamp);
    out.push({ id: id.toLowerCase(), folder: folder.toLowerCase(), installedAt: Number.isFinite(installedAt) ? installedAt : null });
  }
  return out;
}

/**
 * The extensions of each editor whose folders are among `dataDirs` (folders the scan may read):
 * `{ home, dir, known, installed: Set of IDs, replaced: Set of real folder paths }`. `known` is
 * false when a list could not be read; then nothing is called replaced or not installed.
 * A folder is replaced when its extension is in the list with another folder that is there, no
 * list names it, and both it and the version in use have been there for more than a day.
 */
export function readInstalledExtensions(dataDirs, { now = Date.now() } = {}) {
  const dirs = [...new Set((dataDirs || []).filter(Boolean))].filter(realFolder);
  const editors = [];
  for (const homeDir of dirs) {
    const editor = EDITORS.find((e) => e.home === path.basename(homeDir).toLowerCase());
    const dir = path.join(homeDir, 'extensions');
    if (!editor || !realFolder(dir)) continue;
    const result = { home: editor.home, dir, known: false, installed: new Set(), replaced: new Set() };
    editors.push(result);
    let realDir = dir;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      // Named as it was found
    }
    const lists = [readList(path.join(dir, 'extensions.json'))];
    const dataDir = dirs.find((d) => path.basename(d).toLowerCase() === editor.data);
    const profiles = dataDir ? path.join(dataDir, 'User', 'profiles') : null;
    // A profile that has a list of its own; one without uses the default's
    for (const id of profiles && realFolder(profiles) ? namesIn(profiles) : []) {
      const file = path.join(profiles, id, 'extensions.json');
      if (lstatSafe(file)) lists.push(readList(file));
    }
    // Without the data folder its profiles cannot be seen, so nothing is said either
    if (!dataDir || !lists[0]?.length || lists.some((l) => l === null)) continue;
    result.known = true;
    const entries = lists.flat();
    const named = new Set(entries.map((e) => e.folder));
    for (const e of entries) result.installed.add(e.id);
    const folders = namesIn(dir);
    const present = new Map(folders.map((f) => [f.toLowerCase(), f]));
    for (const name of folders) {
      const parsed = parseExtensionFolder(name);
      if (!parsed || named.has(name.toLowerCase())) continue;
      // A version just unpacked is not in the list yet
      const own = lstatSafe(path.join(dir, name));
      if (!own || now - Math.max(own.mtimeMs, own.ctimeMs) <= REPLACED_FOR_MS) continue;
      const settled = entries.some((e) => {
        if (e.id !== parsed.id || !present.has(e.folder)) return false;
        const since = e.installedAt ?? lstatSafe(path.join(dir, present.get(e.folder)))?.mtimeMs;
        return Number.isFinite(since) && now - since > REPLACED_FOR_MS;
      });
      if (settled) result.replaced.add(path.join(realDir, name));
    }
  }
  return editors;
}

/** AI extensions with a folder in these editor homes or storage, by folder names only (for the app list). */
export function aiExtensionsIn(dirs) {
  const found = new Map();
  for (const dir of dirs || []) {
    if (!realFolder(dir)) continue;
    const names = [
      ...(realFolder(path.join(dir, 'extensions')) ? namesIn(path.join(dir, 'extensions')).map((n) => parseExtensionFolder(n)?.id) : []),
      ...(realFolder(path.join(dir, 'User', 'globalStorage')) ? namesIn(path.join(dir, 'User', 'globalStorage')) : [])
    ];
    for (const id of names) {
      const ext = aiExtensionById(id);
      if (ext) found.set(ext.key, ext);
    }
  }
  return AI_EXTENSIONS.filter((e) => found.has(e.key));
}
