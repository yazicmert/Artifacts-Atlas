/**
 * Names for project folders as Wrapped shows them. Folders with the same name (a copy, a moved
 * project) get the folders above them until they differ: "dev/shop" and "old/shop". Folder
 * names only, never a full path.
 *
 * @param {Array<{id:string, name:string, canonicalPath:string}>} projects
 * @returns {Map<string, string>} name by id
 */
export function distinctNames(projects) {
  const out = new Map();
  const groups = new Map();
  for (const p of projects) {
    out.set(p.id, p.name);
    const key = String(p.name || '').normalize('NFC');
    groups.set(key, [...(groups.get(key) || []), p]);
  }
  for (const [name, group] of groups) {
    if (!name || group.length < 2) continue;
    const parts = group.map((p) => String(p.canonicalPath || '').split(/[\\/]/).filter(Boolean));
    for (let depth = 2; depth <= 4; depth++) {
      const names = parts.map((x) => x.slice(-depth).join('/'));
      group.forEach((p, i) => out.set(p.id, names[i] || p.name));
      if (new Set(names).size === names.length) break;
    }
  }
  return out;
}
