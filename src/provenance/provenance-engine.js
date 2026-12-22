import path from 'node:path';
import { toPathKey } from '../platform/path-keys.js';
import {
  EdgeType,
  ProvenanceConfidence,
  createEvidenceModel,
  createProvenanceEdgeModel,
  stableId,
  WRITE_OPERATION_TYPES,
  SHELL_OUTPUT_OPERATION_TYPES
} from '../models/entities.js';

export const SHELL_OUTPUT_RULE_ID = 'provenance.inferred.shell_output';
/** The file is, most likely, the record of a session of an application without an adapter. */
export const RECOGNISED_SESSION_RECORD_RULE_ID = 'provenance.inferred.session_record';

/** A file born this long before its session started was not made by it (narrowing only). */
export const BORN_BEFORE_SESSION_MS = 60 * 1000;
export const UNKNOWN_ORIGIN_RULE_ID = 'provenance.unknown.no_verified_ledger';

/**
 * Paths named as output by commands sessions ran (SHELL_OUTPUT / SHELL_OUTPUT_DIR operations),
 * indexed by path so a file is matched by looking up itself and the folders above it: the
 * work per file grows with its depth, not with the number of commands. A folder output that is
 * a project folder or an app data folder, or holds one, is not used as a folder: everything a
 * user keeps there would otherwise be linked to one command.
 */
