import fs from 'node:fs';
import path from 'node:path';
import { claudeTempLocations } from '../discovery/claude-temp.js';
import { claudeConfigLocations } from '../discovery/claude-config.js';
import { shellOutputs, codexShellCommand, codexShellPatch, isPowerShellTool, CODEX_SHELL_TOOLS } from '../provenance/shell-outputs.js';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { sniffRecordShape, readRecordFile } from './record-formats.js';
import { RECORD_READERS } from './record-readers.js';
import { loadAppDefinitions, definitionsForApplication } from './app-definitions.js';
import { linuxPathMapper } from '../platform/wsl.js';
import { codexCallEnd, codexCompletedItem, isCodexSubagentMeta, isCompressedRollout, readRolloutBytes, ROLLOUT_FILE, rolloutStem } from '../provenance/codex-rollout.js';
import { recordLines } from '../provenance/record-lines.js';
import {
  ProvenanceConfidence,
  createWorkspaceModel,
  createSessionModel,
  createOperationModel,
  WRITE_OPERATION_TYPES
} from '../models/entities.js';

function normalizeFileUriOrPath(rawPath, baseCwd = null) {
  if (!rawPath || typeof rawPath !== 'string') {
    return null;
  }
  let cleaned = rawPath.trim();
  if (cleaned.startsWith('file://')) {
    try {
      // Handles drive letters and encoded characters ("file:///c%3A/Users/me")
      cleaned = fileURLToPath(cleaned);
    } catch {
      cleaned = decodeURIComponent(cleaned.replace(/^file:\/\//, ''));
    }
  }
  if (!path.isAbsolute(cleaned) && baseCwd) {
    return path.resolve(baseCwd, cleaned);
  }
  // Without a folder it is not known which file is meant; never one of the folder Atlas runs in
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : null;
}

function safeWalkJsonlFiles(rootDir, maxDepth = 5, currentDepth = 0, wanted = (name) => name.endsWith('.jsonl')) {
  const results = [];
  if (currentDepth > maxDepth || !fs.existsSync(rootDir)) {
    return results;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...safeWalkJsonlFiles(fullPath, maxDepth, currentDepth + 1, wanted));
    } else if (entry.isFile() && wanted(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

/** Codex's session files, plain or compressed where they are; of a session in both, the plain one. */
function rolloutFiles(root) {
  const files = safeWalkJsonlFiles(root, 5, 0, (name) => ROLLOUT_FILE.test(name));
  const plain = new Set(files.filter((f) => !isCompressedRollout(f)));
  return files.filter((f) => !isCompressedRollout(f) || !plain.has(f.replace(/\.zst$/i, '')));
}

/**
 * 1. Claude Code adapter: the Claude Code CLI and the Code view of the Claude desktop app
 */
export class ClaudeCodeAdapter {
  constructor() {
    this.id = 'claude-code';
    this.displayName = 'Claude Code (CLI and the Claude app)';
    this.isSpecializedAIAdapter = true;
  }

  matches({ name = '', bundleId = '' }) {
    const lowerName = String(name).toLowerCase();
    const lowerBundle = String(bundleId).toLowerCase();
    return (
      lowerBundle.includes('anthropic.claude') ||
      lowerName.includes('claude')
    );
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const home = platformServices.homeDir;
    if (platformServices.isWindowsLayout) {
      const appData = platformServices.getWindowsAppDataDirs();
      return [
        { role: 'CLAUDE_CLI_HOME', path: platformServices.appHome('claude') },
        { role: 'APP_SUPPORT', path: path.join(appData.roaming, 'Claude') },
        { role: 'CLI_CACHE', path: path.join(appData.local, 'claude-cli-nodejs') },
        ...claudeConfigLocations(platformServices),
        ...claudeTempLocations(platformServices)
      ];
    }
    const dirs = [
      { role: 'CLAUDE_CLI_HOME', path: platformServices.appHome('claude') },
      { role: 'APP_SUPPORT', path: path.join(home, 'Library', 'Application Support', 'Claude') },
      { role: 'LOGS', path: path.join(home, 'Library', 'Logs', 'Claude') },
      {
        role: 'CACHES',
        path: path.join(home, 'Library', 'Caches', bundleId || 'com.anthropic.claudefordesktop')
      },
      // The command-line tool's own cache (MCP server logs), on macOS and on Linux
      { role: 'CLI_CACHE', path: path.join(home, 'Library', 'Caches', 'claude-cli-nodejs') },
      { role: 'CLI_CACHE', path: path.join(home, '.cache', 'claude-cli-nodejs') },
      // Other accounts' config folders (~/.claude-<name>) and copies of ~/.claude.json
      ...claudeConfigLocations(platformServices),
      ...claudeTempLocations(platformServices)
    ];
    return dirs;
  }

  parseProvenanceRecords(args) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /**
   * The same, a transcript at a time with a pause between them, so a scan of gigabytes of
   * session records shows its progress and can be cancelled. onProgress gets
   * { recordsDone, recordBytes }.
   */
  async parseProvenanceRecordsAsync(args, { signal = null, onProgress = () => {} } = {}) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) {
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) {
        steps.return();
        throw new Error('SCAN_CANCELLED');
      }
      step = steps.next();
    }
    return step.value;
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    // realpath once per path, not once per line
    const realMemo = new Map();
    const real = (p) => {
      let r = realMemo.get(p);
      if (r === undefined) {
        r = platformServices.resolveRealPathSafe(p);
        realMemo.set(p, r);
      }
      return r;
    };
    let recordsDone = 0;
    let recordBytes = 0;
    const workspacesByPath = new Map();
    const sessionsById = new Map();
    const operations = [];
    const malformedRecords = [];
    const unreadableRecords = [];

    // Every Claude Code config folder's records: its own first, then other accounts' folders
    const candidateDirs = platformServices.claudeConfigHomes().map((dir) => path.join(dir, 'projects'));
    for (const root of authorizedRoots) {
      const nestedProjects = path.join(root, '.claude', 'projects');
      if (fs.existsSync(nestedProjects) && !candidateDirs.includes(nestedProjects)) {
        candidateDirs.push(nestedProjects);
      }
    }

    for (const projectsRoot of candidateDirs) {
      if (!fs.existsSync(projectsRoot)) {
        continue;
      }
      // A session's subagents write their own transcripts under <session>/subagents/, and
      // their records carry the parent's session ID. Main transcripts are read first so a
      // session's record is its own file, whatever order the folder lists them in.
      const isSubagentTranscript = (p) => path.basename(path.dirname(p)) === 'subagents';
      const jsonlFiles = safeWalkJsonlFiles(projectsRoot, 4).sort(
        (a, b) => Number(isSubagentTranscript(a)) - Number(isSubagentTranscript(b)) || a.localeCompare(b)
      );
      for (const jsonlPath of jsonlFiles) {
        const read = readTranscriptStructure(jsonlPath, { homeDir: platformServices.homeDir });
        if (!read) {
          unreadableRecords.push(jsonlPath);
          continue;
        }
        recordsDone += 1;
        recordBytes += read.bytes;
        malformedRecords.push(...read.malformed);
        const defaultSessionId = path.basename(jsonlPath, '.jsonl');
        let opSeq = 0;
        // A transcript written inside WSL names Linux paths: read as the Windows paths that reach
        // the same files. Its commands' outputs are not derived (the parser reads Windows paths).
        const fromLinux = linuxPathMapper(jsonlPath);
        const local = fromLinux || ((p) => p);

        for (const { lineIdx, record } of read.records) {

          const externalSessionId = String(record.sessionId || record.session_id || defaultSessionId);
          const cwd = record.cwd ? real(local(record.cwd)) : null;
          const timestamp = record.timestamp || record.createdAt || null;

          let workspace = null;
          if (cwd) {
            if (!workspacesByPath.has(cwd)) {
              workspacesByPath.set(
                cwd,
                createWorkspaceModel({
                  name: path.basename(cwd),
                  canonicalPath: cwd,
                  applicationIds: [application.id],
                  hasGitRepository: fs.existsSync(path.join(cwd, '.git'))
                })
              );
            }
            workspace = workspacesByPath.get(cwd);
          }

          if (!sessionsById.has(externalSessionId)) {
            sessionsById.set(
              externalSessionId,
              createSessionModel({
                externalSessionId,
                applicationId: application.id,
                workspaceId: workspace ? workspace.id : null,
                title: record.summary || record.sessionTitle || `Claude Session ${externalSessionId.slice(0, 8)}`,
                startedAt: timestamp,
                endedAt: timestamp,
                sourcePath: real(jsonlPath),
                adapterId: this.id,
                operationCount: 0
              })
            );
          }

          const session = sessionsById.get(externalSessionId);
          // The file named after the session is its main transcript
          if (path.basename(jsonlPath, '.jsonl') === externalSessionId && !isSubagentTranscript(jsonlPath)) {
            session.sourcePath = real(jsonlPath);
          }
          if (workspace && !session.workspaceId) {
            session.workspaceId = workspace.id;
          }
          if (timestamp) {
            if (!session.startedAt || timestamp < session.startedAt) {
              session.startedAt = timestamp;
            }
            if (!session.endedAt || timestamp > session.endedAt) {
              session.endedAt = timestamp;
            }
          }

          // Extract tool_use blocks without storing any conversation text
          const contentBlocks = Array.isArray(record?.message?.content)
            ? record.message.content
            : record.type === 'tool_use'
              ? [record]
              : [];

          for (const block of contentBlocks) {
            if (!block || block.type !== 'tool_use') {
              continue;
            }

            const toolName = String(block.name || 'unknown_tool');
            const input = block.input || {};
            const rawTarget =
              input.file_path ||
              input.path ||
              input.target_file ||
              input.notebook_path ||
              input.output_file ||
              null;

            const normalizedTarget = rawTarget
              ? normalizeFileUriOrPath(local(rawTarget), cwd)
              : null;

            let operationType = 'TOOL_CALL';
            const lowerTool = toolName.toLowerCase();
            if (lowerTool === 'write' || lowerTool === 'create_file' || lowerTool === 'write_to_file') {
              operationType = 'WRITE';
            } else if (
              lowerTool === 'edit' ||
              lowerTool === 'multiedit' ||
              lowerTool === 'str_replace_editor' ||
              lowerTool === 'notebookedit'
            ) {
              operationType = 'EDIT';
            } else if (lowerTool === 'bash' || lowerTool === 'powershell' || lowerTool === 'run_command') {
              operationType = 'SHELL';
            }
            if (block.failed && WRITE_OPERATION_TYPES.has(operationType)) operationType = 'TOOL_CALL';

            if (normalizedTarget || operationType === 'SHELL') {
              opSeq += 1;
              session.operationCount += 1;
              operations.push(
                createOperationModel({
                  sessionId: session.id,
                  applicationId: application.id,
                  workspaceId: session.workspaceId,
                  sequence: opSeq,
                  toolName,
                  operationType,
                  targetPath: normalizedTarget
                    ? real(normalizedTarget)
                    : null,
                  timestamp,
                  sourceRecordRef: `${real(jsonlPath)}#L${lineIdx + 1}`,
                  confidence: normalizedTarget
                    ? ProvenanceConfidence.VERIFIED
                    : ProvenanceConfidence.INFERRED
                })
              );
            }

            // Paths the command names as its output (derived when the transcript was read;
            // the command itself is not kept). INFERRED only, and not a write tool call.
            if (operationType === 'SHELL' && !fromLinux && Array.isArray(input.shellOutputs)) {
              for (const out of input.shellOutputs) {
                if (!isUsableShellOutput(out, platformServices)) continue;
                operations.push(
                  createOperationModel({
                    sessionId: session.id,
                    applicationId: application.id,
                    workspaceId: session.workspaceId,
                    sequence: opSeq,
                    toolName,
                    operationType: out.tree ? 'SHELL_OUTPUT_DIR' : 'SHELL_OUTPUT',
                    targetPath: real(out.path),
                    timestamp,
                    sourceRecordRef: `${real(jsonlPath)}#L${lineIdx + 1}`,
                    confidence: ProvenanceConfidence.INFERRED
                  })
                );
              }
            }

            // Support multi-file edit arrays if present
            if (Array.isArray(input.edits)) {
              for (const subEdit of input.edits) {
                const subPath = subEdit?.file_path || subEdit?.path;
                const namedSub = subPath ? normalizeFileUriOrPath(local(subPath), cwd) : null;
                if (namedSub) {
                  opSeq += 1;
                  session.operationCount += 1;
                  const resolvedSub = real(namedSub);
                  operations.push(
                    createOperationModel({
                      sessionId: session.id,
                      applicationId: application.id,
                      workspaceId: session.workspaceId,
                      sequence: opSeq,
                      toolName,
                      operationType: block.failed ? 'TOOL_CALL' : 'EDIT',
                      targetPath: resolvedSub,
                      timestamp,
                      sourceRecordRef: `${real(jsonlPath)}#L${lineIdx + 1}`,
                      confidence: ProvenanceConfidence.VERIFIED
                    })
                  );
                }
              }
            }
          }
        }
        yield { recordsDone, recordBytes };
      }
    }

    return {
      workspaces: Array.from(workspacesByPath.values()),
      sessions: Array.from(sessionsById.values()),
      operations,
      malformedRecords,
      unreadableRecords
    };
  }
}

/**
 * The structure of one Claude Code transcript: per line only the session ID, time, folder,
 * stored title and the tool calls with the paths they name. Never message text. Kept in memory
 * while the file's size and change time stay the same, so a scan after a cancelled one, or the
 * next scan, reads only the transcripts that changed.
 */
const transcriptCache = new Map();
const PATH_KEYS = ['file_path', 'path', 'target_file', 'notebook_path', 'output_file', 'working_directory'];
// Claude Code's Bash and PowerShell, and the Shell of Cursor's agent transcripts
const SHELL_TOOLS = new Set(['bash', 'powershell', 'run_command', 'shell']);

/**
 * A shell output is used only when it is an absolute path that is not the home folder, a
 * folder above it, a root or a protected location (the parser checks the same; this guards
 * the scan's own home folder and protected paths).
 */
function isUsableShellOutput(out, platformServices) {
  if (!out || typeof out.path !== 'string') return false;
  // Commands name the same few paths again and again
  let known = usableOutputs.get(platformServices);
  if (!known || known.size > 200000) usableOutputs.set(platformServices, (known = new Map()));
  let usable = known.get(out.path);
  if (usable === undefined) known.set(out.path, (usable = isUsableOutputPath(out, platformServices)));
  return usable;
}
const usableOutputs = new WeakMap();

function isUsableOutputPath(out, platformServices) {
  if (!path.isAbsolute(out.path)) return false;
  const resolved = path.resolve(out.path);
  const home = platformServices.homeDir;
  if (home && (home === resolved || home.startsWith(resolved.endsWith(path.sep) ? resolved : resolved + path.sep))) return false;
  return !platformServices.isProtectedSystemPath(resolved);
}

function toolUseStructure(block, cwd = null, homeDir = null) {
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  const kept = {};
  for (const k of PATH_KEYS) if (typeof input[k] === 'string') kept[k] = input[k];
  if (Array.isArray(input.edits)) {
    kept.edits = input.edits.map((e) => ({ file_path: e?.file_path, path: e?.path }));
  }
  // A shell command: only the paths it names as output are kept, never the command
  if (SHELL_TOOLS.has(String(block.name || '').toLowerCase()) && typeof input.command === 'string') {
    const workdir = typeof input.working_directory === 'string' && path.isAbsolute(input.working_directory) ? input.working_directory : cwd;
    kept.shellOutputs = shellOutputs(input.command, workdir, { homeDir, powershell: isPowerShellTool(block.name) });
  }
  return { type: 'tool_use', name: block.name, input: kept, ...(typeof block.id === 'string' ? { id: block.id } : {}) };
}

/** The calls a record says ended with an error: their IDs only, never what the error says. */
function failedCallIds(record) {
  const content = record?.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b && b.type === 'tool_result' && b.is_error === true && typeof b.tool_use_id === 'string').map((b) => b.tool_use_id);
}

