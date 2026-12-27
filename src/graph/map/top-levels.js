/** The top of the map: the app with its kinds of files, the same files grouped another way, and every session. */
import { NodeType } from '../../models/entities.js';
import { fileTypeOf, groupBy, summarize } from '../files.js';
import { currentTotals } from '../scan-totals.js';
import { MAX_TYPES, groupingOf } from './groupings.js';
import { appNode, firstOf, largestFirst, levelOf, summaryNode } from './marks.js';
import { measuredMarks } from './measured.js';
import { costOf, titleOf } from './scopes.js';

export const LEVEL_MAX_SESSIONS = 40;

const sessionsMark = (scan, drillId = null) =>
  summaryNode({ id: 'sessions', nodeType: NodeType.SESSION, label: `Sessions (${scan.sessions.length})`, summary: summarize(scan.filesOfSessions()), drillId });

export function rootLevel(scan) {
  const { state, files, sessions, title } = scan;
  const kinds = (state.artifactGroups || [])
    .map((group) => ({ group, own: scan.pick(group.artifactIds) }))
    .filter(({ own }) => own.length)
    .map(({ group, own }) => {
      const id = `group:${group.id}`;
      return summaryNode({ id, nodeType: NodeType.ARTIFACT_GROUP, label: group.name, summary: summarize(own), drillId: id, artifactType: group.artifactType });
    });
  // What was measured as a whole is told with the top, so it reads like the header:
  // listed files and their size, plus the size of measured folders
  const { listedBytes: bytes, measuredFileCount, measuredBytes } = currentTotals(state);
  return levelOf({
    id: 'root',
    breadcrumb: [{ id: 'root', title }],
    parentId: null,
    center: appNode(state.application, { ...summarize(files), bytes, measuredFileCount, measuredBytes }),
    children: [...largestFirst(kinds), ...(sessions.length ? [sessionsMark(scan, 'sessions')] : []), ...measuredMarks(state)]
  });
}

export function groupingLevel(scan, { grouping: name }) {
  const { state, files, now, title } = scan;
  const grouping = groupingOf(name);
  const byKey = groupBy(files, (f) => grouping.keyOf(f, now));
  const children = grouping
    .buckets(files)
    .filter(({ key }) => byKey.has(key))
    .map(({ key, label }) => {
      const id = `bucket:${name}:${key}`;
      return summaryNode({ id, label, summary: summarize(byKey.get(key)), drillId: id, extra: { bucket: { grouping: name, key } } });
    });
  const isCut = grouping.keyOf === fileTypeOf && byKey.size > children.length;
  return levelOf({
    id: `root:${name}`,
    breadcrumb: [{ id: `root:${name}`, title }],
    parentId: null,
    center: appNode(state.application, summarize(files)),
    children,
    note: isCut ? `Showing the ${MAX_TYPES} file types that take the most space out of ${byKey.size.toLocaleString('en-US')}.` : null
  });
}

export function sessionsLevel(scan) {
  const { state, sessions, title } = scan;
  const marks = sessions.map((session) => {
    const id = `session:${session.id}`;
    const summary = summarize(scan.filesOfSession(session.id));
    return summaryNode({ id, nodeType: NodeType.SESSION, label: titleOf(session), summary, drillId: id, extra: { session, cost: costOf(state, session.id) } });
  });
  // Those that left the most behind come first
  const left = ({ metadata }) => metadata.cost?.costBytes || 0;
  const count = ({ metadata }) => metadata.summary.artifactCount;
  marks.sort((a, b) => left(b) - left(a) || count(b) - count(a));
  const { shown, note } = firstOf(marks, LEVEL_MAX_SESSIONS, (n, all) => `Showing the ${n} sessions that left the most behind out of ${all}.`);
  return levelOf({
    id: 'sessions',
    breadcrumb: [{ id: 'root', title }, { id: 'sessions', title: 'Sessions' }],
    parentId: 'root',
    center: sessionsMark(scan),
    children: shown,
    note
  });
}
