/**
 * The Network view for the scan shown (prompt-network.js): read like Wrapped, from the same
 * records and under the same rules, and kept nowhere (AGENTS.md rule 6). Several apps are in one
 * network: the scanned one, or each extension of an editor, and those the user added.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { peerAppOf } from '../discovery/peer-apps.js';
import { extensionOfSession } from '../graph/editor-extensions.js';
import { buildWrapped, fileStatus } from '../insights/prompt-flow.js';
import { buildPromptNetwork } from '../insights/prompt-network.js';
import { UNDO } from '../insights/undo-reach.js';
import { resumeCommand, toolOfSession } from '../provenance/resume-command.js';
import { CHANGE_OPERATION_TYPES, FILE_OPERATION_TYPES } from './operation-types.js';
import { peerFlows } from './peer-flows.js';
import { fileKeys, ProjectMatcher } from './project-files.js';
import { storyProject } from './scan-facts.js';
import { ScanWork } from './scan-work.js';
import { nameProjects, retentionOf, sessionsOfProject } from './wrapped-view.js';

/**
 * `projectKey`: a project's id, or `latest`; `artifactId`: a file of the scan whose story is
 * asked for, which also chooses the project; `peerPrompts`: the added apps whose prompts the user
 * allows to be read.
 */
export async function promptNetwork(service, { from = null, to = null, projectPath = null, projectKey = null, extensionKey = null, signal = null, peerPrompts = [], artifactId = null } = {}) {
  const work = new ScanWork(service);
  const period = { from, to };
  const readable = work.sessionsIn(extensionKey);
  const projects = projectsByLastSession(work, readable);
  const filled = lastWithFiles(projects, from);
  const storyOf = (artifactId && (work.state.artifacts || []).find((a) => a.id === artifactId)?.canonicalPath) || null;
  if (storyOf) projectKey = storyProject(service, storyOf, projects.map((p) => work.projects.get(p.id)));
  else if (projectKey === 'latest') projectKey = (filled || projects[0])?.id || null;

  const read = (sessions, more = {}) => readSessions(work, sessions, { signal, ...period, ...more });
  const shown = sessionsOfProject(work, readable, { projectKey, projectPath });
  const flows = await read(shown, { missingFolders: work.missingFolders, history: work.writes() });
  nameProjects(flows, work);
  const nameApp = appNames(work, readable);
  flows.forEach(nameApp);

  const keyOf = fileKeys(work.platformServices, work.worktrees);
  const matcher = matcherFor(work, { flows, keyOf, folders: (projectKey ? [projectKey] : projects.map((p) => p.id)).map((id) => work.projects.get(id)) });
  const visitors = projectKey ? visitorsOf(work, readable, shown, matcher) : [];
  const visits = visitors.length ? (await read(visitors)).map((flow) => asVisit(nameApp(flow), matcher)) : [];
  const opened = new OpenedNetwork(work.state, keyOf);
  for (const s of readable) opened.sessions.set(s.id, { source: work.sourceOf(s), peer: null });
  const others = await peerFlows(work, { matcher, withPrompts: peerPrompts, ...period, signal, opened: opened.sessions });

  const { missingFolders } = work;
  const isStory = (p) => keyOf(p) === keyOf(storyOf);
  const network = buildPromptNetwork([...flows, ...visits, ...others].map((flow) => matcher.spelled(flow)), {
    ...period,
    isHere: (p) => !matcher.elsewhere(p),
    // Asked for by name: its prompts are shown however old they are
    wanted: storyOf ? isStory : null,
    // In one project the names start inside it
    nameOf: (p) => withoutProject(work.shownName(p), projectKey && work.projects.get(projectKey)?.name),
    statusOf: (p) => fileStatus(p, null, work.platformServices, { missingFolders }),
    keyOf: (p) => opened.nameFile(p),
    savedAt
  });
  service.openedNetwork = opened;
  const retention = retentionOf(work, extensionKey);
  return {
    ...network,
    projects,
    projectId: projectKey,
    // For an empty project: where files are recorded, and whether only its prompts are left
    filledProject: filled && filled.id !== projectKey ? { id: filled.id, name: filled.name } : null,
    onlyFromHistory: flows.length > 0 && flows.every((s) => s.fromPromptHistory),
    retention: retention && { defaultDays: retention.defaultDays, setting: retention.setting },
    sessions: waysBack(network.prompts, opened, work.platformServices.platform),
    openFile: storyOf ? [...opened.files].find(([, p]) => isStory(p))?.[0] || null : null
  };
}

export async function readSessions(work, sessions, options) {
  const { platformServices } = work;
  return (await buildWrapped(sessions.map((s) => work.sourceOf(s)), { platformServices, withLinks: true, ...options })).sessions;
}

