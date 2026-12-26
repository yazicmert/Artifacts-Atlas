import { baseName } from './arguments.js';
import { isShell, nestedScript, readable, simpleCommand, statements } from './commands.js';
import { tokenize } from './tokens.js';

// Whether a shell command runs tests, a build or a check (a linter, a type checker), told by the
// command's own name. For the path of a prompt in the Network view (AGENTS.md rule 6): only the
// labels leave, never the command, and a command that is not known by name gives none.

const byKind = (kinds) => new Map(Object.entries(kinds).flatMap(([kind, tools]) => tools.map((tool) => [tool, kind])));

// Tools whose name alone says it
const TOOLS = byKind({
  test: ['pytest', 'py.test', 'jest', 'vitest', 'mocha', 'ava', 'rspec', 'phpunit', 'pest', 'ctest', 'tox', 'nox', 'bats', 'nextest', 'xctest', 'karma', 'gotestsum'],
  build: ['webpack', 'rollup', 'esbuild', 'tsup', 'ninja', 'msbuild'],
  check: ['eslint', 'mypy', 'pyright', 'flake8', 'pylint', 'golangci-lint', 'shellcheck', 'swiftlint', 'stylelint', 'rubocop', 'clippy-driver', 'vue-tsc', 'phpstan', 'actionlint', 'hadolint']
});
const SUBCOMMANDS = {
  cargo: { test: ['test', 't', 'nextest'], build: ['build', 'b'], check: ['check', 'c', 'clippy'] },
  go: { test: ['test'], build: ['build', 'install'], check: ['vet'] },
  swift: { test: ['test'], build: ['build'] },
  dotnet: { test: ['test'], build: ['build', 'publish'] },
  deno: { test: ['test'], build: ['compile'], check: ['check', 'lint'] },
  flutter: { test: ['test'], build: ['build'], check: ['analyze'] },
  dart: { test: ['test'], build: ['compile'], check: ['analyze'] },
  mvn: { test: ['test', 'verify'], build: ['package', 'compile', 'install'] },
  gradle: { test: ['test', 'check'], build: ['build', 'assemble'] },
  make: { test: ['test', 'tests', 'check'], build: ['build', 'all'], check: ['lint'] },
  just: { test: ['test'], build: ['build'], check: ['check', 'lint'] },
  rake: { test: ['test', 'spec'], build: ['build'] },
  rails: { test: ['test'] },
  playwright: { test: ['test'] },
  cypress: { test: ['run'] },
  vite: { build: ['build'] },
  next: { build: ['build'], check: ['lint'] },
  astro: { build: ['build'], check: ['check'] },
  docker: { build: ['build'] },
  ruff: { check: ['check'] },
  biome: { check: ['check', 'lint', 'ci'] },
  mix: { test: ['test'], build: ['compile'] },
  zig: { test: ['test'], build: ['build'] }
};
const KINDS_BY_SUBCOMMAND = new Map(Object.entries(SUBCOMMANDS).map(([tool, kinds]) => [tool, byKind(kinds)]));
const SAME_TOOL = { gradlew: 'gradle', mvnw: 'mvn', gmake: 'make' };
/** The subcommand comes first, except for tools that take several goals. */
const SEVERAL_GOALS = new Set(['mvn', 'gradle', 'make']);

/** A package's own script, by the first part of its name (`test:unit`, `build-docs`). */
const SCRIPTS = byKind({ test: ['test', 'tests', 'e2e'], build: ['build', 'compile', 'bundle'], check: ['lint', 'typecheck', 'check'] });
const scriptKind = (name) => SCRIPTS.get(String(name).toLowerCase().split(/[:_.-]/)[0]) || null;

const PYTHON = /^(python|python3|python3\.\d+|python2|py|pypy3?)$/;
const RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'uvx']);
const ENVIRONMENTS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'bundle', 'rye']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Commands that run one that runs one …: more than anyone writes. */
const MAX_INNER = 8;

const isOption = (word) => word.startsWith('-');
const has = (words, ...options) => options.some((option) => words.includes(option));

/** Tools whose options say what they do. */
const BY_OPTIONS = {
  node: (words) => (has(words, '--test') ? 'test' : has(words, '--check', '-c') ? 'check' : null),
  tsc: (words) => (has(words, '--noEmit') ? 'check' : 'build'),
  prettier: (words) => (has(words, '--check', '-c') ? 'check' : null),
  cmake: (words) => (has(words, '--build') ? 'build' : null),
  xcodebuild: (words) => {
    if (has(words, 'test', 'test-without-building')) return 'test';
    return words.length && !words.some((w) => /^-(list|version|show)/.test(w)) ? 'build' : null;
  }
};

