/**
 * Wrapped for the scan shown: how the work in its sessions went (see prompt-flow.js). The
 * transcripts are read now, only from inside the folders the scan covered; prompt excerpts and
 * words are on the result for the window and kept nowhere (AGENTS.md rule 6).
 */
import path from 'node:path';
import { findDefinition } from '../adapters/app-definitions.js';
import { findKnownAppProfile } from '../discovery/app-footprint.js';
import { extensionOfSession } from '../graph/editor-extensions.js';
import { buildWrapped, filesOver } from '../insights/prompt-flow.js';
import { readSkillSources, skillHomesOfProfile } from '../insights/skill-sources.js';
import { skillUseBySource } from '../insights/skill-use.js';
import { workResults } from '../insights/work-results.js';
import { recordlessActivity } from '../insights/wrapped-activity.js';
import { sessionTimeline } from '../insights/wrapped-timeline.js';
import { ScanWork } from './scan-work.js';

/** Claude Code deletes a session's record this long after its last activity, unless its setting says otherwise. */
const CLAUDE_KEEPS = { defaultDays: 30, setting: 'cleanupPeriodDays' };

/**
 * `from` / `to` are times in ms; `projectPath` keeps the sessions of one project, `projectKey`
 * those of one the scan has no folder of, and `extensionKey` those of one AI extension of a
 * scanned editor (VS Code).
 */
export async function wrappedView(service, { from = null, to = null, projectPath = null, projectKey = null, extensionKey = null, signal = null } = {}) {
  const work = new ScanWork(service);
  const period = { from, to };
  const readable = work.sessionsIn(extensionKey);
  const sessions = sessionsOfProject(work, readable, { projectKey, projectPath });
  const history = work.writes();
  const wrapped = await buildWrapped(
    sessions.map((s) => work.sourceOf(s)),
    { platformServices: work.platformServices, signal, ...period, missingFolders: work.missingFolders, history }
  );
  nameProjects(wrapped.sessions, work);
  const extensionBySession = nameExtensions(wrapped.sessions, sessions);
  const extension = work.extensions.find((e) => e.key === extensionKey) || null;
  // How the work was asked and done, set against what became of it (work-results.js)
  const results = workResults(wrapped.sessions, { history, ...period });
  nameFiles(wrapped.numbers, work);
  const { application } = work.state;
  return Object.assign(wrapped, {
    period,
    results,
    projects: rowsBy(wrapped.sessions, (flow) => projectHead(work.projects.get(flow.workspaceId))),
    extensions: {
      picked: extension && { key: extension.key, name: extension.name },
      choices: work.extensions,
      rows: rowsBy(wrapped.sessions, (flow) => extensionBySession.get(flow.sessionId))
    },
    application: extension || application ? { name: (extension || application).name } : null,
    // Every session of the scan by week or month and project, from the dates the scan has: the
    // way into an earlier period, whatever period and project are picked now
    // (An agent another session started belongs to that session and is not counted again)
    timeline: sessionTimeline(readable.filter((s) => !s.startedByAgent), work.projects),
    activity: encodedActivity(work, sessions, period),
    retention: retentionOf(work, extensionKey),
    skillSources: skillSourcesOf(work, wrapped.numbers.skills)
  });
}

export function sessionsOfProject(work, sessions, { projectKey, projectPath }) {
  if (projectKey) return sessions.filter((s) => s.workspaceId === projectKey);
  return projectPath ? sessions.filter((s) => work.projects.get(s.workspaceId)?.canonicalPath === projectPath) : sessions;
}

/** Older work may simply not be on disk any more: what Claude Code deletes, and what its prompt history still has. */
export function retentionOf({ readsClaude, deleted }, extensionKey = null) {
  if (!readsClaude || (extensionKey && extensionKey !== 'claude-code')) return null;
  return { ...CLAUDE_KEEPS, historySessions: deleted.length, historyOldest: deleted.length ? Date.parse(deleted[0].startedAt) : null };
}

/* ---------- rows by project and by extension ---------- */

export function nameProjects(flows, work) {
  for (const flow of flows) {
    const project = work.projects.get(flow.workspaceId);
    flow.project = project ? { name: project.name, path: project.canonicalPath } : null;
  }
}

/** Names on each session the AI extension it was held in, if any; returns those by session. */
function nameExtensions(flows, sessions) {
  const bySession = new Map();
  for (const s of sessions) {
    const extension = extensionOfSession(s);
    if (extension) bySession.set(s.id, { key: extension.key, name: extension.name });
  }
  for (const flow of flows) if (bySession.has(flow.sessionId)) flow.extension = bySession.get(flow.sessionId).name;
  return bySession;
}