/**
 * Where each session shown was read from, and the files by the key the window knows them by: for
 * reading one change or one prompt when the user opens it (opened-prompt.js). Paths only, and
 * only while the scan it was made for is the one shown.
 */
class OpenedNetwork {
  constructor(state, keyOf) {
    this.state = state;
    this.keyOf = keyOf;
    this.sessions = new Map();
    this.files = new Map();
  }

  nameFile(p) {
    const key = crypto.createHash('sha256').update(p).digest('hex').slice(0, 20);
    this.files.set(key, p);
    return key;
  }
}

/* ---------- which project ---------- */

/**
 * The projects of these sessions, the one worked in last first: names and counts. `lastFiles` is
 * when a session with a recorded file was last at work there, or null.
 */
function projectsByLastSession(work, sessions) {
  const withFiles = new Set((work.state.operations || []).filter((op) => op.targetPath && FILE_OPERATION_TYPES.has(op.operationType)).map((op) => op.sessionId));
  const found = new Map();
  for (const s of sessions) {
    const project = work.projects.get(s.workspaceId);
    if (!project) continue;
    const last = Date.parse(s.endedAt || s.startedAt || '') || 0;
    if (!found.has(project.id)) found.set(project.id, { id: project.id, name: project.name, sessions: 0, last: 0, lastFiles: null });
    const row = found.get(project.id);
    row.sessions += 1;
    row.last = Math.max(row.last, last);
    if (withFiles.has(s.id)) row.lastFiles = Math.max(row.lastFiles || 0, last);
  }
  return [...found.values()].sort((a, b) => b.last - a.last);
}

/**
 * The network opens on the project worked in last: another project's prompts say nothing about
 * its files. One whose sessions name no file (a short chat, or prompts from the history only) has
 * nothing to draw, so the last one with files in the period comes first.
 */
function lastWithFiles(projects, from) {
  const inPeriod = projects.filter((p) => p.lastFiles !== null && (from === null || p.lastFiles >= from));
  return inPeriod.sort((a, b) => b.lastFiles - a.lastFiles)[0] || null;
}

function matcherFor(work, { flows, keyOf, folders }) {
  const changed = flows.flatMap((s) => (s.links || []).filter((l) => l.kind === 'changed').map((l) => keyOf(l.path)));
  return new ProjectMatcher({
    folders: folders.filter((w) => w?.canonicalPath),
    all: [...work.projects.values()],
    ownFiles: new Set(changed),
    keyOf,
    platformServices: work.platformServices
  });
}

/* ---------- whose work ---------- */

/** Names on a session the app or extension it was held in. What a recognised record names as written is likely. */
function appNames(work, sessions) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const { application } = work.state;
  const itself = { key: peerAppOf(application)?.key || 'own', name: application?.name || 'This app' };
  return (flow) => {
    const session = byId.get(flow.sessionId);
    const extension = extensionOfSession(session);
    return Object.assign(flow, {
      app: extension ? { key: extension.key, name: extension.name } : itself,
      likely: Boolean(session?.recordSource),
      tool: toolOfSession(session)
    });
  };
}

/** This app's sessions started elsewhere that changed files here. */
function visitorsOf(work, readable, shown, matcher) {
  const here = new Set(shown.map((s) => s.id));
  const visiting = new Set();
  for (const { targetPath, sessionId, operationType } of work.state.operations || []) {
    if (!targetPath || here.has(sessionId) || visiting.has(sessionId) || !CHANGE_OPERATION_TYPES.has(operationType)) continue;
    if (matcher.projectOf(targetPath)) visiting.add(sessionId);
  }
  return readable.filter((s) => visiting.has(s.id));
}

/** Of such a session only the prompts that touched the one project shown, and nothing outside it. */
function asVisit(flow, matcher) {
  const [project] = matcher.shown;
  return {
    ...flow,
    project: { name: project.name, path: project.canonicalPath },
    onlyTurns: new Set(flow.links.filter((l) => matcher.projectOf(l.path)).map((l) => l.turn)),
    links: flow.links.filter((l) => !matcher.elsewhere(l.path))
  };
}

/* ---------- what is said of a file and a session ---------- */

const withoutProject = (shown, name) => (name && shown.startsWith(`${name}/`) ? shown.slice(name.length + 1) : shown);

function savedAt(file) {
  try {
    return fs.lstatSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** How to open each session shown again in its own tool, and what that tool's undo reaches. */
function waysBack(prompts, opened, platform) {
  const sessions = {};
  for (const { sessionId, unread } of prompts) {
    const source = opened.sessions.get(sessionId)?.source;
    if (unread || sessions[sessionId] || !source) continue;
    sessions[sessionId] = { resume: resumeCommand(source, { platform }), undo: UNDO[toolOfSession(source)] || null };
  }
  return sessions;
}
