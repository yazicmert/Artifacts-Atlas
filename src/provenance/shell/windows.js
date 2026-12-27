import path from 'node:path';

/**
 * On Windows a Bash tool runs in Git Bash, which calls a drive's folder `/c/Users/...`: the path
 * as Windows has it. Null for one of Git Bash's own folders (`/tmp`, `/usr`), which is not known.
 */
export function windowsPathOf(word, sep = path.sep) {
  if (sep !== '\\' || !word.startsWith('/') || word.startsWith('//')) return word;
  const drive = /^\/([A-Za-z])(?=\/|$)/.exec(word);
  return drive ? `${drive[1].toUpperCase()}:/${word.slice(3)}` : null;
}

// What PowerShell reads another way than this parser: its escape, blocks, expressions, lists,
// here-strings, a destination named out of order, and a change of folder by a name of its own
const POWERSHELL_ONLY = /[`{}(),]|@['"]|\s-dest|(?:^|[\s;&|])(?:(?:set|push|pop)-location|sl)(?=[\s;]|$)/i;

/**
 * A PowerShell command as this parser reads commands, or null when it holds something only
 * PowerShell understands: the whole command is then left out rather than read wrongly. In
 * PowerShell a backslash is only a backslash.
 */
export function plainPowerShell(command) {
  if (POWERSHELL_ONLY.test(command)) return null;
  // (?=[gt]) first, so a long run of spaces or empty lines is not looked through at every place
  return command.replace(/\\/g, '/').replace(/(?=[gt])(?<=(?:^|[;&|\n])[^\S\n]*)(?:get-content|gc|type)(?=\s)/gi, 'cat');
}

/**
 * Whether a tool's commands are PowerShell: Claude Code has a tool of that name, and on Windows
 * the other apps' shell tools use it, while Claude Code's Bash is Git Bash.
 */
export function isPowerShellTool(name, sep = path.sep) {
  const tool = String(name || '').toLowerCase();
  return tool === 'powershell' || (sep === '\\' && tool !== 'bash');
}
