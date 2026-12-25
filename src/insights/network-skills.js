/**
 * Which prompts used which skill, and which files changed after it, for the Network view. Pure,
 * from the uses prompt-flow.js tells (names, how and when; never a skill's text) and the changes
 * the network already has; kept nowhere (AGENTS.md rule 6).
 *
 * A file counts for a skill only when it changed after the skill was used and before that prompt
 * ended. What the prompt changed earlier is not the skill's, and whether a skill still played a
 * part in later prompts is not recorded, so those are left out. It says "after", never "because
 * of", and it grades no skill.
 */
import { withoutWorktree } from './line-origins.js';

/** Ways a use can start, as in Wrapped. */
export const SKILL_WAYS = ['typed', 'tool', 'read', 'shell'];

/** Whether a change came after a use of the same prompt: by both times, else by their order in the record. */
function isAfter(change, use) {
  // A subagent's skill was its own: what the main work did beside it does not count
  if (use.subagent && !change.subagent) return false;
  // Chosen in the prompt itself: all of its work came after
  if (use.via === 'typed') return true;
  if (typeof change.time === 'number' && typeof use.time === 'number' && change.time !== use.time) return change.time > use.time;
  // A subagent's record is a file of its own, read after the main one
  return change.subagent === use.subagent && change.order > use.order;
}

/**
 * The skills of one prompt: [{ name, uses, ways, looked, subagent, files }], in the order they
 * were first used. `files`: what changed after the first use. `looked`: how often a SKILL.md was
 * read without it being a use. `uses` and `links` are those of this prompt.
 */
export function skillsOfPrompt(uses, links) {
  const byName = new Map();
  for (const u of uses) {
    const s = byName.get(u.name) || byName.set(u.name, { name: u.name, uses: 0, ways: {}, looked: 0, subagent: 0, files: [] }).get(u.name);
    if (u.looked) {
      s.looked += 1;
      continue;
    }
    s.uses += 1;
    s.ways[u.via] = (s.ways[u.via] || 0) + 1;
    if (u.subagent) s.subagent += 1;
    for (const l of links) {
      // Nor what Git may have brought in with work done elsewhere
      if (l.kind !== 'changed' || l.byGit || !isAfter(l, u)) continue;
      const file = withoutWorktree(l.path);
      if (!s.files.includes(file)) s.files.push(file);
    }
  }
  return [...byName.values()];
}

/**
 * Every skill over the prompts of the network (`skills` as skillsOfPrompt gives them), the most
 * used first: { name, uses, ways, subagent, looked, prompts, changing, files, sessions, places,
 * apps, from, to }. `prompts` are the places of those that used it, newest first; `changing` how
 * many of them changed a file after it; `places` its projects with their uses. A skill whose file
 * was only read has no uses.
 */
export function skillsOver(prompts) {
  const all = new Map();
  prompts.forEach((p, i) => {
    for (const u of p.skills || []) {
      const s = all.get(u.name) || all.set(u.name, { name: u.name, uses: 0, ways: {}, subagent: 0, looked: 0, prompts: [], changing: 0, files: new Set(), sessions: new Set(), places: new Map(), apps: new Set(), from: null, to: null }).get(u.name);
      s.looked += u.looked;
      if (!u.uses) continue;
      s.uses += u.uses;
      s.subagent += u.subagent;
      for (const [way, n] of Object.entries(u.ways)) s.ways[way] = (s.ways[way] || 0) + n;
      s.prompts.unshift(i);
      if (u.files.length) s.changing += 1;
      for (const f of u.files) s.files.add(f);
      s.sessions.add(p.sessionId);
      s.places.set(p.project, (s.places.get(p.project) || 0) + u.uses);
      s.apps.add(p.app);
      if (p.timed) {
        s.from = s.from === null ? p.time : Math.min(s.from, p.time);
        s.to = s.to === null ? p.time : Math.max(s.to, p.time);
      }
    }
  });
  return [...all.values()]
    .map((s) => ({ ...s, files: s.files.size, sessions: s.sessions.size, places: [...s.places].map(([name, uses]) => ({ name, uses })).sort((a, b) => b.uses - a.uses), apps: [...s.apps].sort((a, b) => a - b) }))
    .sort((a, b) => b.uses - a.uses || b.prompts.length - a.prompts.length || a.name.localeCompare(b.name));
}
