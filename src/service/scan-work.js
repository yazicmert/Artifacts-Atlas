/**
 * The sessions of a scan and the projects they worked on, as Wrapped and the Network view tell
 * them: with the sessions only the prompt history still has, each worktree as its project, and
 * projects of one name told apart. Made when one of the views opens and kept nowhere; nothing
 * here is added to the scan or widens what it read (AGENTS.md rules 3 and 6).
 */
import fs from 'node:fs';
import path from 'node:path';
import { recordsOfSession } from '../adapters/record-formats.js';
import { outOfWorktrees } from '../discovery/app-worktrees.js';
import { extensionOfSession, extensionsWithSessions } from '../graph/editor-extensions.js';
import { peerWriteHistory } from '../graph/peer-links.js';
import { cursorGlobalDbFor, isCursorAgentTranscript } from '../insights/cursor-records.js';
import { distinctNames } from '../insights/project-names.js';
import { writeHistory } from '../insights/prompt-flow.js';
import { promptHistorySessions, recordProjectKey } from '../insights/prompt-history.js';
import { withoutWorktree } from '../insights/prompt-network.js';
import { isMadeUpTitle, WRITE_OPERATION_TYPES } from '../models/entities.js';
import { isInside } from '../platform/is-inside.js';
import { isRegularFile, worktreesOf } from './project-files.js';

export class ScanWork {
  constructor(service) {
    this.platformServices = service.platformServices;
    this.definitions = service.scanDefinitions || undefined;
    this.state = service.activeState;
    this.roots = this.state.authorizedRoots || [];
    this.folders = this.state.workspaces || [];
    this.addedHomes = this.state.application?.extensionHomes || [];
    this.adapterId = this.state.application?.adapterId;
    // Claude Code itself, or its folder added to the scan of an editor it runs in
    this.readsClaude = this.adapterId === 'claude-code' || this.hasAdded('claude-code');
    this.worktrees = worktreesOf(this.state, this.platformServices);
    /** The projects by id: the scan's folders and those only records name. */
    this.projects = new Map(this.folders.map((w) => [w.id, w]));
    /** Those of them a recognised record names. */
    this.recordProjects = [];
    this.deleted = this.sessionsOfHistory();
    const recorded = this.recordedSessions();
    this.movedFrom = this.moveOutOfWorktrees();
    this.sessions = [...recorded, ...this.deleted].map((s) => ({ ...s, ...this.movedFrom.get(s.workspaceId) }));
    this.nameApart();
    this.extensions = extensionsWithSessions(this.sessions);
  }

  hasAdded(extensionKey) {
    return this.addedHomes.some((home) => home.key === extensionKey);
  }

  isRead(p) {
    return this.platformServices.isWithinAuthorizedRoots(p, this.roots);
  }

  /** The scan's own entry of a project folder. */
  folderAt(canonicalPath) {
    return this.folders.find((w) => w.canonicalPath === canonicalPath);
  }

  /* ---------- sessions and projects ---------- */

  /**
   * Claude Code deletes a session's record after a while; the sessions it deleted, from its
   * prompt history, as prompts and times only (prompt-history.js, AGENTS.md rule 6).
   */
  sessionsOfHistory() {
    if (!this.readsClaude) return [];
    const { platformServices, roots } = this;
    const knownSessionIds = new Set((this.state.sessions || []).map((s) => s.externalSessionId).filter(Boolean));
    const homes = platformServices.claudeConfigHomes().filter((home) => this.isRead(home));
    const { sessions, projects } = promptHistorySessions(homes, { knownSessionIds, platformServices, roots });
    const known = new Map();
    for (const p of projects) {
      // A project folder the scan already knows keeps its own entry
      const folder = this.folderAt(p.canonicalPath);
      if (folder) known.set(p.id, folder.id);
      else this.projects.set(p.id, p);
    }
    for (const s of sessions) {
      if (known.has(s.workspaceId)) s.workspaceId = known.get(s.workspaceId);
      if (this.adapterId !== 'claude-code') s.extensionKey = 'claude-code';
    }
    return sessions;
  }

  /**
   * The scan's sessions whose records are in the folders it read. The folder a recognised record
   * names is its project here and nowhere else: it is not one of the scan's project folders.
   */
  recordedSessions() {
    return (this.state.sessions || [])
      .filter((s) => s.sourcePath && this.isRead(s.sourcePath))
      .map((s) => (s.workspaceId || !s.recordFolder ? s : { ...s, workspaceId: this.projectOfRecord(s.recordFolder) }));
  }

  projectOfRecord(folder) {
    const known = this.folderAt(folder);
    if (known) return known.id;
    const id = recordProjectKey(folder);
    if (!this.recordProjects.some((p) => p.id === id)) {
      const project = { id, name: path.basename(folder), canonicalPath: folder };
      this.recordProjects.push(project);
      this.projects.set(id, project);
    }
    return id;
  }

