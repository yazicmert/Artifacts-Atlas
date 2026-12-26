import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RecordAdapter, RecordCollector, entriesOf, fullPathOf, isRealDirectory, withFoldersIn } from './record-adapter.js';
import { isoTime } from './reader-helpers.js';
import { addToolCall, operationTable } from './tool-calls.js';
import { readTranscriptStructure } from './transcript-structure.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const objectsIn = (list) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object');

/** The tools of Cursor's agent, as its transcripts write them, without a version or word marks (`edit_file_v2` -> `editfile`). */
const operationOf = operationTable({
  WRITE: ['write', 'writefile', 'createfile'],
  EDIT: ['edit', 'editfile', 'strreplace', 'multistrreplace', 'searchreplace', 'multiedit', 'editnotebook'],
  SHELL: ['shell', 'runterminalcmd', 'runterminalcommand']
});
const toolKey = (name) => String(name || '').toLowerCase().replace(/_v\d+$/, '').replace(/[_-]/g, '');
const TARGET_KEYS = ['path', 'file_path', 'target_file'];

/** A folder path as Cursor names its project folder after it, folded for comparing (`/Users/me/app` -> `users-me-app`). */
function projectSlug(p) {
  return p
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

/** One workspace's storage folder: its project folder, and the chats in its database or, older, in a file of their own. */
function addWorkspaceStorage(all, dir) {
  // A folder on another computer (`vscode-remote://…`) is none on this disk
  const folder = fullPathOf(all.readJson(path.join(dir, 'workspace.json'))?.folder);
  const workspace = folder ? all.workspace(all.real(folder)) : null;

  const stateDb = path.join(dir, 'state.vscdb');
  for (const { composerId, createdAt, updatedAt } of fs.existsSync(stateDb) ? readCursorComposerIndex(stateDb, all.malformedRecords) : []) {
    if (all.sessionsById.has(composerId)) continue;
    all.addSession(composerId, { workspace, title: `Cursor Composer ${composerId.slice(0, 8)}`, startedAt: createdAt, endedAt: updatedAt || createdAt, sourcePath: all.real(stateDb) });
  }

  const composerFile = path.join(dir, 'composerData.json');
  for (const composer of objectsIn(all.readJson(composerFile)?.allComposers)) addComposer(all, composer, { workspace, sourcePath: all.real(composerFile), otherwise: `cursor_${path.basename(dir)}` });
}

function addComposer(all, composer, { workspace, sourcePath, otherwise }) {
  const id = String(composer.composerId || composer.id || otherwise);
  const session = all.addSession(id, {
    workspace,
    title: composer.name || `Cursor Composer ${id.slice(0, 8)}`,
    startedAt: isoTime(composer.createdAt),
    endedAt: isoTime(composer.updatedAt, composer.createdAt),
    sourcePath
  });
  for (const op of objectsIn(composer.operations)) {
    const target = fullPathOf(op.filePath || op.uri || op.targetPath, workspace?.canonicalPath);
    if (!target) continue;
    all.call(session, {
      toolName: op.tool || 'CursorComposerApply',
      operationType: op.action === 'create' ? 'WRITE' : 'EDIT',
      target,
      timestamp: isoTime(op.timestamp, composer.updatedAt),
      sourceRecordRef: `${sourcePath}#${id}:${session.operationCount + 1}`
    });
  }
}

/**
 * The folder an agent transcript worked in: that of its first command that names one, else the
 * project folder whose name Cursor gave the transcript's, when exactly one matches.
 */
function folderOfTranscript(all, records, project) {
  const calls = records.flatMap(({ record }) => record.message.content);
  const isShell = (call) => String(call.name || '').toLowerCase() === 'shell' && call.input.working_directory && path.isAbsolute(call.input.working_directory);
  const named = calls.find(isShell);
  if (named) return all.real(named.input.working_directory);
  const matches = [...all.workspacesByPath.keys()].filter((p) => projectSlug(p) === projectSlug(project));
  return matches.length === 1 ? matches[0] : null;
}

/** An agent transcript has no times: its file's dates stand in for the chat's. */
function datesOfFile(filePath) {
  const st = lstatOrNull(filePath);
  const iso = (ms) => (ms ? new Date(Math.round(ms)).toISOString() : null);
  return { startedAt: iso(st?.birthtimeMs > 0 ? st.birthtimeMs : st?.mtimeMs), endedAt: iso(st?.mtimeMs) };
}

function addAgentTranscript(all, { filePath, sessionId, project, subagent }, records) {
  const source = all.real(filePath);
  const cwd = folderOfTranscript(all, records, project);
  const session = all.session(sessionId, all.workspace(cwd), () => ({ title: `Cursor Agent ${sessionId.slice(0, 8)}`, ...datesOfFile(filePath) }));
  if (!subagent) {
    // A chat listed in Cursor's database keeps it as its record; the transcript is its second source
    session.sourcePath ||= source;
    if (session.sourcePath !== source) session.transcriptPath = source;
  }
  for (const { lineIdx, record } of records) {
    for (const call of record.message.content) {
      addToolCall(all, session, call, { operation: operationOf(toolKey(call.name)), keys: TARGET_KEYS, cwd, timestamp: null, sourceRecordRef: `${source}#L${lineIdx + 1}` });
    }
  }
}

const foldersIn = (dir) => entriesOf(dir).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
const transcriptsIn = (dir) => entriesOf(dir).filter((e) => e.isFile() && /\.jsonl$/i.test(e.name)).map((e) => path.join(dir, e.name));
const stemOf = (p) => path.basename(p, path.extname(p));

/**
 * Cursor's agent transcripts of one project folder: `agent-transcripts/<id>/<id>.jsonl`,
 * `<id>.jsonl` directly in the folder, and subagents' `<id>/subagents/*.jsonl`. Real files in
 * real folders only.
 */
function transcriptsOfProject(projectDir) {
  const root = path.join(projectDir, 'agent-transcripts');
  if (!isRealDirectory(root)) return [];
  const project = path.basename(projectDir);
  const found = transcriptsIn(root).map((filePath) => ({ filePath, sessionId: stemOf(filePath), project, subagent: false }));
  for (const dir of foldersIn(root)) {
    const sessionId = path.basename(dir);
    const agents = path.join(dir, 'subagents');
    const own = transcriptsIn(dir).filter((f) => stemOf(f) === sessionId);
    found.push(...own.map((filePath) => ({ filePath, sessionId, project, subagent: false })));
    if (isRealDirectory(agents)) found.push(...transcriptsIn(agents).map((filePath) => ({ filePath, sessionId, project, subagent: true })));
  }
  return found;
}

function agentTranscripts(platformServices, authorizedRoots) {
  const projects = path.join(platformServices.homeDir, '.cursor', 'projects');
  if (!platformServices.isWithinAuthorizedRoots(projects, authorizedRoots)) return [];
  // Main transcripts first, so a chat's record is its own file
  return foldersIn(projects)
    .flatMap(transcriptsOfProject)
    .sort((a, b) => Number(a.subagent) - Number(b.subagent) || a.filePath.localeCompare(b.filePath));
}

export class CursorAdapter extends RecordAdapter {
  constructor() {
    super({ id: 'cursor-ide', displayName: 'Cursor', names: ['cursor'], bundles: ['230313mzl4w4u92', 'cursor'] });
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const home = platformServices.homeDir;
    const own = { role: 'CURSOR_DOTDIR', path: path.join(home, '.cursor') };
    if (platformServices.isWindowsLayout) return [own, { role: 'APP_SUPPORT', path: path.join(platformServices.getWindowsAppDataDirs().roaming, 'Cursor') }];
    const library = path.join(home, 'Library');
    return [
      own,
      { role: 'APP_SUPPORT', path: path.join(library, 'Application Support', 'Cursor') },
      { role: 'LOGS', path: path.join(library, 'Logs', 'Cursor') },
      { role: 'CACHES', path: path.join(library, 'Caches', bundleId || 'com.todesktop.230313mzl4w4u92') }
    ];
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    const all = new RecordCollector({ application, platformServices, adapterId: this.id });
    const appData = platformServices.isWindowsLayout ? platformServices.getWindowsAppDataDirs().roaming : path.join(platformServices.homeDir, 'Library', 'Application Support');
    const storage = withFoldersIn([path.join(appData, 'Cursor', 'User', 'workspaceStorage')], authorizedRoots, ['User', 'workspaceStorage']);
    for (const dir of storage.flatMap(foldersIn)) {
      addWorkspaceStorage(all, dir);
      all.recordsDone += 1;
      yield all.progress();
    }
    // ~/.cursor/projects/<project>/agent-transcripts: a chat's tool calls, structure only, like
    // Claude Code's transcripts
    for (const transcript of agentTranscripts(platformServices, authorizedRoots)) {
      const read = all.read(transcript.filePath, readTranscriptStructure);
      if (!read) continue;
      addAgentTranscript(all, transcript, read.records);
      yield all.progress();
    }
    return all.result();
  }
}

/**
 * Reads the composer (chat session) index from a Cursor workspace `state.vscdb` SQLite file: IDs
 * and times, never titles or messages. The database is opened strictly read-only and only the
 * `composer.composerData` key is read. Any failure (locked database, unknown schema) is reported
 * as a malformed record, never thrown.
 */
export function readCursorComposerIndex(stateDbPath, malformedRecords = []) {
  let db = null;
  try {
    db = new DatabaseSync(stateDbPath, { readOnly: true });
    const value = db.prepare("SELECT value FROM ItemTable WHERE key = 'composer.composerData'").get()?.value;
    if (value == null) return [];
    const { allComposers } = JSON.parse(typeof value === 'string' ? value : Buffer.from(value).toString('utf8'));
    return objectsIn(allComposers)
      .filter((c) => typeof c.composerId === 'string' && c.composerId)
      .map((c) => ({ composerId: c.composerId, createdAt: isoTime(c.createdAt), updatedAt: isoTime(c.lastUpdatedAt) }));
  } catch (err) {
    malformedRecords.push({ sourcePath: stateDbPath, lineNumber: 1, error: `Could not read Cursor composer index (${err.code || 'unreadable or unknown schema'})` });
    return [];
  } finally {
    db?.close();
  }
}
