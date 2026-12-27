import path from 'node:path';
import { isShell } from './commands.js';
import { isPowerShellTool } from './windows.js';

export const CODEX_SHELL_TOOLS = new Set(['shell', 'shell_command', 'exec_command', 'container.exec', 'local_shell']);

const shellQuote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
const APPLY_PATCH = /^apply_?patch$/;

/** What a Codex shell call was given, text or a list of words, and the folder it ran in. */
function callOf(payload, args) {
  const action = payload?.action;
  return {
    given: args?.command ?? args?.cmd ?? action?.command ?? null,
    workdir: [args?.workdir, args?.working_directory, args?.cwd, action?.working_directory].find((v) => typeof v === 'string') || null
  };
}

/** The script of a list of words: what follows `-c`, or else the list quoted word by word. */
function scriptOfList(words) {
  const program = path.basename(words[0]);
  if (APPLY_PATCH.test(program)) return null;
  if (isShell(program) && /^-\w*c$/.test(words[1] || '') && words[2] !== undefined) return { script: words[2], powershell: false };
  if (!/^(?:powershell|pwsh)(?:\.exe)?$/i.test(program.split('\\').pop())) return { script: words.map(shellQuote).join(' '), powershell: false };
  // The script is what follows -Command, the last option
  const at = words.findIndex((v) => /^-c(?:ommand)?$/i.test(v));
  return at !== -1 && at === words.length - 2 ? { script: words[at + 1], powershell: true } : null;
}

/**
 * The command a Codex shell call runs, as one shell string, with the folder it ran in.
 * `powershell` says which shell it is for, by the list's program or else as Codex does on this
 * system. Read only to derive paths (outputs here, Markdown files read in Wrapped); never kept.
 */
export function codexShellCommand(payload, args) {
  const { given, workdir } = callOf(payload, args);
  let found = null;
  if (typeof given === 'string') found = { script: given, powershell: isPowerShellTool('codex') };
  else if (Array.isArray(given) && given.length > 0 && given.every((v) => typeof v === 'string')) found = scriptOfList(given);
  return found?.script ? { ...found, workdir } : null;
}

const isPatch = (text) => typeof text === 'string' && /^\s*\*\*\* Begin Patch\r?\n/.test(text) && /\n\*\*\* End Patch\s*$/.test(text);

/**
 * The patch of a Codex shell call that does nothing but apply one, as its older models write it:
 * `["apply_patch", "*** Begin Patch…"]`, or `apply_patch <<'EOF'` in a shell, in a folder it may
 * name first (`cd app && …`). Null for any other command, also one that goes on after the patch.
 */
export function codexShellPatch(payload, args) {
  const { given, workdir } = callOf(payload, args);
  if (Array.isArray(given) && given.length === 2 && APPLY_PATCH.test(path.basename(String(given[0])))) {
    return isPatch(given[1]) ? { patch: given[1].trim(), workdir } : null;
  }
  const script = codexShellCommand(payload, args)?.script;
  if (!script?.includes('*** Begin Patch')) return null;
  const lines = script.trim().split(/\r?\n/);
  const start = /^(?:cd ([^\s'"$`*?;&|<>()]+) && )?apply_?patch <<-?\s?['"]?(\w+)['"]?$/.exec(lines[0].trim());
  if (!start || lines.at(-1) !== start[2]) return null;
  const folder = start[1];
  const patch = lines.slice(1, -1).join('\n');
  if (!isPatch(patch) || folder?.startsWith('~')) return null;
  return { patch: patch.trim(), workdir: folder && workdir && !path.isAbsolute(folder) ? path.join(workdir, folder) : folder || workdir };
}