function recordStructure(record, homeDir = null) {
  const cwd = typeof record?.cwd === 'string' ? record.cwd : null;
  const blocks = Array.isArray(record?.message?.content)
    ? record.message.content.filter((b) => b && b.type === 'tool_use').map((b) => toolUseStructure(b, cwd, homeDir))
    : record?.type === 'tool_use'
      ? [toolUseStructure(record, cwd, homeDir)]
      : [];
  return {
    sessionId: record.sessionId || record.session_id || null,
    cwd: typeof record.cwd === 'string' ? record.cwd : null,
    timestamp: record.timestamp || record.createdAt || null,
    summary: typeof record.summary === 'string' ? record.summary : null,
    sessionTitle: typeof record.sessionTitle === 'string' ? record.sessionTitle : null,
    message: { content: blocks }
  };
}

export function readTranscriptStructure(jsonlPath, { homeDir = null } = {}) {
  const st = fs.lstatSync(jsonlPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  const cached = transcriptCache.get(jsonlPath);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.homeDir === homeDir) return cached;
  const records = [];
  const malformed = [];
  const failed = new Set();
  let lineIdx = -1;
  try {
    for (const bytes of recordLines(jsonlPath, { strict: true })) {
      lineIdx += 1;
      // A large line without a tool call is a tool's output or pasted text: it holds nothing read
      // here (the session's ID, time and folder are on the other lines), so it is not parsed
      if (bytes.length > 65536 && !bytes.includes('"tool_use"') && !bytes.includes('"is_error":true')) continue;
      const line = bytes.toString('utf8').trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        for (const id of failedCallIds(parsed)) failed.add(id);
        records.push({ lineIdx, record: recordStructure(parsed, homeDir) });
      } catch (err) {
        malformed.push({ sourcePath: jsonlPath, lineNumber: lineIdx + 1, error: err.message });
      }
    }
  } catch {
    // Not allowed, or the disk stopped answering part of the way
    return null;
  }
  // A call that ended with an error or was refused changed nothing: it is no write
  if (failed.size) for (const { record } of records) for (const block of record.message.content) if (failed.has(block.id)) block.failed = true;
  const result = { size: st.size, mtimeMs: st.mtimeMs, homeDir, bytes: st.size, records, malformed };
  transcriptCache.set(jsonlPath, result);
  if (transcriptCache.size > 20000) transcriptCache.delete(transcriptCache.keys().next().value);
  return result;
}

