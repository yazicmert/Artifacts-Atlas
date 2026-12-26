/**
 * What the window shows of one mark on the map: where a file came from, and the first prompt of
 * the sessions behind it. A prompt is read from its transcript now, for display only, and only
 * from inside the folders the scan covered; nothing of it is stored (AGENTS.md rule 6).
 */
import { recordsOfSession } from '../adapters/record-formats.js';
import { traceFile } from '../graph/origin-trace.js';
import { isMadeUpTitle } from '../models/entities.js';
import { promptExcerpt, readSessionFirstPrompt } from '../provenance/session-prompt.js';

const NOT_RECORDED = { available: false, reason: 'NOT_RECORDED_FOR_THIS_APP' };

const byIdOf = (list) => new Map((list || []).map((x) => [x.id, x]));

/** Where a file came from (graph/origin-trace.js); null for what is no file of the scan. */
export const inspectNodeProvenance = (service, fileId) => traceFile(service.activeState, fileId);

/**
 * The sessions a map node belongs to: a session itself, anything inside a session's levels,
 * a tool call, or a file (every session linked to it).
 */
export function sessionsForNode(service, nodeId) {
  const { sessions, operations, artifacts } = service.activeState;
  const id = String(nodeId || '');
  const inSession = /(?:^|:)session:([^:]+)/.exec(id)?.[1];
  const byId = byIdOf(sessions);
  const itself = byId.get(inSession) || byId.get(id);
  if (itself) return [itself];
  const call = (operations || []).find((op) => op.id === id);
  const ids = call ? [call.sessionId] : (artifacts || []).find((a) => a.id === id)?.sessionIds || [];
  return ids.map((sessionId) => byId.get(sessionId)).filter(Boolean);
}

/** First prompt of a session, read from its transcript now. */
export function readPromptOf(service, session) {
  const roots = service.activeState.authorizedRoots || [];
  if (!session?.sourcePath || !service.platformServices.isWithinAuthorizedRoots(session.sourcePath, roots)) return NOT_RECORDED;
  if (!session.recordSource) return readSessionFirstPrompt(session);
  // A record recognised by its shape or a definition is read the way the scan recognised it
  const records = recordsOfSession(session, { definitions: service.scanDefinitions || undefined });
  return records ? readSessionFirstPrompt(session, { records }) : NOT_RECORDED;
}

/**
 * Adds each session's first prompt to the session marks of a map level, for display. The
 * level is built fresh for every request; the prompt is put on that copy only, never on
 * the session, the scan state or the index. A session whose title was made up from its ID
 * is labelled by its prompt instead.
 */
export function decorateLevelWithPrompts(service, level) {
  if (!Array.isArray(level?.nodes)) return level;
  const byId = byIdOf(service.activeState.sessions);
  const labels = new Map();
  for (const node of level.nodes) {
    const session = byId.get(node.metadata?.session?.id);
    const prompt = session && readPromptOf(service, session);
    if (!prompt?.available) continue;
    node.metadata = { ...node.metadata, firstPrompt: promptExcerpt(prompt.text, 200) };
    if (!isMadeUpTitle({ title: node.label, externalSessionId: session.externalSessionId })) continue;
    // About as long as the made-up title it replaces, so a full ring of sessions stays readable
    node.label = promptExcerpt(prompt.text, 24);
    labels.set(`session:${session.id}`, node.label);
  }
  // The breadcrumb names an opened session the same way its mark does
  level.breadcrumb = (level.breadcrumb || []).map((crumb) => (labels.has(crumb.id) ? { ...crumb, title: labels.get(crumb.id) } : crumb));
  return level;
}

/** First prompt of each session behind a node, the earliest sessions first. */
export function describeNodePrompts(service, nodeId, { limit = 3 } = {}) {
  const startOf = (s) => String(s.startedAt || '');
  const sessions = sessionsForNode(service, nodeId).sort((a, b) => startOf(a).localeCompare(startOf(b)));
  const prompts = sessions.slice(0, limit).map((session) => ({
    sessionId: session.id,
    // A title made up from the session ID says nothing; the window shows "Session" instead
    title: isMadeUpTitle(session) ? null : session.title,
    startedAt: session.startedAt,
    ...readPromptOf(service, session)
  }));
  return { prompts, sessionCount: sessions.length };
}
