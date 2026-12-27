import path from 'node:path';
import { baseName, isRemote, isUrl, opts, parseArgs, repoNameFromUrl, singleDashValue } from './arguments.js';
import { walkScript } from './commands.js';
import { gitCommand } from './git.js';

/**
 * The files and folders a shell command clearly creates or writes, read from the command's
 * text alone. Conservative by design (AGENTS.md rule 3): a path is returned only when the
 * command names it literally. A path with a variable, a glob, a brace list or a command
 * substitution in it is left out rather than guessed, and so is a relative path when the
 * folder the command ran in is not known.
 *
 * Each output is { path, tree }:
 *   tree false  the path itself is the output (a file written by `>`, `tee`, `curl -o`)
 *   tree true   a folder the command made: what is inside it counts as made by it too
 *               (`mkdir`, `git clone`, `npm install` -> node_modules, `cargo build` -> target)
 *
 * Never returned: a filesystem or drive root, the folder the command ran in or one above it,
 * the home folder or one above it, `/dev/...`, and any path `isProtected` refuses.
 *
 * @param {string} command  the command text, as a shell would read it
 * @param {string|null} cwd the folder it ran in (absolute), or null when unknown
 * @param {{homeDir?: string|null, isProtected?: (p: string) => boolean, powershell?: boolean}} options
 * @returns {{path: string, tree: boolean}[]}
 */
export function shellOutputs(command, cwd, { homeDir = null, isProtected = null, powershell = false } = {}) {
  const found = new Outputs(isProtected);
  walkScript(command, cwd, { homeDir, powershell }, {
    onRedirect: ({ redirect, target }, place) => {
      if (WRITES.has(redirect) && !(redirect === '>&' && /^(\d+|-)$/.test(target.word))) found.at(place).file(target);
    },
    onCommand: ({ name, args }, place) => {
      const outputsOf = PYTHON.test(name) ? pythonOutputs : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
      outputsOf?.(args, found.at(place));
    }
  });
  return [...found.byPath.values()];
}

/** The paths alone (see shellOutputs). */
export const shellOutputPaths = (command, cwd, options = {}) => shellOutputs(command, cwd, options).map((o) => o.path);

/* ------------------------------------------------------- what counts as one */

const WRITES = new Set(['>', '>>', '>|', '&>', '&>>', '>&']);
const NO_FILE = /^(?:-?|\/dev(?:\/.*)?|nul|con)$/is;

const isInsideOrSame = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

class Outputs {
  constructor(isProtected) {
    this.isProtected = isProtected;
    this.byPath = new Map();
  }

  /** What a command says it makes, from the folder it runs in or from `base`. */
  at(place) {
    return {
      cwd: place.cwd,
      folderOf: (word) => (word ? place.resolve(word) : place.cwd),
      resolve: (word, base) => place.resolve(word, base),
      file: (word, base) => this.add(place, word, false, base),
      folder: (word, base) => this.add(place, word, true, base),
      /** A folder the tool itself names, `node_modules` or `.build`. */
      ownFolder: (word, base = place.cwd) => base && this.add(place, { word, safe: true }, true, base)
    };
  }

  add(place, word, tree, base = place.cwd) {
    if (!word || !word.safe || NO_FILE.test(word.word) || isUrl(word.word)) return;
    const resolved = place.resolve(word, base);
    if (!resolved || path.parse(resolved).root === resolved) return;
    // Never the folder the command ran in or above it, the home folder or above it
    if ([place.cwd, base, place.home].some((folder) => folder && isInsideOrSame(folder, resolved))) return;
    if (this.isProtected && this.isProtected(resolved)) return;
    this.byPath.set(resolved, { path: resolved, tree: tree || Boolean(this.byPath.get(resolved)?.tree) });
  }
}

/* ------------------------------------------------- copying and making files */

