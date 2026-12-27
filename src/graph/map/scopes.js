/**
 * What the map looks up in a scan, and its scopes: a set of files that opens by folder. A scope is
 * the whole scan (`all`), a kind of file (`group:<id>`), a session (`session:<id>`) or a part of
 * another grouping (`bucket:<grouping>:<key>`).
 */
import { NodeType, ProvenanceConfidence } from '../../models/entities.js';
import { fileTypeOf, groupBy, listedFiles, physicalBytes } from '../files.js';
import { buildTree, firstWithContents } from '../folder-tree.js';
import { groupingOf } from './groupings.js';

const { VERIFIED, INFERRED } = ProvenanceConfidence;
const SCOPES_KEPT = 6;

/** The largest file types among some files, for the details panel. */
export function typeBreakdown(files, limit = 6) {
  const types = Array.from(groupBy(files, fileTypeOf), ([type, list]) => ({ type, count: list.length, bytes: physicalBytes(list) }));
  types.sort((a, b) => b.bytes - a.bytes || b.count - a.count);
  return { types: types.slice(0, limit), otherTypes: Math.max(0, types.length - limit) };
}

/** Each session's files, with how the link to each is known: recorded, or likely. */
function linksOfSessions(state, files, byId) {
  const links = new Map((state.sessions || []).map((s) => [s.id, new Map()]));
  for (const file of files) {
    const known = file.provenanceConfidence === VERIFIED ? VERIFIED : INFERRED;
    for (const id of file.sessionIds || []) links.get(id)?.set(file.id, known);
  }
  for (const { sourceId, targetId, confidence } of state.provenanceEdges || []) {
    const own = links.get(targetId);
    if (own && byId.has(sourceId) && !own.has(sourceId)) own.set(sourceId, confidence);
  }
  return links;
}

function lookUp(state) {
  const files = listedFiles(state);
  const byId = new Map(files.map((f) => [f.id, f]));
  const pick = (ids) => Array.from(ids, (id) => byId.get(id)).filter(Boolean);
  const links = linksOfSessions(state, files, byId);
  return {
    state,
    files,
    sessions: state.sessions || [],
    pick,
    links,
    filesOfSession: (id) => pick(links.get(id).keys()),
    filesOfSessions: () => pick(new Set([...links.values()].flatMap((own) => [...own.keys()]))),
    title: state.application?.name || 'All files',
    now: Date.parse(state.scan?.completedAt || '') || Date.now(),
    scopes: new Map()
  };
}

/** Which files are in the Quarantine, by their places in the list. */
function movedOut(files) {
  const places = [];
  files.forEach((f, i) => f.quarantined && places.push(i));
  return places.join();
}

// Kept until a file goes to the Quarantine or comes back
const kept = new WeakMap();
export function scanOf(state) {
  const { artifacts = [] } = state;
  const out = movedOut(artifacts);
  const last = kept.get(state);
  if (last?.artifacts === artifacts && last.out === out) return last.scan;
  const scan = lookUp(state);
  kept.set(state, { artifacts, out, scan });
  return scan;
}

export const costOf = (state, sessionId) => state.promptCosts?.sessions?.[sessionId] || null;
export const titleOf = (session) => session.title || session.externalSessionId || 'Session';

/** Each kind of scope: its files, the levels above it, and the mark in its middle. */
const SCOPES = {
  group({ state, pick, title }, id) {
    const group = (state.artifactGroups || []).find((g) => g.id === id);
    if (!group) return null;
    const files = pick(group.artifactIds);
    return {
      files,
      title: group.name,
      above: [{ id: 'root', title }],
      mark: () => ({ nodeType: NodeType.ARTIFACT_GROUP, artifactType: group.artifactType, extra: { breakdown: typeBreakdown(files) } })
    };
  },
  session({ state, sessions, links, filesOfSession, title }, id) {
    const session = sessions.find((s) => s.id === id);
    if (!session) return null;
    return {
      files: filesOfSession(id),
      links: links.get(id),
      title: titleOf(session),
      above: [{ id: 'root', title }, { id: 'sessions', title: 'Sessions' }],
      mark: () => ({ nodeType: NodeType.SESSION, extra: { session, cost: costOf(state, id) } })
    };
  },
  bucket({ files, now, title }, id) {
    const cut = id.indexOf(':');
    const [name, key] = [id.slice(0, cut), id.slice(cut + 1)];
    const grouping = groupingOf(name);
    const bucket = grouping?.buckets(files).find((b) => b.key === key);
    if (!bucket) return null;
    return {
      files: files.filter((f) => grouping.keyOf(f, now) === key),
      title: bucket.label,
      above: [{ id: `root:${name}`, title }],
      mark: () => ({ extra: { bucket: { grouping: name, ...bucket } } })
    };
  }
};

function readScope(scan, id) {
  if (id === 'all') return { id, levelId: 'root', files: scan.files, title: scan.title, above: [] };
  const cut = id.indexOf(':');
  const kind = id.slice(0, cut);
  const scope = Object.hasOwn(SCOPES, kind) ? SCOPES[kind](scan, id.slice(cut + 1)) : null;
  return scope && { id, levelId: id, ...scope };
}

/** A scope with its folders, or null for one that is not there. The last few opened are kept. */
export function scopeOf(scan, id) {
  const { scopes } = scan;
  const scope = scopes.get(id) || readScope(scan, id);
  if (!scope) return null;
  scope.tree ||= buildTree(scope.files);
  // The folder that holds all of it
  scope.top ||= firstWithContents(scope.tree.root);
  scopes.delete(id);
  scopes.set(id, scope);
  if (scopes.size > SCOPES_KEPT) scopes.delete(scopes.keys().next().value);
  return scope;
}
