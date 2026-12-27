/** Where one file came from: the links from it to its tool calls, sessions, project and app, step by step. */
import { EdgeType, NodeType, createProvenanceEdgeModel } from '../models/entities.js';
import { listedFiles } from './files.js';

/** No chain of links is longer: file, source file, tool call, session, project, app. */
const MAX_STEPS = 6;

/** What these ids stand for in the scan; one that is not there (or in the Quarantine) is left out. */
function placesOf(state, ids) {
  const places = new Map();
  const add = (list, type, labelOf) => {
    for (const x of list || []) if (ids.has(x.id)) places.set(x.id, { type, label: labelOf(x) });
  };
  add([state.application].filter(Boolean), NodeType.AI_APPLICATION, (x) => x.name);
  add(state.workspaces, NodeType.WORKSPACE, (x) => x.name);
  add(state.artifactGroups, NodeType.ARTIFACT_GROUP, (x) => x.name);
  add(state.sessions, NodeType.SESSION, (x) => x.title);
  add(state.operations, NodeType.OPERATION, (x) => `${x.toolName} (#${x.sequence})`);
  add(listedFiles(state), NodeType.ARTIFACT, (x) => x.name);
  add([{ id: state.unknownOriginNodeId }], NodeType.UNKNOWN_ORIGIN, () => 'Unknown / Unverified Origin');
  return places;
}

/** The links that begin at each of these ids, in the ids' order; one recorded twice is one. */
function linksFrom(ids, edges = []) {
  const from = new Map(ids.map((id) => [id, new Map()]));
  for (const edge of edges) from.get(edge.sourceId)?.set(edge.id, edge);
  return [...from.values()].flatMap((links) => [...links.values()]);
}

/** What names the file as its own source, and the kind of file it is among, as a link like the others. */
function linksInto(fileId, { provenanceEdges, artifactGroups }) {
  const groups = (artifactGroups || []).filter((g) => g.artifactIds.includes(fileId));
  return [
    ...(provenanceEdges || []).filter((e) => e.targetId === fileId),
    ...groups.map((g) => createProvenanceEdgeModel({ sourceId: g.id, targetId: fileId, edgeType: EdgeType.CONTAINS, explanation: `Group '${g.name}' contains artifact.` }))
  ];
}

/** Links as the details tell them; `end` is the end of each that is not the one it is told from. */
function hopsOf(state, links, end, { depth, direction }) {
  const places = placesOf(state, new Set(links.map((e) => e[end])));
  return links
    .filter((e) => places.has(e[end]))
    .map((e) => {
      const { type, label } = places.get(e[end]);
      return { depth, direction, edgeId: e.id, edgeType: e.edgeType, confidence: e.confidence, fromNodeId: e.sourceId, toNodeId: e.targetId, toNodeLabel: label, toNodeType: type, explanation: e.explanation };
    });
}

/** @returns null for an id that is no listed file */
export function traceFile(state, fileId) {
  if (!listedFiles(state).some((f) => f.id === fileId)) return null;
  const hops = [];
  const reached = new Set([fileId]);
  for (let depth = 1, now = [fileId]; now.length && depth <= MAX_STEPS; depth++) {
    const up = hopsOf(state, linksFrom(now, state.provenanceEdges), 'targetId', { depth, direction: 'UPSTREAM' });
    hops.push(...up);
    if (depth === 1) hops.push(...hopsOf(state, linksInto(fileId, state), 'sourceId', { depth, direction: 'DOWNSTREAM' }));
    now = [...new Set(up.map((h) => h.toNodeId))].filter((id) => !reached.has(id));
    now.forEach((id) => reached.add(id));
  }
  return {
    selectedNodeId: fileId,
    highlightedNodeIds: [...new Set([fileId, ...hops.flatMap((h) => [h.fromNodeId, h.toNodeId])])],
    provenanceHops: hops
  };
}

/** The other files of its sessions; of a file without one, those of its kind. */
export function relatedFileIds(state, fileId) {
  const files = listedFiles(state);
  const file = files.find((f) => f.id === fileId);
  if (!file) return [];
  const isRelated = file.sessionIds.length ? (f) => f.sessionIds.some((id) => file.sessionIds.includes(id)) : (f) => file.groupId && f.groupId === file.groupId;
  return files.filter((f) => f !== file && isRelated(f)).map((f) => f.id);
}
