/**
 * What became of the files a session wrote: from the one save time a file has and the writes and
 * hours the scan recorded. Dates and paths only, no file is opened.
 */
import fs from 'node:fs';
import path from 'node:path';

/** A written file whose time is this much later than the session's last write was changed later. */
const CHANGED_LATER_SLACK_MS = 2 * 60 * 1000;

/**
 * What became of a file after a session last wrote it. Only the file's last save time is known
 * (no earlier ones), so this compares that time with the writes every session of the scan
 * recorded and with the hours each session ran (`history`, writeHistory()):
 *   kept                       its time is the session's last write: as the session left it
 *   rewritten-later            a later session wrote it again (recorded)
 *   rewritten-by-other-app     another app the user added wrote it later (recorded; peer-links.js)
 *   changed-in-session         saved again while this session still ran, by no write it
 *                              recorded: a command it ran (a formatter, a build), or you
 *   changed-in-other-session   saved again while another session ran, which recorded no write
 *   changed-outside            saved again when no session ran: by you or another program
 *   changed-later              saved again, with no history to tell when
 *   gone                       the file is not there; its project folder is
 *   folder-gone                the whole project folder is not where it was: moved, renamed,
 *                              deleted or on a disk that is not connected
 *   unknown
 */
export function fileStatus(filePath, lastWriteAt, platformServices, { history = null, sessionKey = null, missingFolders = [] } = {}) {
  if (platformServices && platformServices.isProtectedSystemPath(filePath)) return 'unknown';
  let st;
  try {
    st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  } catch {
    return 'unknown';
  }
  if (!st) return missingFolders.some((dir) => filePath.startsWith(dir + path.sep)) ? 'folder-gone' : 'gone';
  if (!st.isFile()) return 'unknown';
  if (lastWriteAt === null) return 'kept';
  if (history && history.writtenLaterBy(filePath, lastWriteAt + CHANGED_LATER_SLACK_MS, sessionKey)) return 'rewritten-later';
  if (history && history.otherAppWroteLater(filePath, lastWriteAt + CHANGED_LATER_SLACK_MS)) return 'rewritten-by-other-app';
  if (st.mtimeMs <= lastWriteAt + CHANGED_LATER_SLACK_MS) return 'kept';
  if (!history) return 'changed-later';
  const running = history.sessionsAt(st.mtimeMs, filePath);
  if (running.includes(sessionKey)) return 'changed-in-session';
  return running.length ? 'changed-in-other-session' : 'changed-outside';
}

export const CHANGED_STATUSES = new Set(['changed-later', 'changed-in-session', 'changed-in-other-session', 'changed-outside']);

/**
 * The writes every session of a scan recorded (WRITE / EDIT / PATCH operations with a time)
 * and the hours each ran, for fileStatus(). `operations` and `sessions` are the scan's models:
 * numbers, paths and times only. `peers` are other apps the user added (peerWriteHistory()): what
 * they wrote, and when they ran in the project a file is in.
 */
export function writeHistory(operations, sessions, { writeTypes = new Set(['WRITE', 'EDIT', 'PATCH']), peers = [] } = {}) {
  const byPath = new Map();
  for (const op of operations || []) {
    if (!op || !writeTypes.has(op.operationType) || !op.targetPath) continue;
    const time = Date.parse(op.timestamp || '');
    if (!Number.isFinite(time)) continue;
    const list = byPath.get(op.targetPath) || [];
    list.push({ sessionKey: op.sessionId, time });
    byPath.set(op.targetPath, list);
  }
  const windows = [];
  for (const s of sessions || []) {
    const from = Date.parse(s.startedAt || '');
    const to = Date.parse(s.endedAt || s.startedAt || '');
    if (Number.isFinite(from) && Number.isFinite(to)) windows.push({ sessionKey: s.id, from: from - 60000, to: to + CHANGED_LATER_SLACK_MS });
  }
  for (const s of peers.flatMap((p) => p.sessions)) {
    const from = Date.parse(s.startedAt || '');
    const to = Date.parse(s.endedAt || s.startedAt || '');
    if (s.folder && Number.isFinite(from) && Number.isFinite(to)) windows.push({ sessionKey: `other-app:${s.id}`, folder: s.folder, from: from - 60000, to: to + CHANGED_LATER_SLACK_MS });
  }
  const peerTimes = (filePath) => peers.flatMap((p) => p.writeTimes.get(filePath) || []);
  const writesOf = (filePath) => {
    const direct = byPath.get(filePath);
    if (direct) return direct;
    try {
      return byPath.get(fs.realpathSync(filePath)) || [];
    } catch {
      return [];
    }
  };
  return {
    /** The times any session recorded a write to the file. */
    writeTimes: (filePath) => [...writesOf(filePath).map((w) => w.time), ...peerTimes(filePath)],
    otherAppWroteLater: (filePath, after) => peerTimes(filePath).some((time) => time > after),
    writtenLaterBy: (filePath, after, sessionKey) => writesOf(filePath).some((w) => w.sessionKey !== sessionKey && w.time > after),
    sessionsWriting: (filePath) => new Set(writesOf(filePath).map((w) => w.sessionKey)),
    sessionsAt: (time, filePath = '') =>
      windows.filter((w) => time >= w.from && time <= w.to && (!w.folder || filePath.startsWith(w.folder + path.sep))).map((w) => w.sessionKey)
  };
}

/** How many of the files are in each state. */
export function countOutcomes(files) {
  const is = (status) => files.filter((f) => f.status === status).length;
  return {
    filesWritten: files.length,
    filesKept: is('kept'),
    filesRewrittenLater: is('rewritten-later'),
    filesRewrittenByOtherApp: is('rewritten-by-other-app'),
    filesChangedLater: files.filter((f) => CHANGED_STATUSES.has(f.status)).length,
    filesChangedInSession: is('changed-in-session'),
    filesChangedInOtherSession: is('changed-in-other-session'),
    filesChangedOutside: is('changed-outside'),
    filesGone: is('gone'),
    filesFolderGone: is('folder-gone'),
    filesUnknown: is('unknown')
  };
}

/**
 * Files over several sessions: each once, as the last session that wrote it left it, and how many
 * sessions wrote each.
 */
export function filesOver(flows) {
  const last = new Map();
  const writers = new Map();
  for (const f of flows) {
    for (const file of f.files || []) {
      const prev = last.get(file.path);
      if (!prev || (file.lastWrite ?? -Infinity) > (prev.lastWrite ?? -Infinity)) last.set(file.path, file);
      writers.set(file.path, (writers.get(file.path) || new Set()).add(f.sessionId));
    }
  }
  return { outcomes: countOutcomes([...last.values()]), writers };
}
