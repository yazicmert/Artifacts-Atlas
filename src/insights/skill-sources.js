/**
 * Where an AI app's skills came from, for Wrapped: the plugin marketplaces they were installed
 * from (Claude Code's `plugins/known_marketplaces.json` and `plugins/installed_plugins.json`),
 * and the skills kept in the app's own `skills` folder (a Git clone's `origin`, a linked folder,
 * or added by hand).
 *
 * Read only, static: two small JSON files, folder names, `SKILL.md` presence (lstat) and a
 * skill folder's `.git/config`. Nothing is run, no link is followed and nothing is fetched.
 * Addresses are shown without credentials, query strings or fragments. Every folder read must
 * be inside one of the given config folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { linuxPathMapper } from '../platform/wsl.js';

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_GIT_CONFIG_BYTES = 64 * 1024;
const MAX_SKILLS_PER_FOLDER = 500;

function lstat(p) {
  try {
    return fs.lstatSync(p, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}

function readSmallFile(p, limit) {
  const st = lstat(p);
  if (!st || !st.isFile() || st.size > limit) return null;
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function readJson(p) {
  const text = readSmallFile(p, MAX_JSON_BYTES);
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A real folder inside `home` (no link anywhere on the way, checked with realpath). */
function realFolderInside(dir, home) {
  const st = lstat(dir);
  if (!st || !st.isDirectory()) return false;
  try {
    return isInside(fs.realpathSync(dir), fs.realpathSync(home));
  } catch {
    return false;
  }
}

/**
 * An address as it may be shown: no user name, password or token, no query or fragment.
 * GitHub addresses become `owner/repo`.
 */
export function cleanSourceAddress(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  // scp-like git address: git@host:owner/repo.git
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(s);
  if (scp) s = `https://${scp[1]}/${scp[2]}`;
  let host = null;
  let pathname = null;
  try {
    const u = new URL(s);
    if (!/^(https?|ssh|git|git\+ssh|git\+https):$/.test(u.protocol)) return null;
    host = u.hostname.toLowerCase();
    pathname = decodeURIComponent(u.pathname);
  } catch {
    // owner/repo shorthand
    if (/^[\w.-]+\/[\w.-]+$/.test(s)) return { host: 'github.com', repo: s.replace(/\.git$/, ''), label: s.replace(/\.git$/, '') };
    return null;
  }
  const parts = pathname.replace(/\.git$/, '').split('/').filter(Boolean).slice(0, 4);
  const repo = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts.join('/');
  if (host === 'github.com' && parts.length >= 2) return { host, repo, label: repo };
  return { host, repo: repo || null, label: [host, ...parts].join('/') };
}

function marketplaceSource(entry) {
  const src = entry && typeof entry === 'object' ? entry.source : null;
  if (!src || typeof src !== 'object') return { kind: 'unknown', label: null };
  const kind = String(src.source || '').toLowerCase();
  if (kind === 'github' && typeof src.repo === 'string') {
    const c = cleanSourceAddress(src.repo);
    return { kind: 'github', label: c ? c.label : null };
  }
  if ((kind === 'git' || kind === 'url') && typeof src.url === 'string') {
    const c = cleanSourceAddress(src.url);
    return { kind: c && c.host === 'github.com' ? 'github' : kind, label: c ? c.label : null };
  }
  if (kind === 'directory' || kind === 'file') {
    const p = typeof src.path === 'string' ? src.path : null;
    return { kind: 'local', label: p ? `Local folder ${path.basename(p)}` : 'Local folder' };
  }
  return { kind: 'unknown', label: null };
}

/** Skill folders (holding a SKILL.md) directly inside `dir`, by name. */
function skillNamesIn(dir, home) {
  if (!realFolderInside(dir, home)) return [];
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (out.length >= MAX_SKILLS_PER_FOLDER) break;
    if (name.startsWith('.')) continue;
    const st = lstat(path.join(dir, name));
    if (!st || !st.isDirectory()) continue;
    const skill = lstat(path.join(dir, name, 'SKILL.md'));
    if (skill && skill.isFile()) out.push(name);
  }
  return out;
}

function gitOrigin(dir) {
  const text = readSmallFile(path.join(dir, '.git', 'config'), MAX_GIT_CONFIG_BYTES);
  if (!text) return null;
  const m = /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/.exec(text);
  return m ? cleanSourceAddress(m[1]) : null;
}

function pluginEntries(installed) {
  const plugins = installed && typeof installed.plugins === 'object' && installed.plugins ? installed.plugins : {};
  const out = [];
  for (const [key, value] of Object.entries(plugins)) {
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    const marketplace = at > 0 ? key.slice(at + 1) : null;
    // version 1: one object; version 2: a list of installs (user, project, …)
    const installs = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
    const paths = installs.map((i) => (i && typeof i.installPath === 'string' ? i.installPath : null)).filter(Boolean);
    out.push({ name, marketplace, installPaths: paths });
  }
  return out;
}

