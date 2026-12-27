import path from 'node:path';
import { toPathKey } from '../platform/path-keys.js';
import { EdgeType, ProvenanceConfidence } from '../models/entities.js';
import { BORN_BEFORE_SESSION_MS } from './shell-output-index.js';

// Where a file came from, one rule after another: the first that finds something gives the file
// its origin (AGENTS.md rule 3). A rule gets the file and what the analysis knows (`Origins` in
// provenance-engine.js) and returns true when it applied. None goes by dates alone.

const { VERIFIED, INFERRED } = ProvenanceConfidence;

export const SHELL_OUTPUT_RULE_ID = 'provenance.inferred.shell_output';
/** The file is, most likely, the record of a session of an application without an adapter. */
export const RECOGNISED_SESSION_RECORD_RULE_ID = 'provenance.inferred.session_record';

const uniqueSessions = (operations) => [...new Set(operations.map((op) => op.sessionId))];

/** VERIFIED: a tool call in a session's record wrote exactly this file. */
function writtenByToolCall(artifact, origins) {
  const operations = origins.writesOf(artifact);
  if (operations.length === 0) return false;
  for (const op of operations) {
    origins.link(artifact, {
      to: op.id,
      edgeType: op.operationType === 'WRITE' ? EdgeType.CREATED_BY : EdgeType.MODIFIED_BY,
      confidence: VERIFIED,
      sourceType: 'SESSION_TOOL_LEDGER',
      sourceRef: op.sourceRecordRef,
      ruleId: 'provenance.verified.tool_operation',
      summary: `Verified ${op.operationType} via tool '${op.toolName}' in session record (${op.sourceRecordRef}).`,
      details: { operationId: op.id, sessionId: op.sessionId, toolName: op.toolName, operationType: op.operationType, timestamp: op.timestamp }
    });
  }
  artifact.sessionIds = uniqueSessions(operations);
  artifact.operationIds = [...new Set(operations.map((op) => op.id))];
  if (artifact.sessionIds.length > 1) shareBetweenSessions(artifact, origins);
  return true;
}

function shareBetweenSessions(artifact, origins) {
  const titles = artifact.sessionIds.map((id) => origins.titleOf(id)).join(', ');
  artifact.sharedDependencyIndicators.push(`Shared across ${artifact.sessionIds.length} AI conversations (${titles})`);
  for (const id of artifact.sessionIds) {
    origins.edge(artifact.id, id, EdgeType.SHARED_WITH, 'Artifact co-authored or modified across multiple conversations.');
  }
}

/**
 * VERIFIED: the file is a session's own record. A record recognised by its shape or a definition
 * (record-formats.js) is that session's too, but only INFERRED: nothing in it was verified.
 */
function isSessionRecord(artifact, origins) {
  const sessions = origins.sessionsBySourcePath.get(artifact.canonicalPath) || [];
  if (sessions.length === 0) return false;
  const recognised = sessions.every((s) => s.recordUnverified);
  for (const session of sessions) {
    origins.link(artifact, {
      to: session.id,
      edgeType: EdgeType.BELONGS_TO,
      confidence: recognised ? INFERRED : VERIFIED,
      sourceType: 'SESSION_TRANSCRIPT_FILE',
      sourceRef: artifact.canonicalPath,
      ruleId: recognised ? RECOGNISED_SESSION_RECORD_RULE_ID : 'provenance.verified.session_transcript',
      summary: recognised
        ? `Likely the session record of '${session.title}' (${session.externalSessionId}): its lines have the shape of session records${session.recordSource?.kind === 'definition' ? ' named by a definition' : ''}. Recognised, not verified.`
        : `Authoritative local transcript file for session '${session.title}' (${session.externalSessionId}).`,
      details: { sessionId: session.id, externalSessionId: session.externalSessionId }
    });
  }
  artifact.sessionIds = sessions.map((s) => s.id);
  return true;
}

/** INFERRED: the path holds a session's ID (`debug/session-<id>.log`, `checkpoint-<id>.json`). */
function namedAfterSession(artifact, origins) {
  const sessions = origins.sessionsNamedIn(artifact.canonicalPath);
  if (sessions.length === 0) return false;
  for (const session of sessions) {
    origins.link(artifact, {
      to: session.id,
      edgeType: EdgeType.GENERATED_DURING,
      confidence: INFERRED,
      sourceType: 'PATH_IDENTIFIER_CORRELATION',
      sourceRef: artifact.canonicalPath,
      ruleId: 'provenance.inferred.session_id_in_path',
      summary: `Inferred association with session '${session.title}' because path contains session identifier '${session.externalSessionId}', though no direct tool-write record exists.`,
      details: { sessionId: session.id, externalSessionId: session.externalSessionId }
    });
  }
  artifact.sessionIds = sessions.map((s) => s.id);
  return true;
}

