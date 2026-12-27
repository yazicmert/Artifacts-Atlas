/**
 * What a tool call is, from its name and arguments: its kind, the files it names as its target,
 * and what it says about how the app went about the work. Pure, for read-turns.js. The text a call
 * writes is never taken here.
 */
import path from 'node:path';
import { pathOfAddress } from '../../platform/file-address.js';

const KINDS = {
  write: ['write', 'create_file', 'write_to_file'],
  edit: ['edit', 'multiedit', 'str_replace_editor', 'notebookedit', 'apply_patch'],
  read: ['read', 'view', 'read_file', 'notebookread'],
  shell: ['bash', 'run_command', 'shell', 'shell_command', 'local_shell', 'exec_command', 'container.exec', 'powershell']
};
const KIND_OF = new Map(Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind])));
// For the path of a prompt in the network: calls that look for something, and those on the web
const SEARCH_TOOLS = new Set(['grep', 'glob', 'ls', 'list_dir', 'list_directory', 'search', 'codebase_search', 'grep_search', 'file_search', 'glob_file_search', 'ripgrep', 'search_files', 'list_files', 'find']);
const WEB_TOOLS = new Set(['websearch', 'webfetch', 'web_search', 'web_fetch', 'web_search_call', 'fetch']);
const HELPERS = new Map([
  ...['task', 'agent', 'spawn_agent'].map((name) => [name, 'agent']),
  ...['todowrite', 'todo_write', 'taskcreate', 'update_plan'].map((name) => [name, 'plan'])
]);

const lower = (name) => String(name || '').toLowerCase();

/** 'write', 'edit', 'read', 'shell' or 'other'. */
export const toolKind = (name) => KIND_OF.get(lower(name)) || 'other';

/** Whether a kind of call changes files. */
export const changesFiles = (kind) => kind === 'write' || kind === 'edit';

/** Tools that say how the app went about the work: another agent, or a list of steps. */
export const helperOf = (name) => HELPERS.get(lower(name)) || null;

/** What a call is called in the path of a prompt (Network): 'change', 'look', 'command', … */
export function stepKindOf(name, kind, helper) {
  if (changesFiles(kind)) return 'change';
  if (kind === 'read' || SEARCH_TOOLS.has(lower(name))) return 'look';
  if (kind === 'shell') return 'command';
  if (helper === 'agent') return 'agent';
  return WEB_TOOLS.has(lower(name)) ? 'web' : 'other';
}

/** The full path a call or record names, or null when the folder it starts from is not known. */
export function resolveTarget(p, cwd) {
  if (typeof p !== 'string' || !p) return null;
  const named = pathOfAddress(p);
  if (path.isAbsolute(named)) return path.resolve(named);
  return cwd ? path.resolve(path.join(cwd, named)) : null;
}

const PATH_ARGUMENTS = ['file_path', 'path', 'target_file', 'notebook_path', 'output_file'];
/** The lines of a patch that name a file; one that is moved is known by its new name from then on. */
const PATCHED_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)(?:\r?\n\*\*\* Move to: (.+))?$/gm;
const DELETED_FILE = /^\*\*\* Delete File: (.+)$/gm;

/** The files the lines of a patch name, from the folder it was run in; null without a patch. */
function filesOfPatch(input, line, cwd, local) {
  const patch = [input?.input, input?.patch].find((text) => typeof text === 'string');
  if (!patch) return null;
  // Run through the shell, in a folder of its own
  const base = typeof input.workdir === 'string' ? resolveTarget(local(input.workdir), cwd) || cwd : cwd;
  return [...patch.matchAll(line)].map((m) => resolveTarget(local((m[2] || m[1]).trim()), base)).filter(Boolean);
}

/** Paths a tool call names as its target (never the content it writes). */
export function targetsOf(input, cwd, local = (p) => p) {
  if (!input || typeof input !== 'object') return [];
  // Several files read by one call
  const several = Array.isArray(input.file_paths) ? input.file_paths : [];
  const named = [...PATH_ARGUMENTS.map((key) => input[key]), ...several].map((p) => resolveTarget(local(p), cwd));
  return [...new Set([...named.filter(Boolean), ...(filesOfPatch(input, PATCHED_FILE, cwd, local) || [])])];
}

/** Files a patch only takes away: it wrote nothing in them. */
export function removedBy(input, cwd, local = (p) => p) {
  const files = filesOfPatch(input, DELETED_FILE, cwd, local);
  return files?.length ? new Set(files) : null;
}

/** The arguments of a call as an object; a text that is no JSON (a patch) stands as `input`. */
export function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw) || {};
  } catch {
    return { input: raw };
  }
}