/**
 * Folders whose `skills` folder an application without an adapter reads, by its known profile.
 * Antigravity: `~/.gemini/config/skills` (its documentation), and the older `skills` folders
 * below its own folders, which it still reads. Codex: `~/.agents/skills` (its own folder's
 * `skills` is the older place).
 */
const SKILL_HOMES = {
  gemini: ['.gemini/config', '.gemini/antigravity', '.gemini/antigravity-ide', '.gemini/antigravity-cli', '.gemini'],
  codex: ['.agents']
};

export function skillHomesOfProfile(profileId, homeDir) {
  return Object.hasOwn(SKILL_HOMES, String(profileId)) ? SKILL_HOMES[profileId].map((rel) => path.join(homeDir, ...rel.split('/'))) : [];
}

/**
 * @param {string[]} configHomes the app's config folders (~/.claude and its siblings, ~/.codex)
 * @param {{projectSkillFolders?: {index: number, name: string, root: string, dir: string}[]}} options
 *   a project's own skills folder, read only when it is inside its project folder; `index` is
 *   the project's place in the list skillUseBySource gets, so its id never carries a path
 * @returns {{sources: Array<{id:string, kind:string, label:string, skills:number, plugins:number, skillNames:string[]}>, sourceOfSkill: Record<string,string>}}
 */
export function readSkillSources(configHomes, { projectSkillFolders = [] } = {}) {
  const sources = new Map();
  const sourceOfSkill = {};
  const sourceFor = (id, kind, label) => {
    let s = sources.get(id);
    if (!s) {
      s = { id, kind, label, skills: 0, plugins: 0, skillNames: [], invokeNames: [] };
      sources.set(id, s);
    }
    return s;
  };
  const addSkill = (source, invokeName, shownName = invokeName) => {
    if (source.skillNames.includes(shownName)) return;
    source.skills += 1;
    source.skillNames.push(shownName);
    source.invokeNames.push(invokeName);
    if (!(invokeName in sourceOfSkill)) sourceOfSkill[invokeName] = source.id;
  };

  for (const home of configHomes || []) {
    if (!home || !realFolderInside(home, home)) continue;
    // Plugins, by the marketplace they were installed from
    const pluginsDir = path.join(home, 'plugins');
    if (realFolderInside(pluginsDir, home)) {
      const marketplaces = readJson(path.join(pluginsDir, 'known_marketplaces.json')) || {};
      const installed = readJson(path.join(pluginsDir, 'installed_plugins.json'));
      for (const plugin of pluginEntries(installed)) {
        const m = plugin.marketplace ? marketplaceSource(marketplaces[plugin.marketplace]) : { kind: 'unknown', label: null };
        const label = m.label || (plugin.marketplace ? `Marketplace ${plugin.marketplace}` : 'Unknown source');
        const source = sourceFor(`${m.kind}:${label}`, m.kind, label);
        source.plugins += 1;
        // Claude Code inside WSL records Linux paths: read as the Windows paths to the same folders
        const fromLinux = linuxPathMapper(home);
        for (const recorded of plugin.installPaths) {
          const installPath = fromLinux ? fromLinux(recorded) : recorded;
          if (!isInside(path.resolve(installPath), home)) continue;
          for (const skill of skillNamesIn(path.join(installPath, 'skills'), home)) addSkill(source, `${plugin.name}:${skill}`);
        }
      }
    }
    // Skills kept in the app's own skills folder
    const skillsDir = path.join(home, 'skills');
    if (realFolderInside(skillsDir, home)) {
      let names = [];
      try {
        names = fs.readdirSync(skillsDir).sort().slice(0, MAX_SKILLS_PER_FOLDER);
      } catch {
        names = [];
      }
      for (const name of names) {
        if (name.startsWith('.')) continue;
        const dir = path.join(skillsDir, name);
        const st = lstat(dir);
        if (!st) continue;
        if (st.isSymbolicLink()) {
          // Installed by a tool that links skills in; the link is not followed
          addSkill(sourceFor('linked', 'linked', 'Linked from another folder'), name);
          continue;
        }
        if (!st.isDirectory()) continue;
        const skillFile = lstat(path.join(dir, 'SKILL.md'));
        if (!skillFile || !skillFile.isFile()) continue;
        const origin = gitOrigin(dir);
        if (origin) addSkill(sourceFor(`${origin.host === 'github.com' ? 'github' : 'git'}:${origin.label}`, origin.host === 'github.com' ? 'github' : 'git', origin.label), name);
        else addSkill(sourceFor('own', 'own', 'Added to the skills folder'), name);
      }
    }
  }
  // A project's own skills (`.claude/skills` for Claude Code), only in project folders the scan
  // was allowed to walk; a source per project, named by its place in the list the caller gave
  for (const { index, name, root, dir } of projectSkillFolders) {
    if (!root || !dir || !isInside(path.resolve(dir), path.resolve(root)) || !realFolderInside(dir, root)) continue;
    const source = sourceFor(`project:${index}`, 'project', name || 'A project');
    let names = [];
    try {
      names = fs.readdirSync(dir).sort().slice(0, MAX_SKILLS_PER_FOLDER);
    } catch {
      names = [];
    }
    for (const skill of names) {
      if (skill.startsWith('.')) continue;
      const st = lstat(path.join(dir, skill));
      if (!st) continue;
      // A linked skill is listed by its name; the link is not followed
      if (st.isSymbolicLink()) {
        addSkill(source, skill);
        continue;
      }
      if (!st.isDirectory()) continue;
      const skillFile = lstat(path.join(dir, skill, 'SKILL.md'));
      if (skillFile && skillFile.isFile()) addSkill(source, skill);
    }
  }
  const list = [...sources.values()]
    .map((s) => ({ ...s, skillNames: s.skillNames.slice(0, 40) }))
    .sort((a, b) => b.skills - a.skills || b.plugins - a.plugins || a.label.localeCompare(b.label));
  return { sources: list, sourceOfSkill };
}