  /**
   * A session in a worktree an app made worked on the project it is of. What changes for the
   * sessions of each such folder, by its id: their project, and where they ran.
   */
  moveOutOfWorktrees() {
    const moved = new Map();
    const out = outOfWorktrees(this.worktrees);
    for (const { id, canonicalPath } of [...this.projects.values()]) {
      const project = canonicalPath ? out(withoutWorktree(canonicalPath + path.sep)).slice(0, -1) : null;
      if (!project || project === canonicalPath) continue;
      this.projects.delete(id);
      const known = [...this.projects.values()].find((p) => p.canonicalPath === project);
      const workspaceId = known ? known.id : recordProjectKey(project);
      if (!known) this.projects.set(workspaceId, { id: workspaceId, name: path.basename(project), canonicalPath: project });
      moved.set(id, { workspaceId, ranIn: canonicalPath });
    }
    return moved;
  }

  /** Two folders of one name are told apart by the folder they are in. */
  nameApart() {
    this.names = distinctNames([...this.projects.values()]);
    for (const [id, name] of this.names) if (name !== this.projects.get(id).name) this.projects.set(id, { ...this.projects.get(id), name });
  }

  /** In an editor each AI extension keeps its own sessions: those of one of them, or all. */
  sessionsIn(extensionKey) {
    return extensionKey ? this.sessions.filter((s) => extensionOfSession(s)?.key === extensionKey) : this.sessions;
  }

  /** Project folders that are no longer where the sessions ran. */
  get missingFolders() {
    const folders = [...[...this.projects.values()].map((w) => w.canonicalPath), ...[...this.movedFrom.values()].map((m) => m.ranIn)];
    return folders.filter((p) => p && !fs.existsSync(p));
  }

  /**
   * Every session's recorded writes and hours, so a file another session wrote later, or
   * changed while no session ran, is told apart (dates and paths only).
   */
  writes() {
    return writeHistory(this.state.operations || [], this.state.sessions || [], { writeTypes: WRITE_OPERATION_TYPES, peers: peerWriteHistory(this.state) });
  }

  /* ---------- where a session is read from ---------- */

  /** A session as the readers of prompt-flow.js take it. */
  sourceOf(session) {
    return {
      ...session,
      cursor: session.adapterId === 'cursor-ide' ? this.cursorPlaces(session) : null,
      readRecords: this.recordReader(session),
      // A title made up from the session ID says nothing; the window names it by its prompt
      title: isMadeUpTitle(session) ? null : session.title
    };
  }

  /** An application without an adapter: its records, read as the scan recognised them. */
  recordReader(session) {
    if (session.fromPromptHistory) return session.readRecords;
    if (!session.recordSource) return null;
    return (options = {}) => recordsOfSession(session, { ...options, definitions: this.definitions });
  }

  cursorPlaces(session) {
    const places = cursorPlacesOf(session, (p) => this.isRead(p));
    const folder = session.ranIn || this.projects.get(session.workspaceId)?.canonicalPath || null;
    return places.dbPath || places.transcriptPath ? { ...places, cwd: folder } : null;
  }

  /* ---------- names ---------- */

  /**
   * Files are shown by a name, never by their full path: inside a project, the project's name
   * and the path in it; inside the home folder, ~/ and the path in it.
   */
  shownName(p) {
    this.namedPlaces ??= [...this.folders, ...this.recordProjects].filter((w) => w.canonicalPath).sort((a, b) => b.canonicalPath.length - a.canonicalPath.length);
    const { homeDir } = this.platformServices;
    const nameIn = (name, dir) => [name, ...path.relative(dir, p).split(path.sep)].join('/');
    const project = this.namedPlaces.find((w) => isInside(p, w.canonicalPath));
    if (project) return nameIn(this.names.get(project.id) || project.name, project.canonicalPath);
    return homeDir && isInside(p, homeDir) ? nameIn('~', homeDir) : path.basename(p);
  }
}

/**
 * Cursor keeps its chats in its global state database, next to the workspace files that list
 * them. Its agent transcript (~/.cursor/projects/…/agent-transcripts) is read when the database
 * does not have the chat, or for a chat only the transcript records. Each only where `isAllowed`.
 */
export function cursorPlacesOf({ sourcePath, transcriptPath }, isAllowed) {
  const database = cursorGlobalDbFor(sourcePath);
  return {
    dbPath: database && isAllowed(database) && isRegularFile(database) ? database : null,
    transcriptPath: [sourcePath, transcriptPath].find((p) => p && isCursorAgentTranscript(p) && isAllowed(p)) || null
  };
}