const BUILD_FOLDER = /\/(dist|build|\.next|out|DerivedData|\.cache|\.parcel-cache|__pycache__)\//;

/** INFERRED: a build output named like a file a session wrote in the same project (`dist/bundle.js.map`). */
function builtFromWritten(artifact, origins) {
  if (!artifact.workspaceId || !BUILD_FOLDER.test(toPathKey(artifact.canonicalPath))) return false;
  const stem = path.basename(artifact.name, artifact.extension).replace(/\.(bundle|min|chunk|js|css)$/i, '');
  const source = origins.writtenNamed(artifact.workspaceId, stem).find((other) => other.id !== artifact.id);
  if (!source) return false;
  origins.link(artifact, {
    to: source.id,
    edgeType: EdgeType.DERIVED_FROM,
    confidence: INFERRED,
    sourceType: 'DERIVED_ARTIFACT_CORRELATION',
    sourceRef: source.canonicalPath,
    ruleId: 'provenance.inferred.derived_from_verified_source',
    summary: `Inferred build/derived output from verified source '${source.name}' within the same workspace.`,
    details: { sourceArtifactId: source.id, sourcePath: source.canonicalPath }
  });
  artifact.sessionIds = uniqueSessions(origins.writesOf(source));
  return true;
}

/** INFERRED: the file lies in a folder the app keeps for itself. No session is named. */
function inAppData(artifact, origins) {
  const { application, appDataFolders } = origins;
  const folder = appDataFolders.find(({ root }) => artifact.canonicalPath === root || artifact.canonicalPath.startsWith(root + path.sep));
  if (!folder) return false;
  origins.link(artifact, {
    to: application.id,
    edgeType: EdgeType.BELONGS_TO,
    confidence: INFERRED,
    sourceType: 'APPLICATION_DATA_CONTAINER',
    sourceRef: folder.root,
    ruleId: 'provenance.inferred.app_data_directory',
    summary: `Inferred ownership by ${folder.owner} because artifact resides in known application container '${folder.root}'. Session-level origin is unrecorded.`,
    details: { applicationId: application.id, containerRoot: folder.root }
  });
  return true;
}

/** Whether a file was there well before a session began: it was not made by it. */
function bornBefore(artifact, session) {
  const born = Date.parse(artifact.createdAt || '');
  return born > 0 && born < Date.parse(session?.startedAt || '') - BORN_BEFORE_SESSION_MS;
}

/**
 * INFERRED: a command a session ran named the file, or a folder holding it, as its output
 * (`> out.txt`, `mkdir out`, `npm install`). Never VERIFIED: a command's text says what it would
 * make, not that it did. Dates only narrow this, they never link.
 */
function namedByCommand(artifact, origins) {
  const bySession = new Map();
  for (const op of origins.shellIndex.lookup(artifact.canonicalPath)) {
    if (!bySession.has(op.sessionId) && !bornBefore(artifact, origins.sessionsById.get(op.sessionId))) bySession.set(op.sessionId, op);
  }
  if (bySession.size === 0) return false;
  for (const [sessionId, op] of bySession) {
    origins.link(artifact, {
      to: sessionId,
      edgeType: EdgeType.GENERATED_DURING,
      confidence: INFERRED,
      sourceType: 'SESSION_SHELL_COMMAND',
      sourceRef: op.sourceRecordRef,
      ruleId: SHELL_OUTPUT_RULE_ID,
      summary: `Likely made by session '${origins.titleOf(sessionId)}': a command it ran (${op.sourceRecordRef}) names ${op.operationType === 'SHELL_OUTPUT_DIR' ? 'a folder holding this file' : 'this file'} as its output. Inferred only; the command itself is not kept.`,
      details: { sessionId, operationId: op.id, operationType: op.operationType, outputPath: op.targetPath }
    });
  }
  artifact.sessionIds = [...bySession.keys()];
  artifact.provenanceBasis = 'SHELL_OUTPUT';
  return true;
}

export const ORIGIN_RULES = [writtenByToolCall, isSessionRecord, namedAfterSession, builtFromWritten, inAppData, namedByCommand];
