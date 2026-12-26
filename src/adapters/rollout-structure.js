/**
 * The structure of one Codex rollout: per line the session ID, folder, time, title and the files a
 * patch names. Both record shapes are read: the flat one (`function_call` with `target_file`) and
 * Codex's own, where `session_meta` names the session and folder, `turn_context` the folder, and
 * an `apply_patch` call names its files on `*** Add File:` / `*** Update File:` / `*** Move to:`
 * lines. Never message text or patch contents.
 */
import path from 'node:path';
import { codexCallEnd, codexCompletedItem, isCodexSubagentMeta, rolloutStem } from '../provenance/codex-rollout.js';
import { recordLines } from '../provenance/record-lines.js';
import { CODEX_SHELL_TOOLS, codexShellCommand, codexShellPatch, shellOutputs } from '../provenance/shell-outputs.js';
import { LARGE_LINE, structureReader } from './transcript-structure.js';

const PATCH_FILE_LINE = /^\*\*\* (Add File|Update File|Move to): (.+)$/gm;
const isText = (v) => typeof v === 'string';
const textsOf = (list) => (Array.isArray(list) ? list : []).filter(isText);

/** The files a patch names. */
export function patchTargets(text) {
  if (!isText(text)) return [];
  return [...text.matchAll(PATCH_FILE_LINE)].map(([, does, target]) => ({ target: target.trim(), operationType: does === 'Update File' ? 'PATCH' : 'WRITE' }));
}

/** The folder a command ran in: its own, from the session's when it is relative. */
function folderFrom(workdir, cwd) {
  if (!workdir) return cwd;
  if (path.isAbsolute(workdir)) return workdir;
  return cwd ? path.resolve(cwd, workdir) : null;
}

/** A file named in a patch that ran in a folder of its own. */
function inFolder(target, workdir, cwd) {
  if (!workdir || path.isAbsolute(target)) return target;
  // A Linux folder stays one, also when the rollout is read on Windows (WSL)
  if (workdir.startsWith('/')) return path.posix.join(workdir, target);
  const folder = folderFrom(workdir, cwd);
  return folder ? path.join(folder, target) : target;
}

/** What a call was given: its arguments where they are an object, and the text a patch may be in. */
function givenTo({ input, arguments: raw, action }) {
  if (isText(input)) return { args: null, text: input };
  if (!isText(raw)) return { args: null, text: textsOf(action?.command).join('\n') };
  try {
    const args = JSON.parse(raw);
    if (args && typeof args === 'object') return { args, text: textsOf([args.input, args.patch, ...textsOf(args.command)]).join('\n') };
    return { args: null, text: '' };
  } catch {
    return { args: null, text: raw };
  }
}

const TOOL_CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call']);

/** One line of a rollout. */
class RolloutRecord {
  sessionId = null;
  cwd = null;
  timestamp = null;
  title = null;
  ops = [];
  shellOutputs = [];
  shellTool = null;

  constructor(fields) {
    Object.assign(this, fields);
  }

  /** `cwd` is the folder the session is in, for commands that name none of their own. */
  static of(entry, { cwd, homeDir }) {
    const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : null;
    const isMeta = entry.type === 'session_meta';
    const folder = isText(entry.cwd) ? entry.cwd : isMeta || entry.type === 'turn_context' ? payload?.cwd : null;
    const rec = new RolloutRecord({
      sessionId: entry.session_id || (isMeta && payload?.id) || null,
      cwd: isText(folder) ? folder : null,
      timestamp: entry.timestamp || payload?.timestamp || null,
      title: isText(entry.title) ? entry.title : null
    });
    if (isMeta && isCodexSubagentMeta(payload)) rec.startedByAgent = true;
    if (entry.type === 'function_call' || entry.type === 'tool_call') rec.addFlatCall(entry);
    if (entry.type === 'response_item' && TOOL_CALLS.has(payload?.type)) rec.addCall(payload, { cwd, homeDir });
    const item = codexCompletedItem(payload);
    if (item) rec.addItem(item, { cwd, homeDir });
    return rec;
  }

  addFlatCall(entry) {
    const target = entry.target_file || entry.file_path || entry.path;
    if (target) this.ops.push({ toolName: String(entry.name || entry.tool || 'apply_patch'), target, operationType: entry.action === 'create' ? 'WRITE' : 'PATCH' });
  }

  /** Codex's own shape: an apply_patch call, as a tool of its own or run through the shell, or a command. */
  addCall(payload, { cwd, homeDir }) {
    const { args, text } = givenTo(payload);
    const toolName = String(payload.name || (payload.type === 'local_shell_call' ? payload.type : 'apply_patch'));
    const isShell = payload.type === 'local_shell_call' || CODEX_SHELL_TOOLS.has(toolName);
    const ran = isShell ? codexShellPatch(payload, args) : null;
    // A shell command that only holds text looking like a patch (a file it prints, …) applies none
    const patches = isShell && !/\bapply_?patch\b/.test(text) ? [] : patchTargets(ran ? ran.patch : text);
    if (patches.length) this.addPatches(patches, { payload, toolName, ran, isShell, cwd });
    else if (isShell) {
      const shell = codexShellCommand(payload, args);
      if (!shell) return;
      this.addOutputs(shell, folderFrom(shell.workdir, cwd), toolName, homeDir);
      this.callId = payload.call_id || null;
    }
  }

