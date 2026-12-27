import { walkScript } from './commands.js';

// The files a shell command clearly reads: named as an argument of `cat`, `head`, `tail`, `sed`,
// `grep`, … or as `< file`. As conservative as outputs.js: no variable, glob or substitution, and
// a relative path only when the folder is known. Only the paths leave (AGENTS.md rule 6). A path
// here is what the command names, not proof that the file was there.

const MARKDOWN_PATH = /\.(md|mdx|mdc|markdown)$/i;
const FILE_WITH_ENDING = /^[^=:]*[^/\\=:]\.[A-Za-z][A-Za-z0-9]{0,9}$|^[A-Za-z]:[^=:]*\.[A-Za-z][A-Za-z0-9]{0,9}$/;

const PLAIN_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'nl', 'wc', 'view']);
// The first positional of these is a script or pattern, unless one of these options gave it
const PATTERN_READERS = {
  sed: ['-e', '--expression', '-f', '--file'],
  awk: ['-f', '--file'],
  gawk: ['-f', '--file'],
  grep: ['-e', '--regexp', '-f', '--file'],
  egrep: ['-e', '--regexp', '-f', '--file'],
  fgrep: ['-e', '--regexp', '-f', '--file'],
  rg: ['-e', '--regexp', '-f', '--file']
};
const PATTERN_OPTION = /^(?:-e|--expression|--regexp)$/;
const NUMBER_OPTION = /^(?:-[A-Za-z]*[ABCm]|--(?:after-|before-)?context|--max-count)$/;

/**
 * The Markdown files (`.md`, `.mdx`, `.mdc`, `.markdown`) a shell command clearly reads. For
 * Wrapped only, to see which instructions and skills a session looked at (AGENTS.md rule 6).
 *
 * @param {string} command
 * @param {string|null} cwd
 * @param {{homeDir?: string|null, powershell?: boolean}} options
 * @returns {string[]}
 */
export const shellMarkdownReads = (command, cwd, options = {}) => shellReads(command, cwd, options, MARKDOWN_PATH);

/**
 * Every file a shell command clearly reads, by the same rules: only names with an ending that
 * starts with a letter, so a number or a pattern is not taken for a file. For the network of
 * prompts and files (prompt-network.js) only: what a command names is likely, not recorded.
 */
export const shellFileReads = (command, cwd, options = {}) => shellReads(command, cwd, options, FILE_WITH_ENDING);

function shellReads(command, cwd, options, wanted) {
  const found = new Set();
  const add = (word, place) => {
    if (!word.safe || word.word.startsWith('-') || /[*?[\]{}]/.test(word.word) || !wanted.test(word.word)) return;
    const file = place.resolve(word);
    if (file) found.add(file);
  };
  walkScript(command, cwd, options, {
    onRedirect: ({ redirect, target }, place) => {
      if (redirect === '<') add(target, place);
    },
    onCommand: (cmd, place) => {
      for (const word of filesNamed(cmd)) add(word, place);
    }
  });
  return [...found];
}

/** The words of a reading command that may name a file: no option, pattern, script or number. */
function filesNamed({ name, args }) {
  if (PLAIN_READERS.has(name)) return withoutOptions(args, () => false);
  if (!Object.hasOwn(PATTERN_READERS, name)) return [];
  const counts = /grep$|^rg$/.test(name);
  const named = withoutOptions(args, (option) => PATTERN_OPTION.test(option) || (counts && NUMBER_OPTION.test(option)));
  return args.some((a) => givesPattern(a.word, PATTERN_READERS[name])) ? named : named.slice(1);
}

const givesPattern = (word, options) =>
  options.some((o) => (o.startsWith('--') ? word === o || word.startsWith(`${o}=`) : word.startsWith(o)));

function withoutOptions(args, takesValue) {
  const end = args.findIndex((a) => a.word === '--');
  const named = [];
  let isValue = false;
  for (const a of end === -1 ? args : args.slice(0, end)) {
    if (a.word.startsWith('-')) isValue = takesValue(a.word);
    else if (isValue) isValue = false;
    else named.push(a);
  }
  return end === -1 ? named : named.concat(args.slice(end + 1));
}
