/**
 * For Wrapped only: the sessions whose record Claude Code has deleted, from its prompt history
 * (`history.jsonl` in its config folder, the list the up arrow goes through). Since 2.0 each
 * line is `{ display, pastedContents, timestamp, project, sessionId }` (read from the published
 * package). Claude Code deletes a session's record after `cleanupPeriodDays`, and newer
 * versions prune this history after the same period, so what is left differs from one
 * computer to another; whatever is left is shown, as prompts and times only.
 *
 * Approved by the project owner (AGENTS.md rule 6): read in memory when the user opens Wrapped,
 * only from config folders inside the active scan. Taken from a line: the prompt as the person
 * typed it (`display`), its time, its project folder and its session's ID. `pastedContents` is
 * never read; a line that is a command (`/…`) or a shell line (`!…`) is skipped and its text is
 * not kept. The prompts go to the window with that response only, like the rest of Wrapped:
 * never into the scan state, SQLite, a log or a file, and nothing is cached.
 *
 * These sessions are Wrapped's only: they are not added to the scan, so they link no file and
 * change nothing about what cleanup offers.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROMPT_HISTORY_FILE = 'history.jsonl';
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const MAX_PROMPT_CHARS = 20000;

/** A project folder's key in Wrapped, made from its path (the window never sends a path). */
export const historyProjectKey = (projectPath) => `history:${crypto.createHash('sha256').update(String(projectPath)).digest('hex').slice(0, 12)}`;
/** The same for a folder only a recognised record names (`session.recordFolder`). */
export const recordProjectKey = (folder) => historyProjectKey(folder).replace(/^history:/, 'record:');
export const HISTORY_PROJECT_KEY = /^(?:history|record):[0-9a-f]{12}$/;

function* historyLines(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile() || st.size === 0 || st.size > MAX_HISTORY_BYTES) return;
  let body;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of body.split('\n')) {
    if (!line.trim()) continue;
    let v;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const t = typeof v.timestamp === 'number' ? v.timestamp : Date.parse(String(v.timestamp || ''));
    if (!Number.isFinite(t) || t <= 0) continue;
    const display = typeof v.display === 'string' ? v.display.trim() : '';
    // A command or a shell line is not a prompt, and its text is never kept
    if (!display || display.startsWith('/') || display.startsWith('!')) continue;
    yield {
      time: t < 1e12 ? t * 1000 : t,
      text: display.slice(0, MAX_PROMPT_CHARS),
      project: typeof v.project === 'string' && path.isAbsolute(v.project) ? v.project : null,
      sessionId: typeof v.sessionId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v.sessionId) ? v.sessionId : null
    };
  }
}

const dayKey = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Sessions from the prompt history whose record is not among `knownSessionIds`, as sessions
 * Wrapped reads like any (Claude-shaped user records), and the project folders they name.
 *
 * @param {string[]} configHomes  Claude Code config folders inside the active scan
 * @param {{knownSessionIds?: Set<string>, platformServices?: object, roots?: string[]}} options
 */
export function promptHistorySessions(configHomes, { knownSessionIds = new Set(), platformServices = null, roots = [] } = {}) {
  const groups = new Map();
  const files = [];
  for (const home of configHomes || []) {
    const file = path.join(home, PROMPT_HISTORY_FILE);
    if (platformServices && !platformServices.isWithinAuthorizedRoots(file, roots)) continue;
    files.push(file);
    for (const e of historyLines(file)) {
      if (e.sessionId && knownSessionIds.has(e.sessionId)) continue;
      // A line without a session's ID (older versions): one session per project and day
      const key = e.sessionId ? `id:${e.sessionId}` : `day:${e.project || ''}|${dayKey(e.time)}`;
      if (!groups.has(key)) groups.set(key, { key, sessionId: e.sessionId, file, entries: [] });
      groups.get(key).entries.push(e);
    }
  }
  const projects = new Map();
  const sessions = [];
  for (const g of groups.values()) {
    g.entries.sort((a, b) => a.time - b.time);
    const project = g.entries.find((e) => e.project)?.project || null;
    let workspaceId = null;
    if (project) {
      workspaceId = historyProjectKey(project);
      if (!projects.has(workspaceId)) projects.set(workspaceId, { id: workspaceId, name: path.basename(project) || project, canonicalPath: project, fromPromptHistory: true });
    }
    const externalSessionId = g.sessionId || `history-${crypto.createHash('sha256').update(g.key).digest('hex').slice(0, 12)}`;
    const records = g.entries.map((e) => ({
      sessionId: externalSessionId,
      timestamp: new Date(e.time).toISOString(),
      ...(e.project ? { cwd: e.project } : {}),
      type: 'user',
      message: { role: 'user', content: e.text }
    }));
    sessions.push({
      id: `history:${externalSessionId}`,
      externalSessionId,
      sourcePath: g.file,
      workspaceId,
      title: null,
      startedAt: new Date(g.entries[0].time).toISOString(),
      endedAt: new Date(g.entries[g.entries.length - 1].time).toISOString(),
      fromPromptHistory: true,
      readRecords: () => records
    });
  }
  sessions.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  return { sessions, projects: [...projects.values()], files };
}
