/** The tool calls of Claude Code and of Cursor's agent as operations of a session. */
import { WRITE_OPERATION_TYPES } from '../models/entities.js';
import { fullPathOf } from './record-adapter.js';

/** Which operation a tool is, by its name; `names` gives those that are known. */
export function operationTable(names) {
  const byName = new Map(Object.entries(names).flatMap(([operation, tools]) => tools.map((tool) => [tool, operation])));
  return (name) => byName.get(name) || 'TOOL_CALL';
}

/** A write that failed changed nothing: it is no write. */
export const settled = (operation, failed) => (failed && WRITE_OPERATION_TYPES.has(operation) ? 'TOOL_CALL' : operation);

/**
 * Adds a call that names a file or runs a command.
 * @param {RecordCollector} all
 * @param {object} call a tool call as readTranscriptStructure gives it
 * @param {{operation: string, keys: string[], cwd: string|null, local: (p: string) => string, readsOutputs: boolean, timestamp: string|null, sourceRecordRef: string}} how
 *   `keys` are the arguments that name the file, the first given one counts; `local` gives the
 *   path on this computer of one the record names
 */
export function addToolCall(all, session, call, { operation, keys, cwd, local = (p) => p, readsOutputs = true, ...at }) {
  const operationType = settled(operation, call.failed);
  const key = keys.find((k) => call.input[k]);
  const target = key ? fullPathOf(local(call.input[key]), cwd) : null;
  const isCommand = operationType === 'SHELL';
  if (!target && !isCommand) return;
  const toolName = String(call.name || 'unknown_tool');
  const sequence = all.call(session, { ...at, toolName, operationType, target });
  if (isCommand && readsOutputs && call.input.shellOutputs) all.shellOutputs(session, call.input.shellOutputs, { ...at, toolName, sequence });
}