const projectHead = (project) => ({ id: project?.id || null, name: project?.name || null, path: project?.canonicalPath || null });

/** A row for each head `headOf` gives the sessions (one without is left out), the most prompts first. */
function rowsBy(flows, headOf) {
  const groups = new Map();
  for (const flow of flows) {
    const head = headOf(flow);
    if (!head) continue;
    const key = head.key || head.path;
    if (!groups.has(key)) groups.set(key, { head, flows: [] });
    groups.get(key).flows.push(flow);
  }
  return [...groups.values()].map((group) => ({ ...group.head, ...totalsOf(group.flows) })).sort((a, b) => b.prompts - a.prompts);
}

function totalsOf(flows) {
  const sum = (key) => flows.reduce((total, flow) => total + flow.numbers[key], 0);
  // A file several of its sessions wrote is one file, as in the totals
  const { filesWritten, filesKept, filesFolderGone } = filesOver(flows).outcomes;
  return { sessions: flows.length, prompts: sum('promptCount'), steps: sum('stepCount'), corrections: sum('corrections'), activeMs: sum('activeMs'), filesWritten, filesKept, filesFolderGone };
}

function nameFiles(numbers, work) {
  for (const file of numbers.docs.files) file.name = work.shownName(file.path);
  for (const skill of numbers.skills) {
    const places = skill.places.map(({ workspaceId, calls }) => ({ name: work.projects.get(workspaceId)?.name || null, calls }));
    skill.places = places.sort((a, b) => b.calls - a.calls);
  }
}

/* ---------- conversations kept encoded ---------- */

/**
 * An app that keeps its conversations encoded (`opaque` records, such as Antigravity's): when
 * they were and what files they left, from the dates and links the scan has (no file is
 * opened). For those without a transcript this is all there is (`encodedOnly`).
 */
function encodedActivity(work, sessions, period) {
  const isOpaque = (record) => record?.container === 'opaque';
  const definitionOf = ({ recordSource }) => (recordSource?.kind === 'definition' ? findDefinition(recordSource.definitionId, work.definitions) : null);
  const encoded = sessions.filter((s) => definitionOf(s)?.records.some(isOpaque));
  const activity = encoded.length ? recordlessActivity(encoded, work.state.artifacts || [], period) : null;
  if (!activity) return null;
  const withoutTranscript = encoded.filter((s) => isOpaque(definitionOf(s).records[s.recordSource.record]));
  return { ...activity, encodedOnly: recordlessActivity(withoutTranscript, [], period)?.sessionCount || 0 };
}

/* ---------- where the app's skills came from ---------- */

function skillSourcesOf(work, skills) {
  const projects = [...work.folders, ...work.recordProjects].map((w) => ({ name: w.name, path: w.canonicalPath }));
  const homes = skillHomes(work);
  // Only those this scan was allowed to read
  const read = homes.filter((home) => work.isRead(home) || work.isRead(path.join(home, 'skills')));
  return skillUseBySource(skills, readSkillSources(read, { projectSkillFolders: projectSkillFolders(work, projects) }), { projects, homes });
}

/** The config folders that hold skills. */
function skillHomes(work) {
  const { platformServices } = work;
  const { name, bundleId } = work.state.application || {};
  const profiles = work.addedHomes.map((home) => home.profileId);
  if (work.adapterId === 'codex-cli') profiles.unshift('codex');
  if (work.adapterId === 'generic-macos-app') profiles.unshift(findKnownAppProfile({ name, bundleId })?.id);
  return [
    ...platformServices.claudeConfigHomes(),
    ...platformServices.codexHomes(),
    ...profiles.flatMap((id) => skillHomesOfProfile(id, platformServices.homeDir))
  ];
}

/**
 * A project's own skills: only in project folders this scan walked (the project-folders
 * permission), in the folder the app reads them from.
 */
function projectSkillFolders(work, projects) {
  const readsCodex = work.adapterId === 'codex-cli' || work.hasAdded('codex');
  const folders = [work.readsClaude && ['.claude', 'skills'], readsCodex && ['.agents', 'skills']].filter(Boolean);
  const walked = new Set((work.state.scan?.scannedLocations || []).map((p) => path.resolve(p)));
  const roots = new Set(work.roots.map((p) => path.resolve(p)));
  const isWalked = (p) => p && roots.has(path.resolve(p)) && walked.has(path.resolve(p)) && !work.platformServices.isProtectedSystemPath(p);
  return folders.flatMap((folder) =>
    projects.flatMap(({ name, path: root }, index) => (isWalked(root) ? [{ index, name, root, dir: path.join(root, ...folder) }] : []))
  );
}
