/**
 * The worktrees Codex and Cursor keep in their own folders (`~/.codex/worktrees/<id>/<project>`,
 * `~/.cursor/worktrees/<project>/<id>`): a second copy of a project a session works in. Which
 * project one is of is told by Git's own files (graph/project-leftovers.js), never by its name,
 * so it is known only with the dependency-folders permission and while the worktree and the
 * project are there and Git still lists it. For the Network view, which takes work in one as work
 * on the project, as it does with a worktree Claude Code made inside the project; the files of a
 * scan and their labels stay as they are.
 */
import path from 'node:path';
import { readWorktreeGitFacts } from '../graph/project-leftovers.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const inside = (p, dir) => p.startsWith(dir + path.sep);

/**
 * @param {Iterable<string>} folders the folders sessions ran in, as their records name them
 * @returns {Map<string, string>} each worktree's folder and its project's
 */
export function appWorktrees(folders, platformServices) {
  const places = [...platformServices.codexHomes(), path.join(platformServices.homeDir, '.cursor')].map((dir) => path.join(dir, 'worktrees'));
  const found = new Map();
  const seen = new Set();
  for (const folder of folders) {
    if (!folder || !path.isAbsolute(folder)) continue;
    const place = places.find((dir) => inside(path.resolve(folder), dir));
    // A session can run in a folder of the worktree
    for (let dir = path.resolve(folder); place && inside(dir, place) && !seen.has(dir); dir = path.dirname(dir)) {
      seen.add(dir);
      if (!lstatOrNull(path.join(dir, '.git'))?.isFile()) continue;
      const { registered, repoRoot } = readWorktreeGitFacts(dir);
      if (registered && repoRoot && !platformServices.isProtectedSystemPath(repoRoot)) found.set(dir, repoRoot);
      break;
    }
  }
  return found;
}

/** A path in one of these worktrees as the path in its project; any other as it is. */
export function outOfWorktrees(worktrees) {
  const roots = [...worktrees].sort((a, b) => b[0].length - a[0].length);
  return (p) => {
    const hit = roots.length ? roots.find(([root]) => p === root || inside(p, root)) : null;
    return hit ? hit[1] + p.slice(hit[0].length) : p;
  };
}