const COPY_OPTIONS = opts('-t', '--target-directory', '-S', '--suffix', '-m', '--mode', '-o', '--owner', '-g', '--group');
const RSYNC_OPTIONS = opts(
  '-e', '--rsh', '--exclude', '--include', '-f', '--filter', '--exclude-from', '--include-from', '--files-from', '--partial-dir', '-T', '--temp-dir', '--backup-dir', '--suffix', '--chmod',
  '--log-file', '--rsync-path', '--link-dest', '--compare-dest', '--copy-dest', '-B', '--block-size', '--timeout', '--port', '--bwlimit', '--max-size', '--min-size', '--out-format',
  '--password-file', '-M', '--remote-option'
);

/** When the destination is a folder, each source lands inside it under its own name. */
function landInside(sources, dest, out) {
  for (const source of sources) {
    const name = source.safe ? baseName(source.word) : null;
    if (name) out.folder({ ...dest, word: path.join(dest.word, name) });
  }
}

function copyOutputs(args, out) {
  const p = parseArgs(args, COPY_OPTIONS);
  const target = p.value('-t', '--target-directory');
  if (!target && p.positionals.length < 2) return;
  const dest = target || p.positionals.at(-1);
  if (!dest.safe) return;
  if (!target) out.file(dest);
  if (!p.has('-T', '--no-target-directory')) landInside(target ? p.positionals : p.positionals.slice(0, -1), dest, out);
}

function installOutputs(args, out) {
  if (!args.some((a) => a.word === '-d' || a.word === '--directory')) copyOutputs(args, out);
  else for (const a of parseArgs(args, COPY_OPTIONS).positionals) out.folder(a);
}

function rsyncOutputs(args, out) {
  const { positionals } = parseArgs(args, RSYNC_OPTIONS);
  const dest = positionals.at(-1);
  if (positionals.length < 2 || !dest.safe || isRemote(dest.word)) return;
  out.file(dest);
  // `src/` copies what is inside src, so nothing lands under its own name
  landInside(positionals.slice(0, -1).filter((source) => !/[\\/]$/.test(source.word) && !isRemote(source.word)), dest, out);
}

/** Every file, or every folder, a command names. */
const namedFiles = (valued) => (args, out) => parseArgs(args, valued).positionals.forEach((a) => out.file(a));
const namedFolders = (valued) => (args, out) => parseArgs(args, valued).positionals.forEach((a) => out.folder(a));

/* --------------------------------------------------------------------- git */

const CLONE_OPTIONS = opts(
  '-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '--separate-git-dir', '-j', '--jobs', '-u', '--upload-pack', '--shallow-since',
  '--shallow-exclude', '--filter', '--template', '--server-option', '--bundle-uri', '--revision'
);

function gitOutputs(args, out) {
  const { folders, name, rest } = gitCommand(args);
  const base = folders.reduce((from, folder) => out.resolve(folder, from), out.cwd);
  if (name === 'clone') cloneOutputs(parseArgs(rest, CLONE_OPTIONS), base, out);
  else if (name === 'worktree' && rest[0]?.word === 'add') out.folder(parseArgs(rest.slice(1), opts('-b', '-B', '--reason')).positionals[0], base);
}

function cloneOutputs(p, base, out) {
  const [url, dir] = p.positionals;
  const repo = url?.safe ? repoNameFromUrl(url.word) : null;
  if (dir) out.folder(dir, base);
  else if (repo) out.ownFolder(p.has('--bare', '--mirror') ? `${repo}.git` : repo, base);
}

/* ---------------------------------------------------------------- packages */