/**
 * 2. Cursor AI IDE Adapter
 */
export class CursorAdapter {
  constructor() {
    this.id = 'cursor-ide';
    this.displayName = 'Cursor';
    this.isSpecializedAIAdapter = true;
  }

  matches({ name = '', bundleId = '' }) {
    const lowerName = String(name).toLowerCase();
    const lowerBundle = String(bundleId).toLowerCase();
    return (
      lowerBundle.includes('230313mzl4w4u92') ||
      lowerBundle.includes('cursor') ||
      lowerName === 'cursor' ||
      lowerName.includes('cursor')
    );
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const home = platformServices.homeDir;
    if (platformServices.isWindowsLayout) {
      const appData = platformServices.getWindowsAppDataDirs();
      return [
        { role: 'CURSOR_DOTDIR', path: path.join(home, '.cursor') },
        { role: 'APP_SUPPORT', path: path.join(appData.roaming, 'Cursor') }
      ];
    }
    return [
      { role: 'CURSOR_DOTDIR', path: path.join(home, '.cursor') },
      { role: 'APP_SUPPORT', path: path.join(home, 'Library', 'Application Support', 'Cursor') },
      { role: 'LOGS', path: path.join(home, 'Library', 'Logs', 'Cursor') },
      {
        role: 'CACHES',
        path: path.join(home, 'Library', 'Caches', bundleId || 'com.todesktop.230313mzl4w4u92')
      }
    ];
  }

