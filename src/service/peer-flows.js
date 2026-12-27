/**
 * What the other apps the user added did in the projects of the Network view. With
 * `withPrompts` (their keys, allowed by the user apart) an app's sessions are read like the
 * scan's own, now and in memory; else, and for a session whose prompts cannot be read, only when
 * it wrote which files is told, as kept with the scan. Nothing of it is added to the scan.
 */
import { recordsOfSession } from '../adapters/record-formats.js';
import { PEER_APPS } from '../discovery/peer-apps.js';
import { buildWrapped } from '../insights/prompt-flow.js';
import { toolOfSession } from '../provenance/resume-command.js';
import { isRegularFile } from './project-files.js';
import { cursorPlacesOf } from './scan-work.js';

const shownProject = (project) => (project ? { name: project.name, path: project.canonicalPath } : null);

/** `opened`: gets where each session read here was read from, by the ID the window knows it by. */
export async function peerFlows(work, { matcher, withPrompts, from, to, signal, opened }) {
  const flows = [];
  for (const peer of matcher.any ? work.state.peers || [] : []) {
    const inProjects = new PeerWork(peer, matcher);
    const sources = withPrompts.includes(peer.key) ? sourcesOf(work, peer.key, inProjects.sessions) : [];
    const read = sources.length ? await buildWrapped(sources, { platformServices: work.platformServices, signal, from, to, withLinks: true }) : { sessions: [] };
    const sourceById = new Map(sources.map((s) => [s.id, s]));
    const told = new Set();
    for (const flow of read.sessions) {
      const source = sourceById.get(flow.sessionId);
      const asShown = inProjects.readFlow(flow, source);
      if (!asShown) continue;
      told.add(source.id);
      opened.set(asShown.sessionId, { source, peer: peer.key });
      flows.push(asShown);
    }
    for (const session of inProjects.sessions.filter((s) => !told.has(s.id))) flows.push(...inProjects.unreadFlows(session, { from, to }));
  }
  return flows;
}

/** One app's sessions that worked in the projects shown. */
class PeerWork {
  constructor(peer, matcher) {
    this.app = { key: peer.key, name: peer.name };
    this.matcher = matcher;
    const startedHere = new Set(peer.sessions.filter((s) => matcher.projectOfFolder(s.folder)).map((s) => s.id));
    /** When each session wrote which files of these projects. */
    this.stretches = new Map();
    for (const stretch of peer.stretches || []) {
      const isHere = ({ path }) => matcher.projectOf(path) || (startedHere.has(stretch.sessionId) && matcher.innermost(path));
      const files = stretch.files.filter(isHere);
      if (files.length) this.stretches.set(stretch.sessionId, [...(this.stretches.get(stretch.sessionId) || []), { ...stretch, files }]);
    }
    this.sessions = peer.sessions.filter((s) => this.stretches.has(s.id) || startedHere.has(s.id));
    this.byId = new Map(this.sessions.map((s) => [s.id, s]));
  }

  /** A session whose prompts were read; null when it did nothing in these projects after all. */
  readFlow(flow, source) {
    const { matcher } = this;
    const session = this.byId.get(flow.sessionId);
    const startedIn = matcher.projectOfFolder(session.folder);
    const touched = flow.links.filter((l) => matcher.projectOf(l.path));
    const project = startedIn || matcher.projectOf(touched[0]?.path);
    if (!project) return null;
    return {
      ...flow,
      links: flow.links.filter((l) => !matcher.elsewhere(l.path)),
      app: this.app,
      tool: toolOfSession(source),
      sessionId: `${this.app.key}:${session.id}`,
      project: shownProject(project),
      likely: Boolean(session.record.recordSource),
      // A session of another folder: only its prompts that touched these projects
      onlyTurns: startedIn ? null : new Set(touched.map((l) => l.turn))
    };
  }

  /** A session whose prompts were not read: a row for each stretch of work in the period. */
  unreadFlows(session, { from, to }) {
    const { matcher } = this;
    const isInPeriod = ({ time }) => time === null || !((from !== null && time < from) || (to !== null && time > to));
    const stretches = (this.stretches.get(session.id) || []).filter(isInPeriod);
    return stretches.map(({ time, files }, i) => ({
      app: this.app,
      sessionId: `${this.app.key}:${session.id}:${i}`,
      project: shownProject(matcher.projectOfFolder(session.folder) || matcher.projectOf(files[0].path)),
      unread: true,
      numbers: { startedAt: Date.parse(session.startedAt || '') || null },
      prompts: [{ time, text: null }],
      links: files.flatMap(linksOf),
      calls: []
    }));
  }
}

/** A file of a stretch as changes: one at each time the app recorded, or one without a time. */
function linksOf({ path, times, likely }) {
  const at = times.length ? times : [null];
  return at.map((time) => ({ turn: 0, path, kind: 'changed', how: 'tool', time, lines: null, likely }));
}

/**
 * These sessions as the readers of prompt-flow.js take them: only records in the places the scan
 * read them from, looked at again, and the app's prompt files.
 */
function sourcesOf(work, peerKey, sessions) {
  const { platformServices, definitions } = work;
  const spec = PEER_APPS.find((p) => p.key === peerKey);
  const folders = spec.recordFolders(platformServices).filter((dir) => !platformServices.isProtectedSystemPath(dir));
  const promptFiles = spec.promptFiles?.(platformServices) || [];
  const isAllowed = (p) => Boolean(p) && (promptFiles.includes(p) || platformServices.isWithinAuthorizedRoots(p, folders)) && isRegularFile(p);
  return sessions
    .filter(({ record }) => isAllowed(record.sourcePath))
    .map(({ id, startedAt, endedAt, folder, record }) => {
      const { externalSessionId, sourcePath, adapterId, recordSource } = record;
      const session = { id, externalSessionId, sourcePath, adapterId, recordSource, startedAt, endedAt };
      if (adapterId === 'cursor-ide') session.cursor = { ...cursorPlacesOf(record, isAllowed), cwd: folder };
      session.readRecords = recordSource ? (options = {}) => recordsOfSession(session, { ...options, definitions }) : null;
      return session;
    });
}
