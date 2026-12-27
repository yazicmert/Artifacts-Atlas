/** Skill uses joined to where the skills came from, for Wrapped. Names, counts and places in a list only. */
import { isInside, skillKey } from './skill-sources.js';

const SHOWN_NAMES = 40;
// Codex unpacks the skills it comes with into skills/.system
const CODEX_OWN = /[\\/]skills[\\/]\.system[\\/]/;

const BUILT_IN = { id: 'builtin', kind: 'builtin', label: 'Built into the app' };
const NOT_FOUND = { id: 'none', kind: 'none', label: 'Built in, or not installed now' };

/** The innermost project a skill was loaded from; -1 for none, and for the app's own folders, also where the home folder is a project. */
function projectOf(where, projects, homes) {
  if (typeof where !== 'string' || homes.some((home) => isInside(where, home))) return -1;
  let found = -1;
  projects.forEach((project, i) => {
    if (project?.path && isInside(where, project.path) && (found < 0 || project.path.length > projects[found].path.length)) found = i;
  });
  return found;
}

/** The source that has a skill of this name; a plugin's skill may be called by its own name alone. */
function installedAs(name, sourceOfSkill) {
  const key = skillKey(name);
  if (sourceOfSkill.has(key) || key.includes(':')) return sourceOfSkill.get(key);
  return sourceOfSkill.get([...sourceOfSkill.keys()].find((k) => k.endsWith(`:${key}`)));
}

/** Whether one of the names used (`skillKey`) is this skill's. */
const isNamedIn = (used, name) => {
  const key = skillKey(name);
  return used.has(key) || (key.includes(':') && used.has(key.slice(key.indexOf(':') + 1)));
};

/**
 * Per source, how many times its skills were used. A skill the app loaded from inside itself
 * (`bundled`) counts under "Built into the app", one loaded from a project's folder under that
 * project (from the path the app recorded; the project folder is not read), any other under the
 * source that has its name. A use whose skill is in no source counts under "not installed now".
 * Each installed source also says which of its skills no use in these sessions names
 * (`unused`, `unusedNames`).
 *
 * @param {{name: string, calls: number, where?: string|null}[]} skillCalls
 * @param {{sources: object[], sourceOfSkill: Map<string, string>}} installed  from readSkillSources
 * @param {{projects?: {name: string, path: string}[], homes?: string[]}} options `homes`: the app's config folders
 */
export function skillUseBySource(skillCalls, { sources, sourceOfSkill }, { projects = [], homes = [] } = {}) {
  const all = new Map(sources.map((s) => [s.id, { ...s, calls: 0 }]));
  const usedAnywhere = new Set();
  const usedInProject = new Map();

  for (const { name, calls, where = null } of skillCalls.filter((c) => c.calls > 0)) {
    const isBuiltIn = where === 'bundled' || CODEX_OWN.test(where || '');
    const at = isBuiltIn ? -1 : projectOf(where, projects, homes);
    // Named by its place in the list: the id goes to the window, a path must not
    const project = at >= 0 && { id: `project:${at}`, kind: 'project', label: projects[at].name || 'A project' };
    const source = isBuiltIn ? BUILT_IN : project || all.get(installedAs(name, sourceOfSkill)) || NOT_FOUND;
    if (!all.has(source.id)) all.set(source.id, { ...source, skills: 0, plugins: 0, skillNames: [], calls: 0, isInstalled: false });
    const entry = all.get(source.id);
    entry.calls += calls;
    // Known from its uses alone
    if (entry.isInstalled === false && !entry.skillNames.includes(name)) {
      entry.skillNames.push(name);
      if (entry.kind !== 'none') entry.skills += 1;
    }
    if (project) usedInProject.set(project.id, (usedInProject.get(project.id) || new Set()).add(skillKey(name)));
    else usedAnywhere.add(skillKey(name));
  }

  return [...all.values()].map(({ isInstalled = true, ...source }) => {
    const isUsed = (name) => isNamedIn(usedAnywhere, name) || isNamedIn(usedInProject.get(source.id) || new Set(), name);
    const unused = isInstalled ? source.skillNames.filter((name) => !isUsed(name)) : [];
    return { ...source, skillNames: source.skillNames.slice(0, SHOWN_NAMES), unused: unused.length, unusedNames: unused.slice(0, SHOWN_NAMES) };
  });
}