  parseProvenanceRecords(args) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /** A workspace's records at a time, with progress and Cancel, like the Claude Code reader. */
  async parseProvenanceRecordsAsync(args, { signal = null, onProgress = () => {} } = {}) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) {
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) {
        steps.return();
        throw new Error('SCAN_CANCELLED');
      }
      step = steps.next();
    }
    return step.value;
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    let recordsDone = 0;
    const workspacesByPath = new Map();
    const sessionsById = new Map();
    const operations = [];
    const malformedRecords = [];
    const unreadableRecords = [];

    const storageRoots = [
      platformServices.isWindowsLayout
        ? path.join(platformServices.getWindowsAppDataDirs().roaming, 'Cursor', 'User', 'workspaceStorage')
        : path.join(platformServices.homeDir, 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage')
    ];

    for (const root of authorizedRoots) {
      const candidate = path.join(root, 'User', 'workspaceStorage');
      if (fs.existsSync(candidate) && !storageRoots.includes(candidate)) {
        storageRoots.push(candidate);
      }
    }

    for (const storageRoot of storageRoots) {
      if (!fs.existsSync(storageRoot)) {
        continue;
      }

      let bucketEntries = [];
      try {
        bucketEntries = fs.readdirSync(storageRoot, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const bucket of bucketEntries) {
        if (!bucket.isDirectory() || bucket.isSymbolicLink()) {
          continue;
        }
        const bucketDir = path.join(storageRoot, bucket.name);
        const workspaceJsonPath = path.join(bucketDir, 'workspace.json');
        let workspaceFolder = null;
        let workspaceModel = null;

        if (fs.existsSync(workspaceJsonPath)) {
          try {
            const wsRaw = JSON.parse(fs.readFileSync(workspaceJsonPath, 'utf8'));
            // A folder on another computer (`vscode-remote://…`) is none on this disk
            const wsFolder = normalizeFileUriOrPath(wsRaw.folder);
            if (wsFolder) {
              workspaceFolder = platformServices.resolveRealPathSafe(wsFolder);
              if (!workspacesByPath.has(workspaceFolder)) {
                workspacesByPath.set(
                  workspaceFolder,
                  createWorkspaceModel({
                    name: path.basename(workspaceFolder),
                    canonicalPath: workspaceFolder,
                    applicationIds: [application.id],
                    hasGitRepository: fs.existsSync(path.join(workspaceFolder, '.git'))
                  })
                );
              }
              workspaceModel = workspacesByPath.get(workspaceFolder);
            }
          } catch (err) {
            malformedRecords.push({
              sourcePath: workspaceJsonPath,
              lineNumber: 1,
              error: err.message
            });
          }
        }

        // Real Cursor installs keep the composer index inside the workspace's VS Code state
        // database. Only structural metadata is read (composer id and timestamps); conversation
        // titles and message bodies are never copied.
        const stateDbPath = path.join(bucketDir, 'state.vscdb');
        if (fs.existsSync(stateDbPath)) {
          const composers = readCursorComposerIndex(stateDbPath, malformedRecords);
          for (const comp of composers) {
            if (sessionsById.has(comp.composerId)) {
              continue;
            }
            sessionsById.set(
              comp.composerId,
              createSessionModel({
                externalSessionId: comp.composerId,
                applicationId: application.id,
                workspaceId: workspaceModel ? workspaceModel.id : null,
                title: `Cursor Composer ${comp.composerId.slice(0, 8)}`,
                startedAt: comp.createdAt,
                endedAt: comp.updatedAt || comp.createdAt,
                sourcePath: platformServices.resolveRealPathSafe(stateDbPath),
                adapterId: this.id,
                operationCount: 0
              })
            );
          }
        }

        const composerPath = path.join(bucketDir, 'composerData.json');
        if (fs.existsSync(composerPath)) {
          try {
            const composerRaw = JSON.parse(fs.readFileSync(composerPath, 'utf8'));
            const composers = Array.isArray(composerRaw.allComposers)
              ? composerRaw.allComposers
              : [];

            for (const comp of composers) {
              const composerId = String(comp.composerId || comp.id || `cursor_${bucket.name}`);
              const session = createSessionModel({
                externalSessionId: composerId,
                applicationId: application.id,
                workspaceId: workspaceModel ? workspaceModel.id : null,
                title: comp.name || `Cursor Composer ${composerId.slice(0, 8)}`,
                startedAt: comp.createdAt || null,
                endedAt: comp.updatedAt || comp.createdAt || null,
                sourcePath: platformServices.resolveRealPathSafe(composerPath),
                adapterId: this.id,
                operationCount: 0
              });
              sessionsById.set(composerId, session);

              const fileOps = Array.isArray(comp.operations) ? comp.operations : [];
              let seq = 0;
              for (const fop of fileOps) {
                const rawTarget = fop.filePath || fop.uri || fop.targetPath;
                const namedTarget = normalizeFileUriOrPath(rawTarget, workspaceFolder);
                if (!namedTarget) {
                  continue;
                }
                seq += 1;
                session.operationCount += 1;
                const resolvedTarget = platformServices.resolveRealPathSafe(namedTarget);
                operations.push(
                  createOperationModel({
                    sessionId: session.id,
                    applicationId: application.id,
                    workspaceId: session.workspaceId,
                    sequence: seq,
                    toolName: fop.tool || 'CursorComposerApply',
                    operationType: fop.action === 'create' ? 'WRITE' : 'EDIT',
                    targetPath: resolvedTarget,
                    timestamp: fop.timestamp || comp.updatedAt || null,
                    sourceRecordRef: `${platformServices.resolveRealPathSafe(composerPath)}#${composerId}:${seq}`,
                    confidence: ProvenanceConfidence.VERIFIED
                  })
                );
              }
            }
          } catch (err) {
            malformedRecords.push({
              sourcePath: composerPath,
              lineNumber: 1,
              error: err.message
            });
          }
        }
        recordsDone += 1;
        yield { recordsDone, recordBytes: 0 };
      }
    }

    // Cursor's agent transcripts (~/.cursor/projects/<project>/agent-transcripts): a chat's
    // tool calls, without times. Structure only, like Claude Code's transcripts.
    let recordBytes = 0;
    for (const file of cursorAgentTranscripts(platformServices, authorizedRoots)) {
      const read = readTranscriptStructure(file.path, { homeDir: platformServices.homeDir });
      if (!read) {
        unreadableRecords.push(file.path);
        continue;
      }
      recordBytes += read.bytes;
      malformedRecords.push(...read.malformed);
      const real = platformServices.resolveRealPathSafe(file.path);
      let cwd = null;
      for (const { record } of read.records) {
        const shell = record.message.content.find((b) => String(b.name || '').toLowerCase() === 'shell' && typeof b.input.working_directory === 'string' && path.isAbsolute(b.input.working_directory));
        if (shell) {
          cwd = platformServices.resolveRealPathSafe(shell.input.working_directory);
          break;
        }
      }
      // Without a recorded folder, the project folder whose name Cursor gave this one
      if (!cwd) {
        const matches = [...workspacesByPath.keys()].filter((p) => cursorProjectSlug(p) === cursorProjectSlug(file.project));
        if (matches.length === 1) cwd = matches[0];
      }
      let workspace = null;
      if (cwd) {
        if (!workspacesByPath.has(cwd)) {
          workspacesByPath.set(cwd, createWorkspaceModel({ name: path.basename(cwd), canonicalPath: cwd, applicationIds: [application.id], hasGitRepository: fs.existsSync(path.join(cwd, '.git')) }));
        }
        workspace = workspacesByPath.get(cwd);
      }
      let session = sessionsById.get(file.sessionId);
      if (!session) {
        // The file's dates stand in for the chat's: the transcript has none
        const st = fs.lstatSync(file.path, { throwIfNoEntry: false });
        const born = st && st.birthtimeMs > 0 ? st.birthtimeMs : st ? st.mtimeMs : null;
        session = createSessionModel({
          externalSessionId: file.sessionId,
          applicationId: application.id,
          workspaceId: workspace ? workspace.id : null,
          title: `Cursor Agent ${file.sessionId.slice(0, 8)}`,
          startedAt: born ? new Date(Math.round(born)).toISOString() : null,
          endedAt: st ? new Date(Math.round(st.mtimeMs)).toISOString() : null,
          sourcePath: file.subagent ? null : real,
          adapterId: this.id,
          operationCount: 0
        });
        sessionsById.set(file.sessionId, session);
      }
      if (!file.subagent) {
        // A chat listed in Cursor's database keeps it as its record; the transcript is its second source
        if (!session.sourcePath) session.sourcePath = real;
        else if (session.sourcePath !== real) session.transcriptPath = real;
      }
      if (workspace && !session.workspaceId) session.workspaceId = workspace.id;
      let seq = session.operationCount;
      for (const { lineIdx, record } of read.records) {
        for (const block of record.message.content) {
          const toolName = String(block.name || 'tool');
          const kind = cursorOperationType(toolName);
          const operationType = block.failed && WRITE_OPERATION_TYPES.has(kind) ? 'TOOL_CALL' : kind;
          const raw = block.input.path || block.input.file_path || block.input.target_file || null;
          const target = raw && (path.isAbsolute(raw) || raw.startsWith('file://') || cwd) ? normalizeFileUriOrPath(raw, cwd) : null;
          const ref = `${real}#L${lineIdx + 1}`;
          if (target || operationType === 'SHELL') {
            seq += 1;
            session.operationCount += 1;
            operations.push(
              createOperationModel({
                sessionId: session.id,
                applicationId: application.id,
                workspaceId: session.workspaceId,
                sequence: seq,
                toolName,
                operationType,
                targetPath: target ? platformServices.resolveRealPathSafe(target) : null,
                timestamp: null,
                sourceRecordRef: ref,
                confidence: target ? ProvenanceConfidence.VERIFIED : ProvenanceConfidence.INFERRED
              })
            );
          }
          if (operationType === 'SHELL' && Array.isArray(block.input.shellOutputs)) {
            for (const out of block.input.shellOutputs) {
              if (!isUsableShellOutput(out, platformServices)) continue;
              operations.push(
                createOperationModel({
                  sessionId: session.id,
                  applicationId: application.id,
                  workspaceId: session.workspaceId,
                  sequence: seq,
                  toolName,
                  operationType: out.tree ? 'SHELL_OUTPUT_DIR' : 'SHELL_OUTPUT',
                  targetPath: platformServices.resolveRealPathSafe(out.path),
                  timestamp: null,
                  sourceRecordRef: ref,
                  confidence: ProvenanceConfidence.INFERRED
                })
              );
            }
          }
        }
      }
      recordsDone += 1;
      yield { recordsDone, recordBytes };
    }

    return {
      workspaces: Array.from(workspacesByPath.values()),
      sessions: Array.from(sessionsById.values()),
      operations,
      malformedRecords,
      unreadableRecords
    };
  }
}

/** The operation a tool call of Cursor's agent is: its tool names, as its transcripts write them. */
function cursorOperationType(toolName) {
  const key = toolName.toLowerCase().replace(/_v\d+$/, '').replace(/[_-]/g, '');
  if (['write', 'writefile', 'createfile'].includes(key)) return 'WRITE';
  if (['edit', 'editfile', 'strreplace', 'multistrreplace', 'searchreplace', 'multiedit', 'editnotebook'].includes(key)) return 'EDIT';
  if (['shell', 'runterminalcmd', 'runterminalcommand'].includes(key)) return 'SHELL';
  return 'TOOL_CALL';
}

/** A folder path as Cursor names its project folder after it, folded for comparing (`/Users/me/app` -> `users-me-app`). */
function cursorProjectSlug(p) {
  return String(p || '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/**
 * Cursor's agent transcripts inside the scan's folders: `<project>/agent-transcripts/<id>/<id>.jsonl`,
 * `<id>.jsonl` directly in the folder, and subagents' `<id>/subagents/*.jsonl`. Real files in
 * real folders only.
 */
function cursorAgentTranscripts(platformServices, authorizedRoots) {
  const projectsDir = path.join(platformServices.homeDir, '.cursor', 'projects');
  const out = [];
  const dirs = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink());
    } catch {
      return [];
    }
  };
  const files = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && /\.jsonl$/i.test(e.name));
    } catch {
      return [];
    }
  };
  if (!platformServices.isWithinAuthorizedRoots(projectsDir, authorizedRoots)) return out;
  for (const project of dirs(projectsDir)) {
    const root = path.join(projectsDir, project.name, 'agent-transcripts');
    const st = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) continue;
    for (const f of files(root)) out.push({ path: path.join(root, f.name), sessionId: path.basename(f.name, path.extname(f.name)), project: project.name, subagent: false });
    for (const chat of dirs(root)) {
      const dir = path.join(root, chat.name);
      for (const f of files(dir)) {
        if (path.basename(f.name, path.extname(f.name)) === chat.name) out.push({ path: path.join(dir, f.name), sessionId: chat.name, project: project.name, subagent: false });
      }
      const subDir = path.join(dir, 'subagents');
      const sst = fs.lstatSync(subDir, { throwIfNoEntry: false });
      if (sst && sst.isDirectory()) for (const f of files(subDir)) out.push({ path: path.join(subDir, f.name), sessionId: chat.name, project: project.name, subagent: true });
    }
  }
  // Main transcripts first, so a chat's record is its own file
  return out.sort((a, b) => Number(a.subagent) - Number(b.subagent) || a.path.localeCompare(b.path));
}

