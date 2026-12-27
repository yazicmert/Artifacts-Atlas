/**
 * Where an AI app's skills came from, for Wrapped: the plugin marketplaces they were installed
 * from (Claude Code's `plugins/known_marketplaces.json` and `plugins/installed_plugins.json`),
 * the skills kept in the app's own `skills` folder (a Git clone's `origin`, a linked folder, or
 * added by hand), and a project's own.
 *
 * Read only, static: two small JSON files, folder names, `SKILL.md` presence (lstat) and a
 * skill folder's `.git/config`. Nothing is run, no link is followed and nothing is fetched.
 * Every folder read must be inside one of the given config or project folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { lstatOrNull } from '../platform/lstat-or-null.js';
import { readSmallFile, readSmallJson } from '../platform/small-file.js';
import { linuxPathMapper } from '../platform/wsl.js';
import { marketplaceSource, originOf, sourceOfAddress } from './skill-address.js';

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_GIT_CONFIG_BYTES = 64 * 1024;
const MAX_SKILLS_PER_FOLDER = 500;

/** `path.relative`, since Windows records a folder with capitals and small letters mixed. */
export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** A real folder inside `home` (no link anywhere on the way, checked with realpath). */
function realFolderInside(dir, home) {
  if (!lstatOrNull(dir)?.isDirectory()) return false;
  try {
    return isInside(fs.realpathSync(dir), fs.realpathSync(home));
  } catch {
    return false;
  }
}

/**
 * The skills directly in a folder that is really inside `home`: `{ name, dir, linked }`. A linked
 * one, put there by a tool, is known by its name alone; any other holds a SKILL.md.
 */
function skillsIn(folder, home) {
  if (!realFolderInside(folder, home)) return [];
  let names;
  try {
    names = fs.readdirSync(folder).filter((name) => !name.startsWith('.')).sort().slice(0, MAX_SKILLS_PER_FOLDER);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, dir: path.join(folder, name), linked: Boolean(lstatOrNull(path.join(folder, name))?.isSymbolicLink()) }))
    .filter(({ dir, linked }) => linked || (lstatOrNull(dir)?.isDirectory() && lstatOrNull(path.join(dir, 'SKILL.md'))?.isFile()));
}

/** The plugins of Claude Code's list: `{ name, marketplace, folders }`. */
function installedPlugins(list) {
  return Object.entries(Object(Object(list).plugins)).map(([key, value]) => {
    const at = key.lastIndexOf('@');
    // Version 1 has one object for a plugin, version 2 a list of installs (user, project, …)
    const installs = Array.isArray(value) ? value : [value];
    return {
      name: at > 0 ? key.slice(0, at) : key,
      marketplace: at > 0 ? key.slice(at + 1) : null,
      folders: installs.map((install) => install?.installPath).filter((p) => p && typeof p === 'string')
    };
  });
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

/** A skill's name as it is compared: an app calls `release-notes` also "Release Notes". */
export const skillKey = (name) => String(name).toLowerCase().replace(/[\s_]+/g, '-');

class Sources {
  #byId = new Map();
  /** By the name a skill is called by; the first source found has it. */
  sourceOfSkill = new Map();

  get({ kind, label }, id = `${kind}:${label}`) {
    if (!this.#byId.has(id)) this.#byId.set(id, { id, kind, label, skills: 0, plugins: 0, skillNames: [] });
    return this.#byId.get(id);
  }

  add(source, name) {
    if (source.skillNames.includes(name)) return;
    source.skills += 1;
    source.skillNames.push(name);
    if (!this.sourceOfSkill.has(skillKey(name))) this.sourceOfSkill.set(skillKey(name), source.id);
  }

  list() {
    return [...this.#byId.values()].sort((a, b) => b.skills - a.skills || b.plugins - a.plugins || a.label.localeCompare(b.label));
  }
}

/** Plugins, by the marketplace they were installed from. */
function addPlugins(sources, home) {
  const dir = path.join(home, 'plugins');
  if (!realFolderInside(dir, home)) return;
  const marketplaces = Object(readSmallJson(path.join(dir, 'known_marketplaces.json'), MAX_JSON_BYTES));
  // Claude Code inside WSL records Linux paths: read as the Windows paths to the same folders
  const asHere = linuxPathMapper(home) || ((p) => p);
  for (const { name, marketplace, folders } of installedPlugins(readSmallJson(path.join(dir, 'installed_plugins.json'), MAX_JSON_BYTES))) {
    const { kind, label } = marketplaceSource(marketplace && marketplaces[marketplace]);
    const source = sources.get({ kind, label: label || (marketplace ? `Marketplace ${marketplace}` : 'Unknown source') });
    source.plugins += 1;
    for (const folder of folders.map(asHere)) {
      if (!isInside(path.resolve(folder), home)) continue;
      for (const skill of skillsIn(path.join(folder, 'skills'), home)) if (!skill.linked) sources.add(source, `${name}:${skill.name}`);
    }
  }
}

/** Skills kept in the app's own skills folder. */
function addOwnSkills(sources, home) {
  for (const { name, dir, linked } of skillsIn(path.join(home, 'skills'), home)) {
    const origin = linked ? null : originOf(readSmallFile(path.join(dir, '.git', 'config'), MAX_GIT_CONFIG_BYTES));
    const source = origin
      ? sources.get(sourceOfAddress(origin))
      : linked
        ? sources.get({ kind: 'linked', label: 'Linked from another folder' }, 'linked')
        : sources.get({ kind: 'own', label: 'Added to the skills folder' }, 'own');
    sources.add(source, name);
  }
}

/**
 * @param {string[]} configHomes the app's config folders (~/.claude and its siblings, ~/.codex)
 * @param {{projectSkillFolders?: {index: number, name: string, root: string, dir: string}[]}} options
 *   a project's own skills folder, read only when it is inside its project folder; `index` is
 *   the project's place in the list skillUseBySource gets, so its id never carries a path
 * @returns {{sources: Array<{id:string, kind:string, label:string, skills:number, plugins:number, skillNames:string[]}>, sourceOfSkill: Map<string,string>}}
 */
export function readSkillSources(configHomes, { projectSkillFolders = [] } = {}) {
  const sources = new Sources();
  for (const home of (configHomes || []).filter((dir) => dir && realFolderInside(dir, dir))) {
    addPlugins(sources, home);
    addOwnSkills(sources, home);
  }
  for (const { index, name, root, dir } of projectSkillFolders) {
    if (!root || !dir || !isInside(path.resolve(dir), path.resolve(root)) || !realFolderInside(dir, root)) continue;
    const source = sources.get({ kind: 'project', label: name || 'A project' }, `project:${index}`);
    for (const skill of skillsIn(dir, root)) sources.add(source, skill.name);
  }
  return { sources: sources.list(), sourceOfSkill: sources.sourceOfSkill };
}