/** What a command given as words does: `'test'`, `'build'`, `'check'` or null. */
function kindOf(program, words, inner = 0) {
  if (has(words, '--help', '--version') || inner > MAX_INNER) return null;
  const tool = program.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  const [sub, second] = words.filter((w) => !isOption(w));
  // The command another one runs: `npx jest`, `uv run pytest`, `python -m pytest`
  const kindOfInner = (rest) => {
    const at = rest.findIndex((w) => !isOption(w));
    return at === -1 ? null : kindOf(baseName(rest[at]) || '', rest.slice(at + 1), inner + 1);
  };
  const afterSub = () => words.slice(words.indexOf(sub) + 1);

  if (RUNNERS.has(tool)) return kindOfInner(words);
  if (ENVIRONMENTS.has(tool)) return sub === 'run' || sub === 'exec' ? kindOfInner(afterSub()) : null;
  if (PACKAGE_MANAGERS.has(tool)) {
    if (['exec', 'dlx', 'x'].includes(sub) && tool !== 'yarn') return kindOfInner(afterSub());
    if (sub === 'run' || sub === 'run-script') return second ? scriptKind(second) : null;
    if (sub === 'test' || (sub === 't' && tool === 'npm')) return 'test';
    // Only `yarn build` and the like run a script without `run`
    if (!sub || tool === 'npm') return null;
    return scriptKind(sub) || (tool === 'yarn' ? kindOfInner(words) : null);
  }
  if (PYTHON.test(tool)) {
    const module = words.indexOf('-m') === -1 ? [] : words.slice(words.indexOf('-m') + 1);
    if (module[0] === 'unittest') return 'test';
    return module[0] === 'build' ? 'build' : kindOfInner(module);
  }
  if (Object.hasOwn(BY_OPTIONS, tool)) return BY_OPTIONS[tool](words);
  return TOOLS.get(tool) || subcommandKind(SAME_TOOL[tool] || tool, words.filter((w) => !isOption(w)));
}

function subcommandKind(tool, goals) {
  const kinds = KINDS_BY_SUBCOMMAND.get(tool);
  if (!kinds) return null;
  if (tool === 'make' && goals.length === 0) return 'build';
  const known = SEVERAL_GOALS.has(tool) ? goals.find((goal) => kinds.has(goal)) : goals[0];
  return kinds.get(known) || null;
}

export const kindOfCommand = ({ name, args }) => kindOf(name, args.filter((a) => a.safe).map((a) => a.word));

/** What follows a run with `&&` and hardly ever ends with an error of its own. */
export const HARMLESS_AFTER = new Set(['echo', 'printf', 'true', ':', 'cd', 'pwd', 'date', 'cat', 'head', 'tail', 'ls', 'exit', 'wc', 'sleep']);

/**
 * Whether the way a command ended says how one of its parts ended, from what comes after it:
 * `npm test | tail`, `npm test; echo done` and `npm test || true` end like the part after it.
 */
function toldByTheEnd(tokens, from, { stops, pipes }) {
  const rest = tokens.slice(from).filter((t) => !t.redirect);
  while (rest.length && (rest.at(-1).op === ';' || rest.at(-1).op === '\n')) rest.pop();
  let skipped = false;
  let open = 0;
  for (const { op } of rest) {
    if (!op) continue;
    if (op === '(') open += 1;
    else if (op === ')') open = Math.max(0, open - 1);
    else if (open) continue;
    // What an `&&` leaves out after an error does not change how it ends
    else if (op === '&&') skipped = true;
    else if (op === '|') {
      if (!skipped && !pipes) return false;
    } else return (op === ';' || op === '\n') && stops && !skipped;
  }
  return true;
}

/** Whether an error of the command can be of what ran after a part: `npm test && git push`. */
function moreCanFail(tokens, from) {
  const next = tokens.findIndex((t, i) => i >= from && t.op === '&&');
  return next !== -1 && tokens.some((t, i) => i >= next && t.op && tokens[i + 1]?.word !== undefined && !HARMLESS_AFTER.has(baseName(tokens[i + 1].word)));
}

/** What `set -e` and `set -o pipefail` change for what comes after them. */
function readSet(args, set) {
  if (args.some((a) => /^-[a-z]*e/.test(a.word) || a.word === 'errexit')) set.stops = true;
  if (args.some((a) => a.word === 'pipefail')) set.pipes = true;
}

/**
 * The kinds of runs in a command, in its order and each once, with those whose outcome the
 * command's own does not tell, as `untold`: an error of theirs would not be in the record, and an
 * error of the command need not be theirs. For those in `unclear` only the latter holds.
 * @returns {{kinds: string[], untold: string[], unclear: string[]}}
 */
export function shellCommandRuns(command, { powershell = false } = {}) {
  const kinds = new Set();
  const untold = new Set();
  const unclear = new Set();

  const read = (src, depth, told, clear) => {
    const tokens = tokenize(src);
    const set = { stops: false, pipes: false };
    for (const { words, at } of statements(tokens)) {
      const cmd = simpleCommand(words);
      if (!cmd) continue;
      if (cmd.name === 'set') readSet(cmd.args, set);
      const isTold = () => told && words[0].word !== '!' && toldByTheEnd(tokens, at, set);
      const isClear = () => clear && !moreCanFail(tokens, at);
      const nested = isShell(cmd.name) ? nestedScript(cmd.args, depth) : null;
      if (nested?.read) read(nested.text, depth + 1, isTold(), isClear());
      const kind = kindOfCommand(cmd);
      if (!kind) continue;
      kinds.add(kind);
      if (!isTold()) untold.add(kind);
      else if (!isClear()) unclear.add(kind);
    }
  };

  const script = readable(command, powershell);
  if (script) read(script, 0, true, true);
  return { kinds: [...kinds], untold: [...untold], unclear: [...unclear] };
}

export const shellCommandKinds = (command, options) => shellCommandRuns(command, options).kinds;