export function buildShellOutputIndex(operations, { blockedRoots = [] } = {}) {
  const exact = new Map();
  const trees = new Map();
  const blocked = new Set();
  for (const root of blockedRoots) {
    if (!root) continue;
    let d = path.resolve(root);
    for (;;) {
      blocked.add(d);
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  let count = 0;
  for (const op of operations) {
    if (!op.targetPath || !SHELL_OUTPUT_OPERATION_TYPES.has(op.operationType)) continue;
    const p = path.resolve(op.targetPath);
    if (blocked.has(p)) continue;
    const map = op.operationType === 'SHELL_OUTPUT_DIR' ? trees : exact;
    const list = map.get(p) || [];
    list.push(op);
    map.set(p, list);
    count += 1;
  }
  return {
    size: count,
    /** The operations whose output is this path or a folder holding it. */
    lookup(filePath) {
      if (count === 0) return [];
      const p = path.resolve(filePath);
      const found = [...(exact.get(p) || [])];
      for (let d = p; ; ) {
        const list = trees.get(d);
        if (list) found.push(...list);
        const up = path.dirname(d);
        if (up === d) break;
        d = up;
      }
      return found;
    }
  };
}

/**
 * Dependency and Git folders measured as a whole (`scan.bulkFolders`) are never listed, so a
 * file-by-file link cannot reach them. A folder that is, or lies inside, a command's output
 * (`npm install` -> node_modules, `git clone` -> the clone's .git) gets the IDs of those
 * sessions, so the numbers can count it as likely made with the app. It stays measured only:
 * never listed, never selectable.
 */
export function attributeBulkFolders(bulkFolders, shellIndex) {
  let attributed = 0;
  for (const folder of bulkFolders || []) {
    if (!folder || typeof folder.path !== 'string') continue;
    const ops = shellIndex.lookup(folder.path);
    if (ops.length === 0) {
      delete folder.sessionIds;
      continue;
    }
    folder.sessionIds = Array.from(new Set(ops.map((op) => op.sessionId)));
    attributed += 1;
  }
  return attributed;
}

export class ProvenanceEngine {
  /**
   * Resolves provenance for all indexed artifacts against discovered applications,
   * workspaces, sessions, and operations.
   *
   * Never fabricates a session-to-file link from timestamp proximity alone.
   */
  analyzeProvenance({
    artifacts = [],
    application = null,
    workspaces = [],
    sessions = [],
    operations = [],
    bulkFolders = []
  }) {
    const provenanceEdges = [];
    const allEvidence = [];
    const unknownOriginNodeId = stableId('unk', application ? application.id : 'global');

    // Index operations by canonical targetPath
    const opsByTargetPath = new Map();
    for (const op of operations) {
      // Only tool calls that write a file link it to a session; reading it does not
      if (!op.targetPath || !WRITE_OPERATION_TYPES.has(op.operationType)) {
        continue;
      }
      const list = opsByTargetPath.get(op.targetPath) || [];
      list.push(op);
      opsByTargetPath.set(op.targetPath, list);
    }

    // Index sessions by sourcePath (so the session .jsonl file itself is VERIFIED for that session)
    const sessionsBySourcePath = new Map();
    const sessionsById = new Map();
    for (const sess of sessions) {
      sessionsById.set(sess.id, sess);
      if (sess.sourcePath) {
        const list = sessionsBySourcePath.get(sess.sourcePath) || [];
        list.push(sess);
        sessionsBySourcePath.set(sess.sourcePath, list);
      }
    }

    // Structural edges: Workspace -> Application, Session -> Workspace/Application, Operation -> Session
    for (const ws of workspaces) {
      if (application) {
        provenanceEdges.push(
          createProvenanceEdgeModel({
            sourceId: ws.id,
            targetId: application.id,
            edgeType: EdgeType.BELONGS_TO,
            confidence: ProvenanceConfidence.VERIFIED,
            explanation: `Workspace ${ws.name} is registered in ${application.name} metadata.`
          })
        );
      }
    }

    for (const sess of sessions) {
      if (sess.workspaceId) {
        provenanceEdges.push(
          createProvenanceEdgeModel({
            sourceId: sess.id,
            targetId: sess.workspaceId,
            edgeType: EdgeType.BELONGS_TO,
            confidence: ProvenanceConfidence.VERIFIED,
            explanation: `Session ${sess.title} executed inside workspace.`
          })
        );
      } else if (application) {
        provenanceEdges.push(
          createProvenanceEdgeModel({
            sourceId: sess.id,
            targetId: application.id,
            edgeType: EdgeType.BELONGS_TO,
            confidence: ProvenanceConfidence.VERIFIED,
            explanation: `Session ${sess.title} belongs to ${application.name}.`
          })
        );
      }
    }

    for (const op of operations) {
      provenanceEdges.push(
        createProvenanceEdgeModel({
          sourceId: op.id,
          targetId: op.sessionId,
          edgeType: EdgeType.GENERATED_DURING,
          confidence: ProvenanceConfidence.VERIFIED,
          explanation: `Tool operation ${op.toolName} (#${op.sequence}) recorded in session ledger.`
        })
      );
    }

    // Sessions whose ID appears in a path, looked up by the ID's first six characters at the
    // places an ID can start (the start of a name, or after / \\ _ . -), so the work per file
    // does not grow with the number of sessions
    const idIndex = new Map();
    sessions.forEach((sess, order) => {
      const id = sess.externalSessionId;
      if (!id || id.length < 6) return;
      const key = id.slice(0, 6);
      if (!idIndex.has(key)) idIndex.set(key, []);
      idIndex.get(key).push({ sess, order });
    });
    const ID_START = new Set(['/', '\\', '_', '.', '-']);
    const sessionsNamedInPath = (p) => {
      if (idIndex.size === 0) return [];
      const found = new Map();
      for (let i = 0; i + 6 <= p.length; i++) {
        if (i > 0 && !ID_START.has(p[i - 1])) continue;
        const list = idIndex.get(p.slice(i, i + 6));
        if (!list) continue;
        for (const { sess, order } of list) {
          if (p.startsWith(sess.externalSessionId, i)) found.set(order, sess);
        }
      }
      return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, sess]) => sess);
    };

    // Files a session wrote, by project and name without its ending, so a build output finds
    // its source in one look-up instead of searching every file (the first two are enough:
    // one of them is not the output itself)
    const verifiedByStem = new Map();
    for (const other of artifacts) {
      if (!other.workspaceId || !opsByTargetPath.has(other.canonicalPath)) continue;
      const key = `${other.workspaceId}\u0000${path.basename(other.name, other.extension)}`;
      const list = verifiedByStem.get(key) || [];
      if (list.length < 2) list.push(other);
      verifiedByStem.set(key, list);
    }

    const appDataRoots = application
      ? application.knownDataDirectories.map((d) => path.resolve(d.path))
      : [];

    // Paths named as output by commands sessions ran (INFERRED only, see buildShellOutputIndex)
    const shellIndex = buildShellOutputIndex(operations, {
      blockedRoots: [...workspaces.map((ws) => ws.canonicalPath), ...appDataRoots]
    });
    attributeBulkFolders(bulkFolders, shellIndex);

    for (const artifact of artifacts) {
      const directOps = opsByTargetPath.get(artifact.canonicalPath) || [];
      const directTranscriptSessions = sessionsBySourcePath.get(artifact.canonicalPath) || [];

      // Case 1: VERIFIED provenance via explicit operation target path in session ledger
      if (directOps.length > 0) {
        const contributingSessionIds = new Set();
        const contributingOpIds = new Set();

        for (const op of directOps) {
          contributingOpIds.add(op.id);
          contributingSessionIds.add(op.sessionId);

          const ev = createEvidenceModel({
            subjectId: artifact.id,
            confidence: ProvenanceConfidence.VERIFIED,
            sourceType: 'SESSION_TOOL_LEDGER',
            sourceRef: op.sourceRecordRef,
            ruleId: 'provenance.verified.tool_operation',
            summary: `Verified ${op.operationType} via tool '${op.toolName}' in session record (${op.sourceRecordRef}).`,
            details: {
              operationId: op.id,
              sessionId: op.sessionId,
              toolName: op.toolName,
              operationType: op.operationType,
              timestamp: op.timestamp
            }
          });
          artifact.evidence.push(ev);
          allEvidence.push(ev);

          const edgeType =
            op.operationType === 'WRITE' ? EdgeType.CREATED_BY : EdgeType.MODIFIED_BY;

          provenanceEdges.push(
            createProvenanceEdgeModel({
              sourceId: artifact.id,
              targetId: op.id,
              edgeType,
              confidence: ProvenanceConfidence.VERIFIED,
              evidenceIds: [ev.id],
              explanation: ev.summary
            })
          );
        }

        artifact.sessionIds = Array.from(contributingSessionIds);
        artifact.operationIds = Array.from(contributingOpIds);
        artifact.provenanceConfidence = ProvenanceConfidence.VERIFIED;

        // Multi-parent / shared session check
        if (artifact.sessionIds.length > 1) {
          const sessionNames = artifact.sessionIds
            .map((sid) => sessionsById.get(sid)?.title || sid)
            .join(', ');
          artifact.sharedDependencyIndicators.push(
            `Shared across ${artifact.sessionIds.length} AI conversations (${sessionNames})`
          );

          for (const sid of artifact.sessionIds) {
            provenanceEdges.push(
              createProvenanceEdgeModel({
                sourceId: artifact.id,
                targetId: sid,
                edgeType: EdgeType.SHARED_WITH,
                confidence: ProvenanceConfidence.VERIFIED,
                explanation: `Artifact co-authored or modified across multiple conversations.`
              })
            );
          }
        }
        continue;
      }

      // Case 2: VERIFIED provenance because the file IS the session history transcript. A
      // session record recognised by its shape or a definition (record-formats.js) is that
      // session's record too, but only INFERRED: nothing in it was verified (AGENTS.md rule 3)
      if (directTranscriptSessions.length > 0) {
        const sessIds = directTranscriptSessions.map((s) => s.id);
        const recognised = directTranscriptSessions.every((s) => s.recordUnverified);
        const confidence = recognised ? ProvenanceConfidence.INFERRED : ProvenanceConfidence.VERIFIED;
        artifact.sessionIds = sessIds;
        artifact.provenanceConfidence = confidence;

        for (const sess of directTranscriptSessions) {
          const ev = createEvidenceModel({
            subjectId: artifact.id,
            confidence,
            sourceType: 'SESSION_TRANSCRIPT_FILE',
            sourceRef: artifact.canonicalPath,
            ruleId: recognised ? RECOGNISED_SESSION_RECORD_RULE_ID : 'provenance.verified.session_transcript',
            summary: recognised
              ? `Likely the session record of '${sess.title}' (${sess.externalSessionId}): its lines have the shape of session records${sess.recordSource && sess.recordSource.kind === 'definition' ? ' named by a definition' : ''}. Recognised, not verified.`
              : `Authoritative local transcript file for session '${sess.title}' (${sess.externalSessionId}).`,
            details: { sessionId: sess.id, externalSessionId: sess.externalSessionId }
          });
          artifact.evidence.push(ev);
          allEvidence.push(ev);

          provenanceEdges.push(
            createProvenanceEdgeModel({
              sourceId: artifact.id,
              targetId: sess.id,
              edgeType: EdgeType.BELONGS_TO,
              confidence,
              evidenceIds: [ev.id],
              explanation: ev.summary
            })
          );
        }
        continue;
      }

      // Case 3: INFERRED provenance when filename explicitly embeds a known externalSessionId
      // (e.g., debug/session-<id>.log or checkpoint-<sessionId>.json)
      const matchedSessionsByIdInName = sessionsNamedInPath(artifact.canonicalPath);

      if (matchedSessionsByIdInName.length > 0) {
        artifact.sessionIds = matchedSessionsByIdInName.map((s) => s.id);
        artifact.provenanceConfidence = ProvenanceConfidence.INFERRED;

        for (const sess of matchedSessionsByIdInName) {
          const ev = createEvidenceModel({
            subjectId: artifact.id,
            confidence: ProvenanceConfidence.INFERRED,
            sourceType: 'PATH_IDENTIFIER_CORRELATION',
            sourceRef: artifact.canonicalPath,
            ruleId: 'provenance.inferred.session_id_in_path',
            summary: `Inferred association with session '${sess.title}' because path contains session identifier '${sess.externalSessionId}', though no direct tool-write record exists.`,
            details: { sessionId: sess.id, externalSessionId: sess.externalSessionId }
          });
          artifact.evidence.push(ev);
          allEvidence.push(ev);

          provenanceEdges.push(
            createProvenanceEdgeModel({
              sourceId: artifact.id,
              targetId: sess.id,
              edgeType: EdgeType.GENERATED_DURING,
              confidence: ProvenanceConfidence.INFERRED,
              evidenceIds: [ev.id],
              explanation: ev.summary
            })
          );
        }
        continue;
      }

      // Case 4: INFERRED provenance when artifact is derived from a verified source file in the same workspace
      // (e.g., dist/bundle.js.map or build output matching a verified source stem)
      const isBuildOrDerivedDir = /\/(dist|build|\.next|out|DerivedData|\.cache|\.parcel-cache|__pycache__)\//.test(
        toPathKey(artifact.canonicalPath)
      );
      if (isBuildOrDerivedDir && artifact.workspaceId) {
        const stem = path.basename(artifact.name, artifact.extension).replace(/\.(bundle|min|chunk|js|css)$/i, '');
        const matchingVerifiedSourceArtifact = (verifiedByStem.get(`${artifact.workspaceId}\u0000${stem}`) || []).find(
          (other) => other.id !== artifact.id
        );

        if (matchingVerifiedSourceArtifact) {
          const upstreamOps = opsByTargetPath.get(matchingVerifiedSourceArtifact.canonicalPath) || [];
          const upstreamSessions = Array.from(new Set(upstreamOps.map((o) => o.sessionId)));
          artifact.sessionIds = upstreamSessions;
          artifact.provenanceConfidence = ProvenanceConfidence.INFERRED;

          const ev = createEvidenceModel({
            subjectId: artifact.id,
            confidence: ProvenanceConfidence.INFERRED,
            sourceType: 'DERIVED_ARTIFACT_CORRELATION',
            sourceRef: matchingVerifiedSourceArtifact.canonicalPath,
            ruleId: 'provenance.inferred.derived_from_verified_source',
            summary: `Inferred build/derived output from verified source '${matchingVerifiedSourceArtifact.name}' within the same workspace.`,
            details: {
              sourceArtifactId: matchingVerifiedSourceArtifact.id,
              sourcePath: matchingVerifiedSourceArtifact.canonicalPath
            }
          });
          artifact.evidence.push(ev);
          allEvidence.push(ev);

          provenanceEdges.push(
            createProvenanceEdgeModel({
              sourceId: artifact.id,
              targetId: matchingVerifiedSourceArtifact.id,
              edgeType: EdgeType.DERIVED_FROM,
              confidence: ProvenanceConfidence.INFERRED,
              evidenceIds: [ev.id],
              explanation: ev.summary
            })
          );
          continue;
        }
      }

      // Case 5: INFERRED application-level container provenance (inside dedicated app cache/support/log dir)
      const matchingAppRoot = appDataRoots.find(
        (root) =>
          artifact.canonicalPath === root ||
          artifact.canonicalPath.startsWith(root + path.sep)
      );

      if (matchingAppRoot && application) {
        // A folder an editor's AI extension keeps outside it is named by that extension
        const owner = application.knownDataDirectories.find((d) => path.resolve(d.path) === matchingAppRoot)?.ownerName || application.name;
        artifact.provenanceConfidence = ProvenanceConfidence.INFERRED;
        const ev = createEvidenceModel({
          subjectId: artifact.id,
          confidence: ProvenanceConfidence.INFERRED,
          sourceType: 'APPLICATION_DATA_CONTAINER',
          sourceRef: matchingAppRoot,
          ruleId: 'provenance.inferred.app_data_directory',
          summary: `Inferred ownership by ${owner} because artifact resides in known application container '${matchingAppRoot}'. Session-level origin is unrecorded.`,
          details: { applicationId: application.id, containerRoot: matchingAppRoot }
        });
        artifact.evidence.push(ev);
        allEvidence.push(ev);

        provenanceEdges.push(
          createProvenanceEdgeModel({
            sourceId: artifact.id,
            targetId: application.id,
            edgeType: EdgeType.BELONGS_TO,
            confidence: ProvenanceConfidence.INFERRED,
            evidenceIds: [ev.id],
            explanation: ev.summary
          })
        );
        continue;
      }

      // Case 6: INFERRED provenance because a command a session ran named the file, or a folder
      // holding it, as its output (`> out.txt`, `mkdir out`, `npm install`). Never VERIFIED: a
      // command's text says what it would make, not that it did. Only narrowed by dates (a
      // file born well before the session started was not made by it), never linked by them.
      const shellOps = shellIndex.size > 0 ? shellIndex.lookup(artifact.canonicalPath) : [];
      if (shellOps.length > 0) {
        const born = Date.parse(artifact.createdAt || '');
        const bySession = new Map();
        for (const op of shellOps) {
          if (bySession.has(op.sessionId)) continue;
          const startedAt = Date.parse(sessionsById.get(op.sessionId)?.startedAt || '');
          if (Number.isFinite(born) && born > 0 && Number.isFinite(startedAt) && born < startedAt - BORN_BEFORE_SESSION_MS) {
            continue;
          }
          bySession.set(op.sessionId, op);
        }
        if (bySession.size > 0) {
          artifact.sessionIds = Array.from(bySession.keys());
          artifact.provenanceConfidence = ProvenanceConfidence.INFERRED;
          artifact.provenanceBasis = 'SHELL_OUTPUT';
          for (const [sessionId, op] of bySession) {
            const sess = sessionsById.get(sessionId);
            const ev = createEvidenceModel({
              subjectId: artifact.id,
              confidence: ProvenanceConfidence.INFERRED,
              sourceType: 'SESSION_SHELL_COMMAND',
              sourceRef: op.sourceRecordRef,
              ruleId: SHELL_OUTPUT_RULE_ID,
              summary: `Likely made by session '${sess?.title || sessionId}': a command it ran (${op.sourceRecordRef}) names ${op.operationType === 'SHELL_OUTPUT_DIR' ? 'a folder holding this file' : 'this file'} as its output. Inferred only; the command itself is not kept.`,
              details: {
                sessionId,
                operationId: op.id,
                operationType: op.operationType,
                outputPath: op.targetPath
              }
            });
            artifact.evidence.push(ev);
            allEvidence.push(ev);
            provenanceEdges.push(
              createProvenanceEdgeModel({
                sourceId: artifact.id,
                targetId: sessionId,
                edgeType: EdgeType.GENERATED_DURING,
                confidence: ProvenanceConfidence.INFERRED,
                evidenceIds: [ev.id],
                explanation: ev.summary
              })
            );
          }
          continue;
        }
      }

      // Case 7: UNKNOWN provenance — do NOT fabricate session link from timestamp proximity!
      artifact.provenanceConfidence = ProvenanceConfidence.UNKNOWN;
      const unknownEv = createEvidenceModel({
        subjectId: artifact.id,
        confidence: ProvenanceConfidence.UNKNOWN,
        sourceType: 'UNATTRIBUTED_FILESYSTEM_ENTRY',
        sourceRef: artifact.canonicalPath,
        ruleId: UNKNOWN_ORIGIN_RULE_ID,
        summary:
          'No direct tool operation record or dedicated application container links this file to an AI session. Timestamp correlation alone is not treated as provenance.',
        details: { workspaceId: artifact.workspaceId }
      });
      artifact.evidence.push(unknownEv);
      allEvidence.push(unknownEv);

      provenanceEdges.push(
        createProvenanceEdgeModel({
          sourceId: artifact.id,
          targetId: unknownOriginNodeId,
          edgeType: EdgeType.POSSIBLY_RELATED_TO,
          confidence: ProvenanceConfidence.UNKNOWN,
          evidenceIds: [unknownEv.id],
          explanation: unknownEv.summary
        })
      );

      if (artifact.workspaceId) {
        provenanceEdges.push(
          createProvenanceEdgeModel({
            sourceId: artifact.id,
            targetId: artifact.workspaceId,
            edgeType: EdgeType.CONTAINS,
            confidence: ProvenanceConfidence.VERIFIED,
            explanation: 'File is physically located inside the workspace directory.'
          })
        );
      }
    }

    return {
      artifacts,
      provenanceEdges,
      evidence: allEvidence,
      unknownOriginNodeId
    };
  }
}
