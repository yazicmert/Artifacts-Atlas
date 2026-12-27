import path from 'node:path';
import { EdgeType, ProvenanceConfidence, createEvidenceModel, createProvenanceEdgeModel, stableId, WRITE_OPERATION_TYPES } from '../models/entities.js';
import { ORIGIN_RULES } from './origin-rules.js';
import { attributeBulkFolders, buildShellOutputIndex, listOf } from './shell-output-index.js';

export const UNKNOWN_ORIGIN_RULE_ID = 'provenance.unknown.no_verified_ledger';

/** The shortest session ID looked for in a path, and how much of it the look-up goes by. */
const ID_KEY_CHARS = 6;
/** An ID starts at the start of a name or after one of these. */
const BEFORE_AN_ID = new Set(['/', '\\', '_', '.', '-']);

/** What is known of the sessions of a scan, looked up by path, and the links found from it. */
class Origins {
  constructor({ artifacts, application, workspaces, sessions, operations }) {
    this.application = application;
    this.evidence = [];
    this.edges = [];
    // A folder an editor's AI extension keeps outside it is named by that extension
    this.appDataFolders = (application?.knownDataDirectories || []).map((d) => ({ root: path.resolve(d.path), owner: d.ownerName || application.name }));

    this.sessionsById = new Map(sessions.map((s) => [s.id, s]));
    this.sessionsBySourcePath = new Map();
    for (const session of sessions) if (session.sourcePath) listOf(this.sessionsBySourcePath, session.sourcePath).push(session);
    this.indexSessionIds(sessions);

    // Only tool calls that write a file link it to a session; reading it does not
    this.writesByPath = new Map();
    for (const op of operations) if (op.targetPath && WRITE_OPERATION_TYPES.has(op.operationType)) listOf(this.writesByPath, op.targetPath).push(op);
    this.indexWrittenNames(artifacts);

    this.shellIndex = buildShellOutputIndex(operations, {
      blockedRoots: [...workspaces.map((ws) => ws.canonicalPath), ...this.appDataFolders.map((f) => f.root)]
    });
  }

  titleOf(sessionId) {
    return this.sessionsById.get(sessionId)?.title || sessionId;
  }

  writesOf(artifact) {
    return this.writesByPath.get(artifact.canonicalPath) || [];
  }

  /** By the ID's first characters, so the work per file does not grow with the number of sessions. */
  indexSessionIds(sessions) {
    this.idsByStart = new Map();
    sessions.forEach((session, order) => {
      const id = session.externalSessionId;
      if (id && id.length >= ID_KEY_CHARS) listOf(this.idsByStart, id.slice(0, ID_KEY_CHARS)).push({ session, order });
    });
  }

  /** The sessions whose ID stands in a path, in the order of the sessions. */
  sessionsNamedIn(file) {
    const found = new Map();
    for (let i = 0; i + ID_KEY_CHARS <= file.length; i++) {
      if (i > 0 && !BEFORE_AN_ID.has(file[i - 1])) continue;
      for (const { session, order } of this.idsByStart.get(file.slice(i, i + ID_KEY_CHARS)) || []) {
        if (file.startsWith(session.externalSessionId, i)) found.set(order, session);
      }
    }
    return [...found].sort((a, b) => a[0] - b[0]).map(([, session]) => session);
  }

  /** Files a session wrote, by project and name without its ending, so a build output finds its source at once. */
  indexWrittenNames(artifacts) {
    this.writtenByStem = new Map();
    for (const file of artifacts) {
      if (!file.workspaceId || this.writesOf(file).length === 0) continue;
      const list = listOf(this.writtenByStem, `${file.workspaceId}\0${path.basename(file.name, file.extension)}`);
      // The first two are enough: one of them is not the output itself
      if (list.length < 2) list.push(file);
    }
  }

  writtenNamed(workspaceId, stem) {
    return this.writtenByStem.get(`${workspaceId}\0${stem}`) || [];
  }

  /** A link the app's own records or the disk state outright. */
  edge(sourceId, targetId, edgeType, explanation) {
    this.edges.push(createProvenanceEdgeModel({ sourceId, targetId, edgeType, confidence: ProvenanceConfidence.VERIFIED, explanation }));
  }

  /** Links a file to what it came from, with the evidence for it. */
  link(artifact, { to, edgeType, confidence, ...evidence }) {
    const found = createEvidenceModel({ subjectId: artifact.id, confidence, ...evidence });
    artifact.evidence.push(found);
    this.evidence.push(found);
    artifact.provenanceConfidence = confidence;
    this.edges.push(createProvenanceEdgeModel({ sourceId: artifact.id, targetId: to, edgeType, confidence, evidenceIds: [found.id], explanation: found.summary }));
  }
}

/** Workspace → application, session → workspace or application, operation → session. */
function linkRecords(origins, { application, workspaces, sessions, operations }) {
  for (const ws of application ? workspaces : []) {
    origins.edge(ws.id, application.id, EdgeType.BELONGS_TO, `Workspace ${ws.name} is registered in ${application.name} metadata.`);
  }
  for (const session of sessions) {
    if (session.workspaceId) origins.edge(session.id, session.workspaceId, EdgeType.BELONGS_TO, `Session ${session.title} executed inside workspace.`);
    else if (application) origins.edge(session.id, application.id, EdgeType.BELONGS_TO, `Session ${session.title} belongs to ${application.name}.`);
  }
  for (const op of operations) {
    origins.edge(op.id, op.sessionId, EdgeType.GENERATED_DURING, `Tool operation ${op.toolName} (#${op.sequence}) recorded in session ledger.`);
  }
}

/** No rule found an origin: said so, never made up from times that lie close together. */
function linkUnknown(artifact, origins, unknownOriginNodeId) {
  origins.link(artifact, {
    to: unknownOriginNodeId,
    edgeType: EdgeType.POSSIBLY_RELATED_TO,
    confidence: ProvenanceConfidence.UNKNOWN,
    sourceType: 'UNATTRIBUTED_FILESYSTEM_ENTRY',
    sourceRef: artifact.canonicalPath,
    ruleId: UNKNOWN_ORIGIN_RULE_ID,
    summary:
      'No direct tool operation record or dedicated application container links this file to an AI session. Timestamp correlation alone is not treated as provenance.',
    details: { workspaceId: artifact.workspaceId }
  });
  if (artifact.workspaceId) origins.edge(artifact.id, artifact.workspaceId, EdgeType.CONTAINS, 'File is physically located inside the workspace directory.');
}

export class ProvenanceEngine {
  /**
   * Resolves provenance for all indexed artifacts against discovered applications,
   * workspaces, sessions, and operations (origin-rules.js).
   */
  analyzeProvenance({ artifacts = [], application = null, workspaces = [], sessions = [], operations = [], bulkFolders = [] }) {
    const records = { artifacts, application, workspaces, sessions, operations };
    const unknownOriginNodeId = stableId('unk', application ? application.id : 'global');
    const origins = new Origins(records);
    linkRecords(origins, records);
    attributeBulkFolders(bulkFolders, origins.shellIndex);
    for (const artifact of artifacts) {
      if (!ORIGIN_RULES.some((rule) => rule(artifact, origins))) linkUnknown(artifact, origins, unknownOriginNodeId);
    }
    return { artifacts, provenanceEdges: origins.edges, evidence: origins.evidence, unknownOriginNodeId };
  }
}
