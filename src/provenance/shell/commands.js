import path from 'node:path';
import { baseName, isUrl } from './arguments.js';
import { plainPowerShell, windowsPathOf } from './windows.js';
import { tokenize } from './tokens.js';

// A script as the simple commands it runs, one after another. Every question asked of a command
// (what it writes, what it reads, whether it tests, whether Git put files in place) goes over
// these; only the answers leave src/provenance/shell/, never the text.

const MAX_COMMAND_CHARS = 1_000_000;
const MAX_NESTING = 3;

/** The script to read, or null when it is empty, too long or only PowerShell understands it. */
export function readable(command, powershell) {
  if (typeof command !== 'string' || command.length === 0 || command.length > MAX_COMMAND_CHARS) return null;
  return powershell ? plainPowerShell(command) : command;
}

/**
 * The statements between a script's operators: their words, their redirections with the word
 * each names, the operator that ends them (`by`) and its place among the tokens (`at`).
 */
export function* statements(tokens) {
  let words = [];
  let redirects = [];
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at];
    if (token.op) {
      yield { words, redirects, by: token.op, at };
      words = [];
      redirects = [];
    } else if (token.word !== undefined) words.push(token);
    else if (token.redirect !== 'heredoc' && tokens[at + 1]?.word !== undefined) {
      redirects.push({ redirect: token.redirect, target: tokens[at + 1] });
      at += 1;
    }
  }
  yield { words, redirects, by: null, at: tokens.length };
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
export const isShell = (name) => SHELLS.has(name);

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
export const KEYWORDS = new Set(['then', 'else', 'do', '!', '{', '}', 'if', 'elif', 'while', 'until', 'time', 'coproc']);
const WRAPPERS = new Set(['sudo', 'nohup', 'exec', 'command', 'builtin', 'stdbuf', 'caffeinate', 'unbuffer']);

/**
 * How many words at `k` only stand in front of the program: an assignment (`CI=1 npm ci`), a
 * keyword or a wrapper. Null for a wrapper with options of its own (`sudo -u someone`), which
 * is not read further.
 */
function inFront(words, k) {
  const { word, quoted } = words[k];
  const next = words[k + 1]?.word || '';
  if (KEYWORDS.has(word) || (ASSIGNMENT.test(word) && !quoted)) return 1;
  if (word === 'nice') return next === '-n' ? 3 : /^-\d+$/.test(next) ? 2 : 1;
  if (word === 'env') {
    let end = k + 1;
    while (end < words.length && (ASSIGNMENT.test(words[end].word) || words[end].word === '-i')) end += 1;
    return words[end]?.word.startsWith('-') ? null : end - k;
  }
  if (word !== 'timeout' && !WRAPPERS.has(word)) return 0;
  if (next.startsWith('-')) return null;
  return word === 'timeout' ? 2 : 1;
}

/** The program and arguments of one statement, or null when they cannot be read safely. */
export function simpleCommand(words) {
  let k = 0;
  while (k < words.length) {
    const skipped = inFront(words, k);
    if (skipped === null) return null;
    if (skipped === 0) break;
    k += skipped;
  }
  const program = words[k];
  if (!program || !program.safe) return null;
  return { name: baseName(program.word) || '', args: words.slice(k + 1) };
}

/**
 * The script of `bash -c '...'` / `sh -lc '...'`, or null without one. `first` says that nothing
 * but options came before it, `read` that it can be read.
 */
export function nestedScript(args, depth) {
  const at = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a.word));
  const script = at === -1 ? undefined : args[at + 1];
  if (!script) return null;
  return { text: script.word, first: args.slice(0, at).every((a) => a.word.startsWith('-')), read: script.safe && depth < MAX_NESTING };
}

/** The folder a script is in while it runs, and the paths its words name from there. */
class Place {
  constructor(cwd, home) {
    this.cwd = cwd;
    this.home = home;
  }

  resolve(word, base = this.cwd) {
    if (!word || !word.safe || !word.word || isUrl(word.word)) return null;
    const named = windowsPathOf(word.word);
    if (!named) return null;
    if (path.isAbsolute(named)) return path.resolve(named);
    return base ? path.resolve(base, named) : null;
  }

  /** `cd`, `pushd` and `popd`; false for any other command. */
  follow({ name, args }) {
    if (name === 'popd') {
      this.cwd = null;
      return true;
    }
    if (name !== 'cd' && name !== 'pushd') return false;
    const target = args.find((a) => !a.word.startsWith('-') || a.word === '-');
    this.cwd = !target || target.word === '-' ? this.home : this.resolve(target);
    return true;
  }
}

const absolute = (folder) => (typeof folder === 'string' && path.isAbsolute(folder) ? path.resolve(folder) : null);

/**
 * Goes through a script with the folder each command runs in, into subshells and `bash -c` as
 * well: `onRedirect(redirect, place)` and `onCommand(command, place)`.
 */
export function walkScript(command, cwd, { homeDir = null, powershell = false }, { onRedirect, onCommand }) {
  const script = readable(command, powershell);
  const home = absolute(homeDir);

  const walk = (src, folder, depth) => {
    const place = new Place(folder, home);
    const outer = [];
    const run = (cmd) => {
      if (place.follow(cmd)) return;
      const nested = isShell(cmd.name) ? nestedScript(cmd.args, depth) : null;
      if (nested?.first && nested.read) walk(nested.text, place.cwd, depth + 1);
      else onCommand(cmd, place);
    };
    for (const { words, redirects, by } of statements(tokenize(src, home))) {
      for (const redirect of redirects) onRedirect(redirect, place);
      const cmd = simpleCommand(words);
      if (cmd) run(cmd);
      if (by === '(') outer.push(place.cwd);
      else if (by === ')' && outer.length) place.cwd = outer.pop();
    }
  };

  if (script) walk(script, absolute(cwd), 0);
}
