/**
 * The structure of a transcript of Claude Code or of Cursor's agent: per line only the session
 * ID, time, folder, stored title and the tool calls with the paths they name. Never message text.
 */
import path from 'node:path';
import { recordLines } from '../provenance/record-lines.js';
import { isPowerShellTool, shellOutputs } from '../provenance/shell-outputs.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const MAX_KEPT = 20000;
/** A line longer than this is parsed only when something in it is read here. */
export const LARGE_LINE = 65536;

/**
 * A reader of a record's structure, which keeps it in memory while the file's size and change time
 * stay the same: a scan after a cancelled one, or the next scan, reads only the records that
 * changed. It gives null for a file that is not allowed, or whose disk stopped answering.
 */
export function structureReader(readStructure) {
  const kept = new Map();
  return (filePath, { homeDir = null } = {}) => {
    const st = lstatOrNull(filePath);
    if (!st?.isFile()) return null;
    const before = kept.get(filePath);
    if (before && before.size === st.size && before.mtimeMs === st.mtimeMs && before.homeDir === homeDir) return before;
    try {
      const structure = { size: st.size, mtimeMs: st.mtimeMs, homeDir, bytes: st.size, ...readStructure(filePath, homeDir) };
      kept.set(filePath, structure);
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
      return structure;
    } catch {
      return null;
    }
  };
}

const PATH_KEYS = ['file_path', 'path', 'target_file', 'notebook_path', 'output_file', 'working_directory'];
// Claude Code's Bash and PowerShell, and the Shell of Cursor's agent transcripts
const SHELL_TOOLS = new Set(['bash', 'powershell', 'run_command', 'shell']);
const isText = (v) => typeof v === 'string';

function callStructure({ id, name, input }, cwd, homeDir) {
  const given = input && typeof input === 'object' ? input : {};
  const kept = Object.fromEntries(PATH_KEYS.filter((k) => isText(given[k])).map((k) => [k, given[k]]));
  if (Array.isArray(given.edits)) kept.editedFiles = given.edits.map((e) => e?.file_path || e?.path).filter(isText);
  // A shell command: only the paths it names as output are kept, never the command
  if (SHELL_TOOLS.has(String(name || '').toLowerCase()) && isText(given.command)) {
    const workdir = kept.working_directory && path.isAbsolute(kept.working_directory) ? kept.working_directory : cwd;
    kept.shellOutputs = shellOutputs(given.command, workdir, { homeDir, powershell: isPowerShellTool(name) });
  }
  return { type: 'tool_use', name, input: kept, ...(isText(id) ? { id } : {}) };
}

/** The calls a record says ended with an error: their IDs only, never what the error says. */
export function failedCallIds(record) {
  const content = record?.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b?.type === 'tool_result' && b.is_error === true && isText(b.tool_use_id)).map((b) => b.tool_use_id);
}

function callsOf(record) {
  if (Array.isArray(record.message?.content)) return record.message.content.filter((b) => b?.type === 'tool_use');
  return record.type === 'tool_use' ? [record] : [];
}

function recordStructure(record, homeDir) {
  const cwd = isText(record.cwd) ? record.cwd : null;
  return {
    sessionId: record.sessionId || record.session_id || null,
    cwd,
    timestamp: record.timestamp || record.createdAt || null,
    summary: isText(record.summary) ? record.summary : null,
    sessionTitle: isText(record.sessionTitle) ? record.sessionTitle : null,
    message: { content: callsOf(record).map((call) => callStructure(call, cwd, homeDir)) }
  };
}

/**
 * Whether anything on a line is read here. A large one without a tool call is a tool's output or
 * pasted text: the session's ID, time and folder are on the other lines too.
 */
const isRead = (bytes) => bytes.length <= LARGE_LINE || bytes.includes('"tool_use"') || bytes.includes('"is_error":true');

export const readTranscriptStructure = structureReader((filePath, homeDir) => {
  const records = [];
  const malformed = [];
  const failed = new Set();
  let lineIdx = -1;
  for (const bytes of recordLines(filePath, { strict: true })) {
    lineIdx += 1;
    const line = isRead(bytes) ? bytes.toString('utf8').trim() : '';
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      for (const id of failedCallIds(parsed)) failed.add(id);
      records.push({ lineIdx, record: recordStructure(parsed, homeDir) });
    } catch (err) {
      malformed.push({ sourcePath: filePath, lineNumber: lineIdx + 1, error: err.message });
    }
  }
  // A call that ended with an error or was refused changed nothing: it is no write
  for (const call of records.flatMap(({ record }) => record.message.content)) if (failed.has(call.id)) call.failed = true;
  return { records, malformed };
});