/**
 * 3. Codex adapter: the Codex CLI and the Codex view of the ChatGPT desktop app, which
 * replaced the separate Codex app in July 2026. Both keep their records in ~/.codex.
 */
export class CodexAdapter {
  constructor() {
    this.id = 'codex-cli';
    this.displayName = 'Codex (CLI and the ChatGPT app)';
    this.isSpecializedAIAdapter = true;
  }

  matches({ name = '', bundleId = '' }) {
    const lowerName = String(name).toLowerCase();
    const lowerBundle = String(bundleId).toLowerCase();
    return lowerBundle.includes('openai.codex') || lowerName.includes('codex');
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const home = platformServices.homeDir;
    if (platformServices.isWindowsLayout) {
      return [...platformServices.codexHomes().map((dir) => ({ role: 'CODEX_HOME', path: dir })), { role: 'SKILLS', path: path.join(home, '.agents', 'skills') }];
    }
    return [
      { role: 'CODEX_HOME', path: platformServices.appHome('codex') },
      // The person's own skills (the older place is skills/ in Codex's folder)
      { role: 'SKILLS', path: path.join(home, '.agents', 'skills') },
      // The ChatGPT desktop app's own data; the one named by its bundle ID is found by that
      { role: 'APP_SUPPORT', path: path.join(home, 'Library', 'Application Support', 'OpenAI', 'Codex') },
      { role: 'APP_SUPPORT', path: path.join(home, 'Library', 'Application Support', 'Codex') },
      { role: 'CACHES', path: path.join(home, 'Library', 'Caches', bundleId || 'com.openai.codex') }
    ];
  }

  parseProvenanceRecords(args) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /** A rollout at a time, with progress and Cancel, like the Claude Code reader. */
  async parseProvenanceRecordsAsync(args, { signal = null, onProgress = () => {} } = {}) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) {
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) {
        steps.return();
        throw new Error('SCAN_CANCELLED');
      }
      step = steps.next();
    }
    return step.value;
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    const workspacesByPath = new Map();
    const sessionsById = new Map();
    const operations = [];
    const malformedRecords = [];
    const unreadableRecords = [];
    const realMemo = new Map();
    const real = (p) => {
      let r = realMemo.get(p);
      if (r === undefined) {
        r = platformServices.resolveRealPathSafe(p);
        realMemo.set(p, r);
      }
      return r;
    };
    let recordsDone = 0;
    let recordBytes = 0;

    // Live sessions, and the ones Codex archived (same rollout files, in archived_sessions)
    // Codex's own folder, then its folder in each WSL home the user added
    const candidateRoots = platformServices.codexHomes().flatMap((dir) => [path.join(dir, 'sessions'), path.join(dir, 'archived_sessions')]);
    for (const root of authorizedRoots) {
      for (const name of ['sessions', 'archived_sessions']) {
        const sub = path.join(root, '.codex', name);
        if (fs.existsSync(sub) && !candidateRoots.includes(sub)) {
          candidateRoots.push(sub);
        }
      }
    }

    for (const root of candidateRoots) {
      if (!fs.existsSync(root)) {
        continue;
      }
      for (const rolloutPath of rolloutFiles(root)) {
        const read = readRolloutStructure(rolloutPath, { homeDir: platformServices.homeDir });
        if (!read) {
          unreadableRecords.push(rolloutPath);
          continue;
        }
        recordsDone += 1;
        recordBytes += read.bytes;
        malformedRecords.push(...read.malformed);
        const sourcePath = real(rolloutPath);
        let seq = 0;
        // A rollout written inside WSL names Linux paths (see the Claude Code reader)
        const fromLinux = linuxPathMapper(rolloutPath);
        const local = fromLinux || ((p) => p);
        // The folder the session is in at that line: a later turn can be in another one
        const folders = new Map();
        for (const { lineIdx, rec } of read.records) {
          const sessionId = String(rec.sessionId || read.fileSessionId);
          const cwd = rec.cwd ? real(local(rec.cwd)) : null;
          if (cwd) folders.set(sessionId, cwd);
          let workspace = null;
          if (cwd) {
            if (!workspacesByPath.has(cwd)) {
              workspacesByPath.set(
                cwd,
                createWorkspaceModel({
                  name: path.basename(cwd),
                  canonicalPath: cwd,
                  applicationIds: [application.id],
                  hasGitRepository: fs.existsSync(path.join(cwd, '.git'))
                })
              );
            }
            workspace = workspacesByPath.get(cwd);
          }
          if (!sessionsById.has(sessionId)) {
            sessionsById.set(
              sessionId,
              createSessionModel({
                externalSessionId: sessionId,
                applicationId: application.id,
                workspaceId: workspace ? workspace.id : null,
                title: rec.title || `Codex Rollout ${sessionId.slice(0, 8)}`,
                startedAt: rec.timestamp || null,
                endedAt: rec.timestamp || null,
                sourcePath,
                adapterId: this.id,
                operationCount: 0
              })
            );
          }
          const session = sessionsById.get(sessionId);
          if (rec.startedByAgent) session.startedByAgent = true;
          if (workspace && !session.workspaceId) session.workspaceId = workspace.id;
          if (rec.timestamp) {
            if (!session.startedAt || rec.timestamp < session.startedAt) session.startedAt = rec.timestamp;
            if (!session.endedAt || rec.timestamp > session.endedAt) session.endedAt = rec.timestamp;
          }
          for (const op of rec.ops) {
            const named = normalizeFileUriOrPath(local(op.target), folders.get(sessionId) || null);
            if (!named) continue;
            seq += 1;
            session.operationCount += 1;
            operations.push(
              createOperationModel({
                sessionId: session.id,
                applicationId: application.id,
                workspaceId: session.workspaceId,
                sequence: seq,
                toolName: op.toolName,
                operationType: op.operationType,
                targetPath: real(named),
                timestamp: rec.timestamp || null,
                sourceRecordRef: `${sourcePath}#L${lineIdx + 1}`,
                confidence: ProvenanceConfidence.VERIFIED
              })
            );
          }
          // Paths a shell command names as its output; the command itself is not kept
          if (!fromLinux && rec.shellOutputs.length > 0) {
            seq += 1;
            for (const out of rec.shellOutputs) {
              if (!isUsableShellOutput(out, platformServices)) continue;
              operations.push(
                createOperationModel({
                  sessionId: session.id,
                  applicationId: application.id,
                  workspaceId: session.workspaceId,
                  sequence: seq,
                  toolName: rec.shellTool || 'shell',
                  operationType: out.tree ? 'SHELL_OUTPUT_DIR' : 'SHELL_OUTPUT',
                  targetPath: real(out.path),
                  timestamp: rec.timestamp || null,
                  sourceRecordRef: `${sourcePath}#L${lineIdx + 1}`,
                  confidence: ProvenanceConfidence.INFERRED
                })
              );
            }
          }
        }
        yield { recordsDone, recordBytes };
      }
    }

    return {
      workspaces: Array.from(workspacesByPath.values()),
      sessions: Array.from(sessionsById.values()),
      operations,
      malformedRecords,
      unreadableRecords
    };
  }
}

/**
 * The structure of one Codex rollout, kept while the file is unchanged (like transcriptCache):
 * per line the session ID, folder, time, title and the files a patch names. Both record shapes
 * are read: the flat one (`function_call` with `target_file`) and Codex's own, where
 * `session_meta` names the session and folder, `turn_context` the folder, and an `apply_patch`
 * call names its files on `*** Add File:` / `*** Update File:` / `*** Move to:` lines. Never
 * message text or patch contents.
 */
const rolloutCache = new Map();
const PATCH_FILE_LINE = /^\*\*\* (Add File|Update File|Move to): (.+)$/gm;

function patchTargets(text) {
  const out = [];
  if (typeof text !== 'string' || !text.includes('*** ')) return out;
  for (const m of text.matchAll(PATCH_FILE_LINE)) {
    out.push({ target: m[2].trim(), operationType: m[1] === 'Update File' ? 'PATCH' : 'WRITE' });
  }
  return out;
}