const CREATE_PACKAGE = /^(@[^/]+\/)?create-[\w.-]+(@[^/]*)?$/;
const CREATE_INITIALIZER = /^(@[^/]+\/)?[\w.-]+(@[^/]*)?$/;
const MANAGERS = {
  npm: {
    installs: ['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'ci', 'clean-install', 'install-clean', 'ic', 'it', 'install-test', 'cit'],
    valued: opts('--prefix', '--registry', '--cache', '--userconfig', '--loglevel', '-w', '--workspace', '--tag', '--omit', '--include', '--save-prefix'),
    creates: ['create', 'init']
  },
  pnpm: { installs: ['install', 'i', 'add', 'ci'], valued: opts('-C', '--dir', '--filter', '-F', '--registry', '--store-dir', '--reporter', '--config'), creates: ['create', 'init'] },
  // `yarn` alone installs
  yarn: { installs: ['install', 'add', undefined], valued: opts('--cwd', '--registry', '--modules-folder', '--cache-folder', '--mutex'), creates: ['create', 'init'] },
  bun: { installs: ['install', 'i', 'add', 'a'], valued: opts('--cwd', '--registry', '--cache-dir', '-c', '--config', '--backend'), creates: ['create'] }
};

const managerOutputs = ({ installs, valued, creates }) => (args, out) => {
  const p = parseArgs(args, valued);
  const [command, initializer] = p.positionals;
  const sub = command?.word;
  if (sub === 'global' || p.has('-g', '--global') || p.options.some((o) => o.name === '--location' && o.value?.word === 'global')) return;
  const base = out.folderOf(p.value('--prefix', '-C', '--dir', '--cwd'));
  if (installs.includes(sub)) out.ownFolder('node_modules', base);
  else if (creates.includes(sub)) {
    // The folder is the word right after the initializer (`npm create vite@latest my-app`)
    const dir = initializer && args[args.indexOf(initializer) + 1];
    if (dir && initializer.safe && CREATE_INITIALIZER.test(initializer.word) && !dir.word.startsWith('-')) out.folder(dir, base);
  } else if (['exec', 'dlx', 'x'].includes(sub)) packageOutputs(args.slice(args.indexOf(command) + 1), out);
};

/**
 * `npx create-vite my-app`, `npx tsc --outDir dist`. The arguments are read as written: the
 * folder of a create- package is the word right after it, or nothing.
 */
function packageOutputs(args, out) {
  let at = 0;
  while (at < args.length && args[at].word.startsWith('-')) {
    if (args[at].word === '-c' || args[at].word === '--call') return;
    at += args[at].word === '-p' || args[at].word === '--package' ? 2 : 1;
  }
  const [pkg, ...rest] = args.slice(at);
  if (!pkg?.safe) return;
  if (CREATE_PACKAGE.test(pkg.word)) {
    if (rest[0] && !rest[0].word.startsWith('-')) out.folder(rest[0]);
  } else if (/^(tsc|typescript)(@[^/@]*)?$/.test(pkg.word)) tscOutputs(rest, out);
}

/* ------------------------------------------------------------------ Python */

const PYTHON = /^(python|python3|python3\.\d+|python2|py|pypy3?)$/;
const PIP_OPTIONS = opts(
  '-t', '--target', '-r', '--requirement', '-c', '--constraint', '-i', '--index-url', '--extra-index-url', '-e', '--editable', '--prefix', '--root', '--python', '--cache-dir', '-f', '--find-links'
);
const UV_OPTIONS = opts('-p', '--python', '--prompt', '--index-url', '--extra-index-url', '-i', '--directory', '--project', '--cache-dir', '-t', '--target', '--seed');

function pipOutputs(args, out) {
  const p = parseArgs(args, PIP_OPTIONS);
  if (p.positionals[0]?.word === 'install') p.values('-t', '--target').forEach((dir) => out.folder(dir));
}

function pythonOutputs(args, out) {
  const at = args.findIndex((a) => a.word === '-m');
  const module = at === -1 ? null : args[at + 1]?.word;
  if (module === 'venv' || module === 'virtualenv') namedFolders(opts('--prompt', '-p', '--python'))(args.slice(at + 2), out);
  else if (module === 'pip') pipOutputs(args.slice(at + 2), out);
}

function uvOutputs(args, out) {
  const p = parseArgs(args, UV_OPTIONS);
  const [sub, second] = p.positionals;
  const base = out.folderOf(p.value('--directory', '--project'));
  if (sub?.word === 'venv' && second) out.folder(second, base);
  else if (sub?.word === 'venv' || sub?.word === 'sync') out.ownFolder('.venv', base);
  else if (sub?.word === 'pip' && second?.word === 'install') p.values('-t', '--target').forEach((dir) => out.folder(dir, base));
}

/* ------------------------------------------------------------------ builds */

const SWIFT_OPTIONS = opts('--package-path', '--build-path', '--scratch-path', '-c', '--configuration', '--product', '--target', '--filter', '-j', '--jobs', '--triple', '--sdk', '--swift-sdk');
const CARGO_OPTIONS = opts('--target-dir', '--manifest-path', '-p', '--package', '--bin', '--example', '--test', '--bench', '--features', '-F', '-j', '--jobs', '--target', '--profile', '-Z', '--config', '--color');
const CARGO_BUILDS = new Set(['build', 'b', 'test', 't', 'run', 'r', 'check', 'c', 'doc', 'd', 'bench', 'clippy']);

function xcodebuildOutputs(args, out) {
  out.folder(singleDashValue(args, '-derivedDataPath'));
}

function swiftOutputs(args, out) {
  const p = parseArgs(args, SWIFT_OPTIONS);
  if (!['build', 'test', 'run'].includes(p.positionals[0]?.word)) return;
  const named = p.value('--build-path', '--scratch-path');
  if (named) out.folder(named);
  else out.ownFolder('.build', out.folderOf(p.value('--package-path')));
}

function cargoOutputs(args, out) {
  const p = parseArgs(args, CARGO_OPTIONS);
  if (!CARGO_BUILDS.has(p.positionals[0]?.word)) return;
  const named = p.value('--target-dir');
  const manifest = p.value('--manifest-path');
  const project = out.folderOf(manifest);
  if (named) out.folder(named);
  else out.ownFolder('target', manifest && project ? path.dirname(project) : project);
}

function goOutputs(args, out) {
  const named = args[0]?.word === 'build' ? singleDashValue(args.slice(1), '-o', '--o') : null;
  if (named && /[\\/]$/.test(named.word)) out.folder(named);
  else out.file(named);
}

function tscOutputs(args, out) {
  out.folder(singleDashValue(args, '--outDir', '--outdir'));
  out.folder(singleDashValue(args, '--declarationDir', '--declarationdir'));
  out.file(singleDashValue(args, '--outFile', '--outfile'));
}

/* ------------------------------------------------- archives and downloads */

const CURL_OPTIONS = opts(
  '-A', '-b', '-c', '-d', '-D', '-e', '-E', '-F', '-H', '-K', '-m', '-o', '-r', '-T', '-u', '-U', '-w', '-x', '-X', '-y', '-Y', '-z', '-C', '-P', '-Q', '-t', '--output', '--header', '--data',
  '--data-raw', '--data-binary', '--url', '--user', '--request', '--user-agent', '--max-time', '--connect-timeout', '--cookie', '--cookie-jar', '--form', '--proxy', '--retry', '--write-out',
  '--config', '--referer', '--range', '--upload-file', '--cert', '--key', '--cacert', '--dump-header', '--output-dir'
);
const WGET_OPTIONS = opts(
  '-O', '-o', '-P', '-U', '-t', '-T', '-w', '-e', '-a', '-i', '-B', '-Q', '-l', '-D', '-R', '-A', '-X', '-I', '--output-document', '--output-file', '--directory-prefix', '--user-agent',
  '--header', '--tries', '--timeout', '--wait', '--execute', '--append-output', '--input-file', '--base', '--quota', '--level', '--domains', '--reject', '--accept', '--user', '--password'
);

function curlOutputs(args, out) {
  const p = parseArgs(args, CURL_OPTIONS);
  const base = out.folderOf(p.value('--output-dir'));
  p.values('-o', '--output').forEach((file) => out.file(file, base));
}

function wgetOutputs(args, out) {
  const p = parseArgs(args, WGET_OPTIONS);
  p.values('-O', '--output-document', '-o', '--output-file', '-a', '--append-output').forEach((file) => out.file(file));
  p.values('-P', '--directory-prefix').forEach((dir) => out.folder(dir));
}

function unzipOutputs(args, out) {
  args.forEach((a, j) => {
    if (a.word === '-d') out.folder(args[j + 1]);
    else if (a.word.startsWith('-d')) out.folder({ ...a, word: a.word.slice(2) });
  });
}

const TAR_LONG = { '--extract': 'x', '--get': 'x', '--create': 'c', '--directory': 'C', '--file': 'f' };
const TAR_VALUED = new Set(['f', 'C', 'b', 'T', 'X', 'g', 'K', 'N', 'L', 'V', 'F', 'H', 'I']);

/** `tar`'s options by letter, each with its value; the long ones by the letter they stand for. */
function tarOptions(args) {
  const found = new Map();
  for (let j = 0; j < args.length; j++) {
    const { word } = args[j];
    if (word.startsWith('--')) {
      const [name, inline] = word.split(/=(.*)/s);
      const letter = Object.hasOwn(TAR_LONG, name) ? TAR_LONG[name] : null;
      if (!letter) continue;
      const apart = TAR_VALUED.has(letter) && inline === undefined;
      found.set(letter, inline === undefined ? args[j + 1] || null : { ...args[j], word: inline });
      if (apart) j += 1;
    } else if (word.startsWith('-')) j += readTarLetters(found, args, j, word.slice(1), true);
    // Old style: the first argument is a bundle of letters without a dash (`tar xzf a.tgz`)
    else if (j === 0 && /^[A-Za-z]+$/.test(word)) j += readTarLetters(found, args, j, word, false);
  }
  return found;
}

/** Reads one bundle of letters; returns how many of the words after it are values of them. */
function readTarLetters(found, args, j, letters, dashed) {
  let used = 0;
  for (let c = 0; c < letters.length; c++) {
    const attached = dashed ? letters.slice(c + 1) : '';
    if (!TAR_VALUED.has(letters[c])) found.set(letters[c], true);
    else if (attached) {
      found.set(letters[c], { ...args[j], word: attached });
      break;
    } else {
      used += 1;
      found.set(letters[c], args[j + used] || null);
    }
  }
  return used;
}

/** `tar -xzf a.tgz -C dir` extracts into dir; `tar -czf out.tgz src` writes out.tgz. */
function tarOutputs(args, out) {
  const options = tarOptions(args);
  if (options.has('x')) out.folder(options.get('C'));
  const file = options.has('c') ? options.get('f') : null;
  if (file && !isRemote(file.word)) out.file(file);
}

const COMMANDS = {
  mkdir: namedFolders(opts('-m', '--mode', '--context')),
  touch: namedFiles(opts('-d', '-t', '-r', '--date', '--reference', '--time')),
  tee: namedFiles(opts('--output-error')),
  cp: copyOutputs,
  mv: copyOutputs,
  ditto: copyOutputs,
  install: installOutputs,
  rsync: rsyncOutputs,
  git: gitOutputs,
  npm: managerOutputs(MANAGERS.npm),
  pnpm: managerOutputs(MANAGERS.pnpm),
  yarn: managerOutputs(MANAGERS.yarn),
  bun: managerOutputs(MANAGERS.bun),
  npx: packageOutputs,
  pnpx: packageOutputs,
  bunx: packageOutputs,
  virtualenv: namedFolders(opts('-p', '--python', '--prompt', '--activators', '--seeder')),
  uv: uvOutputs,
  pip: pipOutputs,
  pip3: pipOutputs,
  xcodebuild: xcodebuildOutputs,
  swift: swiftOutputs,
  cargo: cargoOutputs,
  go: goOutputs,
  tsc: tscOutputs,
  unzip: unzipOutputs,
  tar: tarOutputs,
  bsdtar: tarOutputs,
  gtar: tarOutputs,
  curl: curlOutputs,
  wget: wgetOutputs
};
