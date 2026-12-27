import { ASSIGNMENT, isShell, KEYWORDS, nestedScript, readable, simpleCommand, statements } from './commands.js';
import { HARMLESS_AFTER, kindOfCommand } from './kinds.js';
import { tokenize } from './tokens.js';

const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** Git's subcommand and what follows it, with the folders `-C` names before it. */
export function gitCommand(args) {
  const folders = [];
  let at = 0;
  while (at < args.length && args[at].word.startsWith('-')) {
    if (args[at].word === '-C') folders.push(args[at + 1] || null);
    at += VALUE_OPTIONS.has(args[at].word) ? 2 : 1;
  }
  return { folders, name: args[at]?.word, rest: args.slice(at + 1) };
}

/** Git's commands that put other versions of files in place: work done before, not by this command. */
const MOVES = new Set(['merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'reset', 'restore', 'checkout', 'switch', 'stash', 'clone', 'worktree', 'submodule', 'bisect']);
const STASH_READS = new Set(['list', 'show', 'drop', 'clear', 'create', 'store']);
const NEW_BRANCH = { checkout: /^-[bB]$/, switch: /^(-[cC]|--create)$/ };

function movesVersions({ name, rest }) {
  const first = rest[0]?.word;
  if (name === 'stash') return !STASH_READS.has(first);
  if (name === 'worktree') return first === 'add';
  // A new branch from where one stands changes no file
  if (Object.hasOwn(NEW_BRANCH, name || '') && NEW_BRANCH[name].test(first || '')) return rest.length > 2;
  return MOVES.has(name);
}

/** Git commands that change files by what they are given, and not to another version of them. */
const WRITES = new Set(['apply', 'am', 'mv', 'rm', 'clean', 'checkout-index', 'read-tree', 'filter-branch']);

/** Commands that write no file of a project by themselves; what they send elsewhere is looked at apart. */
const WRITES_NOTHING = new Set([
  ...HARMLESS_AFTER, 'gh', 'mkdir', 'false', 'test', '[', '[[', 'grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'export', 'set', 'unset', 'shift',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'jq', 'seq', 'read', 'nl', 'less', 'more', 'stat', 'du', 'df', 'wait', 'break', 'continue', 'return', 'local', 'for', 'fi', 'done', 'esac'
]);
const ELSEWHERE = /^(\/dev\/(null|stdout|stderr)|&?\d|\/tmp\/.*)$/;

/** Tests and checks change no file of the project, unless they are told to put it right. */
const onlyLooks = (cmd) => ['test', 'check'].includes(kindOfCommand(cmd)) && !cmd.args.some((a) => /^(--fix|--write|-w|-u|--update.*)$/.test(a.word));

const MOVES_INSIDE = /(?:\$\(|`)\s*git\s+(?:merge|pull|rebase|cherry-pick|revert|reset|restore|checkout|switch|stash)\b/;
/** A substitution that runs something else than Git or a command that only reads. */
const RUNS_INSIDE = /(?:\$\(|`)\s*(?!\(|(?:git|cat|date|pwd|echo|printf|mktemp|head|tail|ls|wc|grep|basename|dirname|realpath|readlink|jq|sort|seq)\b)/;

const NOTHING = { moves: false, writes: false };
const WRITING = { moves: false, writes: true };

/** What one command does to files: whether Git moves versions in it, and whether it may write. */
function effectOf(cmd) {
  const name = cmd.name.toLowerCase().replace(/\.exe$/, '');
  if (name === 'git') return movesVersions(gitCommand(cmd.args)) ? { moves: true, writes: false } : { moves: false, writes: cmd.args.some((a) => WRITES.has(a.word)) };
  if (name === 'sed') return cmd.args.some((a) => /^(-[a-zA-Z]*i|--in-place)/.test(a.word)) ? WRITING : NOTHING;
  return WRITES_NOTHING.has(name) || onlyLooks(cmd) ? NOTHING : WRITING;
}

/** The same for words whose program cannot be read. */
function effectOfUnread(words) {
  const first = words.find((w) => !KEYWORDS.has(w.word) && !ASSIGNMENT.test(w.word));
  return first && !WRITES_NOTHING.has(first.word) ? WRITING : NOTHING;
}

/**
 * Whether a shell command has Git put other versions of files in place (`git merge`,
 * `git checkout main`), so the files that changed are not told as written by it (AGENTS.md rule
 * 6): `only` when nothing else in it writes a file, `mixed` when something else does or may, null
 * when it does no such thing. Nothing but this leaves; where the command cannot be read, one that
 * names Git is `mixed`.
 */
export function gitPlaces(command, { powershell = false } = {}) {
  const text = String(command || '');
  if (!/\bgit\b/.test(text)) return null;
  const script = readable(command, powershell);
  // In a substitution, which is not read further
  if (!script || MOVES_INSIDE.test(text)) return 'mixed';
  let moved = false;
  let writes = RUNS_INSIDE.test(script);
  const add = (effect) => {
    moved ||= effect.moves;
    writes ||= effect.writes;
  };

  const read = (src, depth) => {
    for (const { words, redirects } of statements(tokenize(src))) {
      add({ moves: false, writes: redirects.some((r) => r.redirect.includes('>') && !ELSEWHERE.test(r.target.word)) });
      const cmd = simpleCommand(words);
      const nested = cmd && isShell(cmd.name) ? nestedScript(cmd.args, depth) : null;
      if (nested?.read) read(nested.text, depth + 1);
      else if (cmd && isShell(cmd.name)) add({ moves: Boolean(nested && /\bgit\b/.test(nested.text)), writes: true });
      else add(cmd ? effectOf(cmd) : effectOfUnread(words));
    }
  };
  read(script, 0);
  if (!moved) return null;
  return writes ? 'mixed' : 'only';
}

/** The same as a yes or no, for Wrapped's results: there every file of such a command is left out. */
export const shellMovesVersions = (command, options) => gitPlaces(command, options) !== null;