function rolloutRecordStructure(entry, { cwd: lastCwd = null, homeDir = null } = {}) {
  const payload = entry && typeof entry.payload === 'object' && entry.payload ? entry.payload : null;
  const rec = {
    sessionId: entry.session_id || (entry.type === 'session_meta' && payload?.id) || null,
    cwd: typeof entry.cwd === 'string' ? entry.cwd : typeof payload?.cwd === 'string' && (entry.type === 'session_meta' || entry.type === 'turn_context') ? payload.cwd : null,
    timestamp: entry.timestamp || payload?.timestamp || null,
    title: typeof entry.title === 'string' ? entry.title : null,
    ops: [],
    shellOutputs: [],
    shellTool: null
  };
  if (entry.type === 'session_meta' && isCodexSubagentMeta(payload)) rec.startedByAgent = true;
  // The flat shape
  if (entry.type === 'function_call' || entry.type === 'tool_call') {
    const target = entry.target_file || entry.file_path || entry.path;
    if (target) {
      rec.ops.push({
        toolName: String(entry.name || entry.tool || 'apply_patch'),
        target,
        operationType: entry.action === 'create' ? 'WRITE' : 'PATCH'
      });
    }
  }
  // Codex's own shape: an apply_patch call, as a tool of its own or run through the shell
  if (entry.type === 'response_item' && payload && /function_call|custom_tool_call|local_shell_call/.test(String(payload.type))) {
    let text = '';
    let args = null;
    if (typeof payload.input === 'string') text = payload.input;
    else if (typeof payload.arguments === 'string') {
      try {
        args = JSON.parse(payload.arguments);
        text = [args.input, args.patch, ...(Array.isArray(args.command) ? args.command : [])].filter((v) => typeof v === 'string').join('\n');
      } catch {
        text = payload.arguments;
      }
    } else if (Array.isArray(payload.action?.command)) {
      text = payload.action.command.filter((v) => typeof v === 'string').join('\n');
    }
    const isShell = payload.type === 'local_shell_call' || CODEX_SHELL_TOOLS.has(String(payload.name || ''));
    // A shell command that only holds text looking like a patch (a file it prints, …) applies none
    const ran = isShell ? codexShellPatch(payload, args && typeof args === 'object' ? args : null) : null;
    const inFolder = (target) => {
      if (!ran?.workdir || path.isAbsolute(target)) return target;
      // A Linux folder stays one, also when the rollout is read on Windows (WSL)
      if (ran.workdir.startsWith('/')) return path.posix.join(ran.workdir, target);
      return path.isAbsolute(ran.workdir) ? path.join(ran.workdir, target) : lastCwd ? path.join(lastCwd, ran.workdir, target) : target;
    };
    const patches = isShell && !/\bapply_?patch\b/.test(text) ? [] : patchTargets(ran ? ran.patch : text).map((t) => ({ ...t, target: inFolder(t.target) }));
    for (const t of patches) {
      rec.ops.push({ toolName: String(payload.name || 'apply_patch'), ...t });
    }
    // A script that calls tools: its patches count only when what it did is not recorded beside it
    rec.fromScript = payload.name === 'exec' && patches.length > 0;
    if (patches.length > 0 && !rec.fromScript) rec.callId = payload.call_id || null;
    // What stands behind a patch in the same command can end with an error of its own
    if (patches.length > 0 && (ran || (!isShell && !rec.fromScript))) rec.patchId = payload.call_id || null;
    // A shell command: only the paths it names as output are kept, never the command
    const shell = isShell && patches.length === 0 ? codexShellCommand(payload, args && typeof args === 'object' ? args : null) : null;
    if (shell) {
      const base = shell.workdir ? (path.isAbsolute(shell.workdir) ? shell.workdir : lastCwd ? path.resolve(lastCwd, shell.workdir) : null) : lastCwd;
      rec.shellOutputs = shellOutputs(shell.script, base, { homeDir, powershell: shell.powershell });
      rec.shellTool = String(payload.name || payload.type);
      rec.callId = payload.call_id || null;
    }
  }
  // What a tool did, recorded by Codex itself: the files it changed, by full path, or a command
  const item = codexCompletedItem(payload);
  if (item) {
    rec.itemId = item.id;
    if (item.kind === 'files' && item.failed) rec.failedId = item.id;
    if (item.kind === 'files' && !item.failed) {
      for (const c of item.changes) {
        if (c.type === 'delete') continue;
        rec.ops.push({ toolName: 'apply_patch', target: c.movedTo || c.path, operationType: c.type === 'add' || c.movedTo ? 'WRITE' : 'PATCH' });
      }
    } else if (item.kind === 'command') {
      const shell = codexShellCommand(null, { command: item.command, workdir: item.workdir });
      if (shell) {
        rec.shellOutputs = shellOutputs(shell.script, shell.workdir && path.isAbsolute(shell.workdir) ? shell.workdir : lastCwd, { homeDir, powershell: shell.powershell });
        rec.shellTool = 'exec_command';
      }
    }
  }
  return rec;
}

const PASSIVE_ROLLOUT_LINE = /^\{"timestamp":"([^"\\]+)",(?:"ordinal":\d+,)?"type":"(?:response_item|event_msg)","payload":\{"type":"(?:message|reasoning|function_call_output|custom_tool_call_output|agent_message|agent_reasoning|token_count)"/;

export function readRolloutStructure(rolloutPath, { homeDir = null } = {}) {
  const st = fs.lstatSync(rolloutPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  const cached = rolloutCache.get(rolloutPath);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs && cached.homeDir === homeDir) return cached;
  let records = [];
  const malformed = [];
  // The patches of this rollout, and those that did not go through, by their call's ID
  const patchIds = new Set();
  const failed = new Set();
  let fileSessionId = null;
  // The folder the session is in, from its session_meta and turn_context lines, for commands
  // that name no folder of their own
  let lastCwd = null;
  let lineIdx = -1;
  let size = 0;
  try {
    for (const buf of recordLines(rolloutPath, { strict: true })) {
      lineIdx += 1;
      size += buf.length + 1;
      const line = buf.toString('utf8').trim();
      if (!line) continue;
      // A large line that is not a session record or a tool call is a model reply or a tool's
      // output: nothing on it is read, so it is not parsed
      if (line.length > 65536 && !/"(session_meta|function_call|custom_tool_call|local_shell_call|tool_call|FileChange|CommandExecution)"/.test(line)) continue;
      // Nor is a reply, the model's thinking or a tool's output of any size: only its time counts
      const passive = PASSIVE_ROLLOUT_LINE.exec(line);
      if (passive && line.endsWith('}')) {
        // Of a patch's answer, only whether the patch went through
        const id = patchIds.size && line.includes('_call_output"') ? /"call_id":"([^"\\]+)"/.exec(line)?.[1] : null;
        if (id && patchIds.has(id)) {
          try {
            if (codexCallEnd(JSON.parse(line).payload.output) === 'failed') failed.add(id);
          } catch {
            // Not a whole line: nothing is known of it
          }
        }
        records.push({ lineIdx, rec: { sessionId: null, cwd: null, timestamp: passive[1], title: null, ops: [], shellOutputs: [], shellTool: null } });
        continue;
      }
      try {
        const rec = rolloutRecordStructure(JSON.parse(line), { cwd: lastCwd, homeDir });
        if (rec.cwd && path.isAbsolute(rec.cwd)) lastCwd = rec.cwd;
        if (!fileSessionId && rec.sessionId) fileSessionId = String(rec.sessionId);
        if (rec.patchId) patchIds.add(rec.patchId);
        if (rec.failedId) failed.add(rec.failedId);
        records.push({ lineIdx, rec });
      } catch (err) {
        malformed.push({ sourcePath: rolloutPath, lineNumber: lineIdx + 1, error: err.message });
      }
    }
  } catch {
    return null;
  }
  // An item that repeats a call of its own is that call; with items, a script's text says nothing more
  const calls = new Set(records.map(({ rec }) => rec.callId).filter(Boolean));
  const itemised = records.some(({ rec }) => rec.itemId);
  records = records.filter(({ rec }) => !(rec.itemId && calls.has(rec.itemId)));
  if (itemised) for (const { rec } of records) if (rec.fromScript) rec.ops = [];
  // A patch that did not go through changed nothing: it is no write
  if (failed.size) for (const { rec } of records) if (failed.has(rec.patchId)) rec.ops = rec.ops.map((op) => ({ ...op, operationType: 'TOOL_CALL' }));
  const result = {
    size: st.size,
    mtimeMs: st.mtimeMs,
    homeDir,
    bytes: size,
    // Lines that name no session belong to the session the rollout's first record names
    fileSessionId: fileSessionId || rolloutStem(rolloutPath),
    records,
    malformed
  };
  rolloutCache.set(rolloutPath, result);
  if (rolloutCache.size > 20000) rolloutCache.delete(rolloutCache.keys().next().value);
  return result;
}