  addPatches(patches, { payload, toolName, ran, isShell, cwd }) {
    for (const { target, operationType } of patches) this.ops.push({ toolName: payload.name ? toolName : 'apply_patch', target: inFolder(target, ran?.workdir, cwd), operationType });
    // A script that calls tools: its patches count only when what it did is not recorded beside it
    this.fromScript = payload.name === 'exec';
    if (!this.fromScript) this.callId = payload.call_id || null;
    // What stands behind a patch in the same command can end with an error of its own
    if (ran || (!isShell && !this.fromScript)) this.patchId = payload.call_id || null;
  }

  /** What a tool did, recorded by Codex itself: the files it changed, by full path, or a command. */
  addItem(item, { cwd, homeDir }) {
    this.itemId = item.id;
    if (item.kind === 'command') {
      const shell = codexShellCommand(null, { command: item.command, workdir: item.workdir });
      if (shell) this.addOutputs(shell, shell.workdir && path.isAbsolute(shell.workdir) ? shell.workdir : cwd, 'exec_command', homeDir);
    } else if (item.failed) this.failedId = item.id;
    else {
      for (const { type, path: file, movedTo } of item.changes) {
        if (type !== 'delete') this.ops.push({ toolName: 'apply_patch', target: movedTo || file, operationType: type === 'add' || movedTo ? 'WRITE' : 'PATCH' });
      }
    }
  }

  /** Of a shell command only the paths it names as output are kept, never the command. */
  addOutputs({ script, powershell }, folder, toolName, homeDir) {
    this.shellOutputs = shellOutputs(script, folder, { homeDir, powershell });
    this.shellTool = toolName;
  }
}

const READ_IN_LARGE_LINES = /"(session_meta|function_call|custom_tool_call|local_shell_call|tool_call|FileChange|CommandExecution)"/;
const PASSIVE_LINE = /^\{"timestamp":"([^"\\]+)",(?:"ordinal":\d+,)?"type":"(?:response_item|event_msg)","payload":\{"type":"(?:message|reasoning|function_call_output|custom_tool_call_output|agent_message|agent_reasoning|token_count)"/;

class RolloutReading {
  constructor(filePath, homeDir) {
    this.filePath = filePath;
    this.homeDir = homeDir;
    this.records = [];
    this.malformed = [];
    // The patches of this rollout, and those that did not go through, by their call's ID
    this.patchIds = new Set();
    this.failed = new Set();
    this.fileSessionId = null;
    // The folder the session is in, from its session_meta and turn_context lines
    this.cwd = null;
  }

  add(line, lineIdx) {
    // A large line that is not a session record or a tool call is a model reply or a tool's
    // output: nothing on it is read, so it is not parsed
    if (!line || (line.length > LARGE_LINE && !READ_IN_LARGE_LINES.test(line))) return;
    // Nor is a reply, the model's thinking or a tool's output of any size: only its time counts
    const passive = line.endsWith('}') ? PASSIVE_LINE.exec(line) : null;
    if (passive) {
      this.readPatchEnd(line);
      this.records.push({ lineIdx, rec: new RolloutRecord({ timestamp: passive[1] }) });
      return;
    }
    try {
      this.records.push({ lineIdx, rec: this.take(RolloutRecord.of(JSON.parse(line), this)) });
    } catch (err) {
      this.malformed.push({ sourcePath: this.filePath, lineNumber: lineIdx + 1, error: err.message });
    }
  }

  take(rec) {
    if (rec.cwd && path.isAbsolute(rec.cwd)) this.cwd = rec.cwd;
    if (rec.sessionId) this.fileSessionId ||= String(rec.sessionId);
    if (rec.patchId) this.patchIds.add(rec.patchId);
    if (rec.failedId) this.failed.add(rec.failedId);
    return rec;
  }

  /** Of a patch's answer, only whether the patch went through. */
  readPatchEnd(line) {
    if (!this.patchIds.size || !line.includes('_call_output"')) return;
    const id = /"call_id":"([^"\\]+)"/.exec(line)?.[1];
    if (!this.patchIds.has(id)) return;
    try {
      if (codexCallEnd(JSON.parse(line).payload.output) === 'failed') this.failed.add(id);
    } catch {
      // Not a whole line: nothing is known of it
    }
  }

  /** The records, once all are known: each change once, and those that did not go through as no write. */
  settled() {
    // An item that repeats a call of its own is that call; with items, a script's text says nothing more
    const calls = new Set(this.records.map(({ rec }) => rec.callId).filter(Boolean));
    const hasItems = this.records.some(({ rec }) => rec.itemId);
    const records = this.records.filter(({ rec }) => !(rec.itemId && calls.has(rec.itemId)));
    for (const { rec } of records) {
      if (hasItems && rec.fromScript) rec.ops = [];
      if (this.failed.has(rec.patchId)) for (const op of rec.ops) op.operationType = 'TOOL_CALL';
    }
    return records;
  }
}

export const readRolloutStructure = structureReader((filePath, homeDir) => {
  const reading = new RolloutReading(filePath, homeDir);
  let lineIdx = -1;
  let bytes = 0;
  for (const line of recordLines(filePath, { strict: true })) {
    lineIdx += 1;
    // As it is unpacked: the file itself can be compressed
    bytes += line.length + 1;
    reading.add(line.toString('utf8').trim(), lineIdx);
  }
  // Lines that name no session belong to the session the rollout's first record names
  return { bytes, fileSessionId: reading.fileSessionId || rolloutStem(filePath), records: reading.settled(), malformed: reading.malformed };
});