/**
 * Skill uses joined to their sources: per source, how many times its skills were used.
 * A skill the app loaded from inside itself (`bundled`) counts under "Built into the app", one
 * loaded from a project's folder under that project (from the path the app recorded; the
 * project folder is not read). A use whose skill is in no source counts under "Not found now".
 * Each installed source also says which of its skills no use in these sessions names
 * (`unused`, `unusedNames`): installed but not used in the period.
 *
 * @param {{name: string, calls: number, where?: string|null}[]} skillCalls
 * @param {{sources: object[], sourceOfSkill: object}} installed  from readSkillSources
 * @param {{projects?: {name: string, path: string}[]}} options
 */
export function skillUseBySource(skillCalls, { sources, sourceOfSkill }, { projects = [] } = {}) {
  // Installed skills no use in these sessions names: matched like the uses below, by the name
  // the app calls a skill by (a plugin's skill also by its own name), case and -/_/space aside
  const norm = (n) => String(n).toLowerCase().replace(/[\s_]+/g, '-');
  const usedNames = new Set(skillCalls.filter((c) => c.calls > 0).map((c) => norm(c.name)));
  const isUsed = (invokeName) => {
    const n = norm(invokeName);
    return usedNames.has(n) || (n.includes(':') && usedNames.has(n.slice(n.indexOf(':') + 1)));
  };
  const bySource = new Map(
    sources.map((s) => {
      const { invokeNames = [], ...rest } = s;
      const unused = invokeNames.filter((n) => !isUsed(n));
      return [s.id, { ...rest, calls: 0, unused: unused.length, unusedNames: unused.slice(0, 40) }];
    })
  );
  const extra = new Map();
  const extraSource = (id, kind, label) => {
    let s = extra.get(id);
    if (!s) {
      s = { id, kind, label, skills: 0, plugins: 0, skillNames: [], calls: 0, unused: 0, unusedNames: [] };
      extra.set(id, s);
    }
    return s;
  };
  const addTo = (s, name, calls) => {
    s.calls += calls;
    if (!s.skillNames.includes(name)) {
      s.skills += s.kind === 'none' ? 0 : 1;
      if (s.skillNames.length < 40) s.skillNames.push(name);
    }
  };
  for (const { name, calls, where = null } of skillCalls) {
    if (!(calls > 0)) continue;
    // Codex unpacks the skills it comes with into skills/.system
    if (where === 'bundled' || (typeof where === 'string' && /[\\/]skills[\\/]\.system[\\/]/.test(where))) {
      addTo(extraSource('builtin', 'builtin', 'Built into the app'), name, calls);
      continue;
    }
    let id = sourceOfSkill[name];
    if (!id && !name.includes(':')) {
      // A plugin skill may be called by its own name alone
      const match = Object.keys(sourceOfSkill).find((k) => k.endsWith(`:${name}`));
      if (match) id = sourceOfSkill[match];
    }
    if (id && bySource.has(id)) {
      bySource.get(id).calls += calls;
      continue;
    }
    const at = typeof where === 'string' ? projects.findIndex((p) => p && p.path && isInside(where, p.path)) : -1;
    if (at >= 0) {
      // Named by its place in the list: the id goes to the window, a path must not
      const own = bySource.get(`project:${at}`);
      if (own) own.calls += calls;
      else addTo(extraSource(`project:${at}`, 'project', projects[at].name || 'A project'), name, calls);
      continue;
    }
    addTo(extraSource('none', 'none', 'Built in, or not installed now'), name, calls);
  }
  const list = [...bySource.values()];
  for (const s of extra.values()) list.push(s);
  return list;
}