/**
 * 4. Generic macOS Application Adapter (Fallback for any .app bundle)
 */
export class GenericMacOSAppAdapter {
  constructor() {
    this.id = 'generic-macos-app';
    this.displayName = 'Generic macOS Application';
    this.isSpecializedAIAdapter = false;
  }

  matches() {
    return true;
  }

  getCandidateDataDirectories({ name, bundleId, platformServices }) {
    if (platformServices.isWindowsLayout) {
      return platformServices.getStandardWindowsLocations({ appName: name });
    }
    return platformServices.getStandardMacOSLocations({
      bundleId,
      appName: name
    });
  }

  parseProvenanceRecords(args) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  async parseProvenanceRecordsAsync(args, { signal = null, onProgress = () => {} } = {}) {
    const steps = this.parseProvenanceSteps(args);
    let step = steps.next();
    while (!step.done) {
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      if (signal?.aborted) {
        steps.return();
        throw new Error('SCAN_CANCELLED');
      }
      step = steps.next();
    }
    return step.value;
  }

  /**
   * An application without an adapter of its own: its session records, when a definition in
   * definitions/ says where they are or their shape is one Atlas knows (record-formats.js).
   * Only files inside the application's own data folders are read. They give sessions and
   * INFERRED tool calls, never project folders or write operations, so they never widen what
   * the scan reads and never make a file look safer to remove (AGENTS.md rule 3).
   */
  *parseProvenanceSteps({ application, authorizedRoots = [], platformServices, definitions = null, shapes = true }) {
    const empty = { workspaces: [], sessions: [], operations: [], malformedRecords: [], definitionHealth: [] };
    if (!application || !platformServices) return empty;
    const dataDirs = (application.knownDataDirectories || [])
      .map((d) => d.path)
      .filter((p) => p && platformServices.isWithinAuthorizedRoots(p, authorizedRoots) && isRealDirectory(p));
    if (!dataDirs.length) return empty;
    const inDataDirs = (p) => platformServices.isWithinAuthorizedRoots(p, dataDirs);
    // Shipped definitions and the user's own (atlas-service passes both)
    const defs = definitionsForApplication(application, definitions || loadAppDefinitions().definitions);

    const files = [];
    const claimed = new Set();
    // By definition: the folders it names, inside the application's data folders only
    // How many files each record kind matched and how many gave a session: a definition whose
    // files are there but give nothing may describe a format the application has since changed
    const health = new Map();
    for (const def of defs) {
      def.records.forEach((spec, index) => {
        // From the home folder, or from each of the application's own data folders (an
        // extension's records inside the editor it runs in)
        const starts = spec.base === 'appData' ? dataDirs : [platformServices.homeDir];
        const bases = [];
        for (const start of starts) for (const folder of spec.folders || [spec.folder]) bases.push(path.join(start, ...folder));
        const mine = files.length;
        for (const base of [...new Set(bases)]) {
          if (!inDataDirs(base) || !isRealDirectory(base)) continue;
          for (const file of walkRecordFiles(base, spec.maxDepth, (name) => spec.fileName.test(name))) {
            if (!inDataDirs(file) || claimed.has(file)) continue;
            if (spec.dirName && !spec.dirName.test(path.basename(path.dirname(file)))) continue;
            claimed.add(file);
            // An older file the application already moved to a new one beside it: read that one only
            if (spec.replacedBy) {
              const newer = path.join(path.dirname(file), path.basename(file, path.extname(file)) + spec.replacedBy);
              const nst = fs.lstatSync(newer, { throwIfNoEntry: false });
              if (newer !== file && nst && nst.isFile()) continue;
            }
            const key = `${def.id}#${index}`;
            if (!health.has(key)) health.set(key, { definitionId: def.id, name: def.name, record: index, user: def.source === 'user', checked: def.checked, files: 0, sessions: 0 });
            health.get(key).files += 1;
            files.push({ file, source: { definition: spec }, recordSource: { kind: 'definition', definitionId: def.id, record: index, checked: def.checked, user: def.source === 'user' } });
          }
        }
        // Files beside the records that are no session of their own: not looked at by shape either
        if (spec.companions) {
          for (const base of [...new Set(bases)]) {
            if (!inDataDirs(base) || !isRealDirectory(base)) continue;
            for (const file of walkRecordFiles(base, 8, (name) => spec.companions.test(name))) claimed.add(file);
          }
        }
        // A format whose copies sit in several folders: the copy changed last comes first
        if (spec.container === 'reader' && RECORD_READERS[spec.reader]?.newestFirst) {
          const changed = (f) => fs.lstatSync(f.file, { throwIfNoEntry: false })?.mtimeMs || 0;
          files.push(...files.splice(mine).map((f) => [changed(f), f]).sort((a, b) => b[0] - a[0]).map(([, f]) => f));
        }
      });
    }
    // By shape: a .jsonl or .json whose lines look like session records (not for an application
    // with an adapter of its own, which reads its records itself)
    for (const dir of shapes ? dataDirs : []) {
      for (const file of walkRecordFiles(dir, SHAPE_MAX_DEPTH, (name) => RECORD_FILE.test(name))) {
        if (claimed.has(file)) continue;
        claimed.add(file);
        const shape = sniffRecordShape(file);
        if (shape) files.push({ file, source: shape, recordSource: { kind: 'shape', shape: shape.shape, container: shape.container } });
      }
    }

    const sessionsById = new Map();
    const operations = [];
    let recordsDone = 0;
    let recordBytes = 0;
    for (const { file, source, recordSource } of files) {
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st || !st.isFile()) continue;
      const real = platformServices.resolveRealPathSafe(file);
      // A file read in code by a named reader may hold many sessions (a database): its records
      // are told apart by their session IDs
      const reader = source.definition && source.definition.container === 'reader' ? RECORD_READERS[source.definition.reader] : null;
      const many = Boolean(reader && reader.many);
      const groups = new Map();
      const groupOf = (key) => {
        if (!groups.has(key)) groups.set(key, { externalId: many ? key.slice(0, 120) : null, first: null, last: null, calls: [], failed: new Set(), folders: new Map() });
        return groups.get(key);
      };
      let line = 0;
      // A file that is never opened (`opaque`): its name is its session's ID, its dates the session's
      const opaque = Boolean(source.definition && source.definition.container === 'opaque');
      if (opaque) {
        groupOf('').externalId = (source.definition.session.id[0] === '$dirName' ? path.basename(path.dirname(file)) : path.basename(file, path.extname(file))).slice(0, 120);
        line = 1;
      }
      for (const record of opaque ? [] : readRecordFile(file, source, { withText: false })) {
        line += 1;
        const key = many ? String(record.sessionId || '') : '';
        if (many && !key) continue;
        const g = groupOf(key);
        for (const id of failedCallIds(record)) g.failed.add(id);
        if (!g.externalId && record.sessionId) g.externalId = String(record.sessionId).slice(0, 120);
        const t = Date.parse(record.timestamp || '');
        if (Number.isFinite(t)) {
          if (g.first === null || t < g.first) g.first = t;
          if (g.last === null || t > g.last) g.last = t;
        }
        if (record.cwd) g.folders.set(record.cwd, (g.folders.get(record.cwd) || 0) + 1);
        if (record.type === 'assistant') {
          for (const block of record.message.content) if (block.input.workdir) g.folders.set(block.input.workdir, (g.folders.get(block.input.workdir) || 0) + 1);
          for (const block of record.message.content) {
            // The call's own time, where the record gives the whole reply that of its request
            if (block.time && g.last !== null && Date.parse(block.time) > g.last) g.last = Date.parse(block.time);
            g.calls.push({ block, cwd: record.cwd, time: block.time || (Number.isFinite(t) ? new Date(t).toISOString() : null), line });
          }
        }
      }
      if (!line || !groups.size) continue;
      if (recordSource.kind === 'definition') {
        const h = health.get(`${recordSource.definitionId}#${recordSource.record}`);
        if (h) h.sessions += groups.size;
      }
      const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs;
      for (const g of groups.values()) {
        let externalId = g.externalId || path.basename(file, path.extname(file));
        // A file named like one already read is a copy of that conversation (an app that moved
        // its folder keeps both, or imported its older files into a database and left them): one
        // session, whose dates span both; an opaque copy is linked by the ID in its name
        const known = sessionsById.get(externalId);
        if ((opaque || reader) && known && known.recordSource.kind === 'definition' && known.recordSource.definitionId === recordSource.definitionId) {
          // A copy without times of its own does not change the dates the record itself gives
          if (g.first === null && known.recordTimed) continue;
          const from = g.first ?? born;
          const to = g.last ?? st.mtimeMs;
          if (from < Date.parse(known.startedAt)) known.startedAt = new Date(Math.round(from)).toISOString();
          if (to > Date.parse(known.endedAt)) known.endedAt = new Date(Math.round(to)).toISOString();
          continue;
        }
        // Two files that give the same ID are two sessions
        if (known) externalId = `${externalId}:${path.basename(file)}`;
        const session = createSessionModel({
          externalSessionId: externalId,
          applicationId: application.id,
          workspaceId: null,
          title: `Session ${externalId.slice(0, 8)}`,
          startedAt: new Date(Math.round(g.first ?? born)).toISOString(),
          endedAt: new Date(Math.round(g.last ?? st.mtimeMs)).toISOString(),
          sourcePath: real,
          adapterId: this.id,
          operationCount: 0
        });
        // Recognised, not verified: the window and the provenance engine say so. A session of a
        // file that holds many is read again by its key
        session.recordSource = many ? { ...recordSource, sessionKey: g.externalId } : recordSource;
        session.recordUnverified = true;
        if (g.first !== null) session.recordTimed = true;
        // The folder most of its record names: shown as its project in Wrapped only. Never a
        // project folder of the scan, so it widens nothing (AGENTS.md rule 3)
        const folder = [...g.folders].sort((x, y) => y[1] - x[1]).map(([dir]) => dir).find((dir) => isWorkFolder(dir, platformServices.homeDir) && !inDataDirs(dir));
        if (folder) session.recordFolder = path.resolve(folder);
        sessionsById.set(externalId, session);
        for (const { block, cwd, time, line: at } of g.calls) for (const [raw, kind] of recognisedTargets(block)) {
          const operationType = kind.startsWith('LIKELY_') && g.failed.has(block.id) ? 'TOOL_CALL' : kind;
          // A path without its folder is read from the folder the record names, never guessed
          const full = raw && !path.isAbsolute(raw) && cwd && path.isAbsolute(cwd) ? path.join(cwd, raw) : raw;
          const target = full && path.isAbsolute(full) ? platformServices.resolveRealPathSafe(full) : null;
          session.operationCount += 1;
          operations.push(
            createOperationModel({
              sessionId: session.id,
              applicationId: application.id,
              workspaceId: null,
              sequence: session.operationCount,
              toolName: String(block.name || 'tool').slice(0, 80),
              operationType,
              targetPath: target,
              timestamp: time,
              sourceRecordRef: `${real}#${at}`,
              confidence: ProvenanceConfidence.INFERRED
            })
          );
        }
      }
      recordsDone += 1;
      recordBytes += st.size;
      yield { recordsDone, recordBytes };
    }
    return { workspaces: [], sessions: Array.from(sessionsById.values()), operations, malformedRecords: [], definitionHealth: [...health.values()] };
  }
}

