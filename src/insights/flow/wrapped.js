/**
 * Wrapped for a set of sessions: each session's record found and read, one at a time, then the
 * totals (wrapped-totals.js).
 */
import { ROLLOUT_FILE, rolloutStem } from '../../provenance/codex-rollout.js';
import { cursorTranscriptRecord, isCursorAgentTranscript, openCursorStore } from '../cursor-records.js';
import { analyzeSessionFlow } from './session-flow.js';
import { wrappedOf } from './wrapped-totals.js';

const timeOf = (text) => {
  const t = Date.parse(text || '');
  return Number.isFinite(t) ? t : null;
};

/** Records without times: the session's own dates stand in, for the period. */
function withSessionDates(flow, session) {
  flow.numbers.startedAt ??= timeOf(session.startedAt);
  flow.numbers.endedAt ??= timeOf(session.endedAt);
  return flow;
}

/** Cursor's chats share one database: opened read-only once, closed at the end. */
class CursorStores {
  #stores = new Map();

  of(dbPath) {
    if (!this.#stores.has(dbPath)) this.#stores.set(dbPath, openCursorStore(dbPath));
    return this.#stores.get(dbPath);
  }

  close() {
    for (const store of this.#stores.values()) store?.close();
  }
}

/** A Cursor chat from its database, or null when the transcript has to give it. */
function flowOfCursorStore(session, stores, options, withNotes) {
  const { sessionId } = options;
  const store = session.cursor?.dbPath && sessionId ? stores.of(session.cursor.dbPath) : null;
  if (!store) return null;
  try {
    const flow = analyzeSessionFlow(session.sourcePath, { ...options, records: store.records(String(sessionId), { cwd: session.cursor.cwd || null, withNotes }) });
    return flow.numbers.promptCount ? flow : null;
  } catch {
    // Locked or changed
    return null;
  }
}

/** A session of an application without an adapter (record-formats.js). */
function flowOfRecords(session, options, withNotes) {
  const records = session.readRecords({ withNotes });
  return records ? withSessionDates(analyzeSessionFlow(session.sourcePath, { ...options, records }), session) : null;
}

function flowOfTranscript(session, options, withNotes) {
  const transcript = session.cursor ? session.cursor.transcriptPath : session.sourcePath;
  if (!transcript || !ROLLOUT_FILE.test(transcript)) return null;
  if (!session.cursor && !isCursorAgentTranscript(transcript)) return analyzeSessionFlow(transcript, options);
  const sessionId = options.sessionId || rolloutStem(transcript);
  const transform = (record) => cursorTranscriptRecord(record, { sessionId, withNotes });
  // Cursor's transcripts have no times
  return withSessionDates(analyzeSessionFlow(transcript, { ...options, transform, cwd: session.cursor?.cwd || null }), session);
}

function flowOf(session, stores, options, withNotes) {
  const fromStore = flowOfCursorStore(session, stores, options, withNotes);
  if (fromStore) return fromStore;
  return typeof session.readRecords === 'function' ? flowOfRecords(session, options, withNotes) : flowOfTranscript(session, options, withNotes);
}

const isOutside = ({ startedAt, endedAt }, from, to) =>
  (from !== null && endedAt !== null && endedAt < from) || (to !== null && startedAt !== null && startedAt > to);

/**
 * Wrapped for a set of sessions. Reads one transcript at a time and yields between them, so it can
 * be cancelled.
 *
 * @param {Array<{id:string, externalSessionId?:string, sourcePath:string, title?:string, workspaceId?:string}>} sessions
 */
export async function buildWrapped(sessions, { platformServices = null, signal = null, from = null, to = null, fileOutcome, history = null, missingFolders = [], withLinks = false, textOf = null, notesOf = null } = {}) {
  // The network counts a copied prompt once by itself (copied-prompts.js): a prompt is asked for
  // there by its place in its chat, which has to stay
  const seenRecords = withLinks ? null : new Set();
  const common = { history, missingFolders, platformServices, from, to, withLinks, textOf, notesOf, seenRecords, fileOutcome };
  const flows = [];
  let agentSessions = 0;
  const stores = new CursorStores();
  try {
    for (const session of sessions) {
      if (signal?.aborted) throw new Error('WRAPPED_CANCELLED');
      if (!session) continue;
      const own = { sessionId: session.externalSessionId || null, sessionKey: session.id, sessionEnd: timeOf(session.endedAt) };
      const flow = flowOf(session, stores, { ...common, ...own }, notesOf !== null);
      if (!flow || isOutside(flow.numbers, from, to)) continue;
      // An agent's own session has no prompt of the person: it is only told that it is there
      if (flow.numbers.agentSession) agentSessions += 1;
      if (flow.numbers.promptCount === 0) continue;
      flows.push({ sessionId: session.id, title: session.title || null, workspaceId: session.workspaceId || null, ...(session.fromPromptHistory ? { fromPromptHistory: true } : {}), ...flow });
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    stores.close();
  }
  return wrappedOf(flows, { history, agentSessions });
}