/**
 * A recognised record's tool calls, as operations that are not writes: what a session of an
 * application without an adapter did is shown, but never verified (AGENTS.md rule 3).
 */
const RECOGNISED_OPERATION = Object.freeze({ Write: 'LIKELY_WRITE', Edit: 'LIKELY_EDIT', MultiEdit: 'LIKELY_EDIT', Read: 'READ', Bash: 'SHELL', PowerShell: 'SHELL' });
/** What one recognised call names, one entry a file: `[path or null, operation]`. */
function recognisedTargets(block) {
  if (block.name === 'apply_patch') {
    const named = patchTargets(block.input.input).map((t) => [t.target, t.operationType === 'WRITE' ? 'LIKELY_WRITE' : 'LIKELY_EDIT']);
    return named.length ? named : [[null, 'LIKELY_EDIT']];
  }
  const operation = RECOGNISED_OPERATION[block.name] || 'TOOL_CALL';
  const files = Array.isArray(block.input.file_paths) ? block.input.file_paths : [block.input.file_path];
  return files.map((f) => [typeof f === 'string' ? f : null, operation]);
}
const RECORD_FILE = /\.(jsonl|ndjson|json)$/i;
const SHAPE_MAX_DEPTH = 6;
const MAX_RECORD_FILES = 3000;
const SKIPPED_FOLDERS = new Set(['node_modules', '.git', 'Cache', 'cache', 'Code Cache', 'GPUCache', 'CachedData', 'blob_storage', 'IndexedDB', 'Service Worker', 'extensions', 'models']);

/** A folder work may be done in: absolute, not a root, the home folder or a folder above it. */
function isWorkFolder(dir, homeDir) {
  if (typeof dir !== 'string' || dir.length > 1000 || !path.isAbsolute(dir)) return false;
  const at = path.resolve(dir);
  if (at === path.parse(at).root) return false;
  const toHome = homeDir ? path.relative(at, path.resolve(homeDir)) : '..';
  return toHome !== '' && (toHome.startsWith('..') || path.isAbsolute(toHome));
}

function isRealDirectory(p) {
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  return Boolean(st && st.isDirectory());
}

/** Regular files below a folder whose name passes, without following links; at most MAX_RECORD_FILES. */
function walkRecordFiles(root, maxDepth, accept) {
  const out = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && out.length < MAX_RECORD_FILES) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIPPED_FOLDERS.has(e.name)) stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile() && accept(e.name)) {
        out.push(full);
        if (out.length >= MAX_RECORD_FILES) break;
      }
    }
  }
  return out.sort();
}

export class AdapterRegistry {
  constructor() {
    this.specializedAdapters = [
      new ClaudeCodeAdapter(),
      new CursorAdapter(),
      new CodexAdapter()
    ];
    this.fallbackAdapter = new GenericMacOSAppAdapter();
  }

  resolveAdapterForApp(appIdentity) {
    for (const adapter of this.specializedAdapters) {
      if (adapter.matches(appIdentity)) {
        return adapter;
      }
    }
    return this.fallbackAdapter;
  }

  getAdapterById(adapterId) {
    return (
      this.specializedAdapters.find((a) => a.id === adapterId) ||
      this.fallbackAdapter
    );
  }

  listAdapters() {
    return [...this.specializedAdapters, this.fallbackAdapter];
  }
}

function epochMsToIso(value) {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

/**
 * Reads the composer (chat session) index from a Cursor workspace `state.vscdb` SQLite file.
 * The database is opened strictly read-only and only the `composer.composerData` key is read.
 * Any failure (locked database, unknown schema) is reported as a malformed record, never thrown.
 */
export function readCursorComposerIndex(stateDbPath, malformedRecords = []) {
  let db = null;
  try {
    db = new DatabaseSync(stateDbPath, { readOnly: true });
    const row = db
      .prepare("SELECT value FROM ItemTable WHERE key = 'composer.composerData'")
      .get();
    if (!row || row.value == null) {
      return [];
    }
    const parsed = JSON.parse(
      typeof row.value === 'string' ? row.value : Buffer.from(row.value).toString('utf8')
    );
    const all = Array.isArray(parsed.allComposers) ? parsed.allComposers : [];
    return all
      .filter((c) => c && typeof c.composerId === 'string' && c.composerId)
      .map((c) => ({
        composerId: c.composerId,
        createdAt: epochMsToIso(c.createdAt),
        updatedAt: epochMsToIso(c.lastUpdatedAt)
      }));
  } catch (err) {
    malformedRecords.push({
      sourcePath: stateDbPath,
      lineNumber: 1,
      error: `Could not read Cursor composer index (${err.code || 'unreadable or unknown schema'})`
    });
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore
      }
    }
  }
}
