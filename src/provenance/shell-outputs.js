import path from 'node:path';

/**
 * The files and folders a shell command clearly creates or writes, read from the command's
 * text alone. Conservative by design (AGENTS.md rule 3): a path is returned only when the
 * command names it literally. A path with a variable, a glob, a brace list or a command
 * substitution in it is left out rather than guessed, and so is a relative path when the
 * folder the command ran in is not known.
 *
 * Only the paths leave this module. The command text is never stored or returned (rule 6).
 *
 * Each output is { path, tree }:
 *   tree false  the path itself is the output (a file written by `>`, `tee`, `curl -o`)
 *   tree true   a folder the command made: what is inside it counts as made by it too
 *               (`mkdir`, `git clone`, `npm install` -> node_modules, `cargo build` -> target)
 *
 * Never returned: a filesystem or drive root, the folder the command ran in or one above it,
 * the home folder or one above it, `/dev/...`, and any path `isProtected` refuses.
 */

const MAX_COMMAND_CHARS = 1_000_000;
const MAX_NESTING = 3;

/* ------------------------------------------------------------------ tokens */

const META = new Set(['|', '&', ';', '(', ')', '<', '>', '\n']);
const SPACE = new Set([' ', '\t', '\r']);

/**
 * Splits a command into words and operators the way a POSIX shell would, without expanding
 * anything. A word is `safe` only when it holds no expansion (`$`, backticks, a glob, braces,
 * a `~` that cannot be expanded): only safe words are ever read as paths.
 */
function tokenize(src, homeDir) {
  const tokens = [];
  const heredocs = [];
  let i = 0;
  const n = src.length;
  let atWordStart = true;

  const skipHeredocBodies = () => {
    // Called just after a newline: the bodies of pending here-documents follow, in order
    while (heredocs.length > 0) {
      const { delimiter, stripTabs } = heredocs.shift();
      while (i < n) {
        let end = src.indexOf('\n', i);
        if (end === -1) end = n;
        let line = src.slice(i, end);
        if (stripTabs) line = line.replace(/^\t+/, '');
        i = end + 1;
        if (line === delimiter || line === `${delimiter}\r`) break;
      }
    }
  };

  // Reads `$(...)`, `${...}` or a backtick span; the word that holds it is never a path
  const skipExpansion = () => {
    if (src[i] === '`') {
      const end = src.indexOf('`', i + 1);
      i = end === -1 ? n : end + 1;
      return;
    }
    // src[i] === '$'
    const open = src[i + 1];
    if (open === '(' || open === '{') {
      const close = open === '(' ? ')' : '}';
      let depth = 0;
      i += 1;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === "'") {
          const end = src.indexOf("'", i + 1);
          i = end === -1 ? n : end + 1;
          continue;
        }
        if (c === open) depth += 1;
        else if (c === close) {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            return;
          }
        }
        i += 1;
      }
      return;
    }
    i += 1;
    while (i < n && /[A-Za-z0-9_@*#?$!-]/.test(src[i])) {
      i += 1;
      if (!/[A-Za-z0-9_]/.test(src[i - 1])) break;
    }
  };

  while (i < n) {
    const c = src[i];
    if (SPACE.has(c)) {
      i += 1;
      atWordStart = true;
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (c === '#' && atWordStart) {
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (c === '\n') {
      tokens.push({ op: '\n' });
      i += 1;
      atWordStart = true;
      skipHeredocBodies();
      continue;
    }
    // Redirections, with an optional file descriptor number in front
    const redirect = /^(\d*)(&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(src.slice(i, i + 8));
    if (redirect && (redirect[1] === '' || atWordStart)) {
      i += redirect[0].length;
      tokens.push({ redirect: redirect[2], fd: redirect[1] });
      atWordStart = true;
      if (redirect[2] === '<<' || redirect[2] === '<<-') {
        // The delimiter is the next word, with its quotes removed
        while (i < n && SPACE.has(src[i])) i += 1;
        let delimiter = '';
        while (i < n && !SPACE.has(src[i]) && !META.has(src[i])) {
          if (src[i] === "'" || src[i] === '"') {
            const q = src[i];
            const end = src.indexOf(q, i + 1);
            delimiter += src.slice(i + 1, end === -1 ? n : end);
            i = end === -1 ? n : end + 1;
          } else if (src[i] === '\\') {
            delimiter += src[i + 1] || '';
            i += 2;
          } else {
            delimiter += src[i];
            i += 1;
          }
        }
        tokens.pop();
        tokens.push({ redirect: 'heredoc', fd: '' });
        if (delimiter) heredocs.push({ delimiter, stripTabs: redirect[2] === '<<-' });
      }
      continue;
    }
    if (c === '&' && src[i + 1] === '&') {
      tokens.push({ op: '&&' });
      i += 2;
      atWordStart = true;
      continue;
    }
    if (c === '|' && src[i + 1] === '|') {
      tokens.push({ op: '||' });
      i += 2;
      atWordStart = true;
      continue;
    }
    if (c === '|' && src[i + 1] === '&') {
      tokens.push({ op: '|' });
      i += 2;
      atWordStart = true;
      continue;
    }
    if (c === ';' && src[i + 1] === ';') {
      tokens.push({ op: ';' });
      i += 2;
      atWordStart = true;
      continue;
    }
    if (c === '|' || c === '&' || c === ';' || c === '(' || c === ')') {
      tokens.push({ op: c });
      i += 1;
      atWordStart = true;
      continue;
    }

    // A word
    let value = '';
    let safe = true;
    let quoted = false;
    const start = i;
    while (i < n) {
      const ch = src[i];
      if (SPACE.has(ch) || META.has(ch)) break;
      if (ch === "'") {
        quoted = true;
        const end = src.indexOf("'", i + 1);
        value += src.slice(i + 1, end === -1 ? n : end);
        i = end === -1 ? n : end + 1;
        continue;
      }
      if (ch === '"') {
        quoted = true;
        i += 1;
        while (i < n && src[i] !== '"') {
          if (src[i] === '\\' && /["\\$`\n]/.test(src[i + 1] || '')) {
            if (src[i + 1] !== '\n') value += src[i + 1];
            i += 2;
            continue;
          }
          if (src[i] === '$' || src[i] === '`') {
            safe = false;
            skipExpansion();
            continue;
          }
          value += src[i];
          i += 1;
        }
        i += 1;
        continue;
      }
      if (ch === '\\') {
        if (src[i + 1] !== '\n') value += src[i + 1] || '';
        i += 2;
        continue;
      }
      if (ch === '$' || ch === '`') {
        safe = false;
        skipExpansion();
        continue;
      }
      if (ch === '*' || ch === '?' || ch === '[' || ch === '{' || ch === '}') safe = false;
      if (ch === '~' && i === start) {
        // Only `~` and `~/...` can be expanded, and only when the home folder is known
        const next = src[i + 1];
        const plain = next === undefined || next === '/' || SPACE.has(next) || META.has(next);
        if (plain && homeDir) {
          value += homeDir;
          i += 1;
          continue;
        }
        safe = false;
      }
      value += ch;
      i += 1;
    }
    tokens.push({ word: value, safe, quoted });
    atWordStart = false;
  }
  return tokens;
}

/* ------------------------------------------------------------- arguments */

/**
 * Splits arguments into options and positionals. `valued` lists the options that take a
 * value (`-o`, `--output`); short options may be bundled (`-sSLo out`).
 */
function parseArgs(args, valued = new Set()) {
  const options = [];
  const positionals = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    const v = a.word;
    if (v === '--') {
      positionals.push(...args.slice(k + 1));
      break;
    }
    if (v.startsWith('--') && v.length > 2) {
      const eq = v.indexOf('=');
      if (eq !== -1) {
        options.push({ name: v.slice(0, eq), value: { ...a, word: v.slice(eq + 1) } });
      } else if (valued.has(v)) {
        options.push({ name: v, value: args[k + 1] || null });
        k += 1;
      } else {
        options.push({ name: v, value: null });
      }
      continue;
    }
    if (v.startsWith('-') && v.length > 1 && !/^-\d/.test(v)) {
      for (let c = 1; c < v.length; c++) {
        const name = `-${v[c]}`;
        if (valued.has(name)) {
          const rest = v.slice(c + 1);
          if (rest) options.push({ name, value: { ...a, word: rest } });
          else {
            options.push({ name, value: args[k + 1] || null });
            k += 1;
          }
          break;
        }
        options.push({ name, value: null });
      }
      continue;
    }
    positionals.push(a);
  }
  const has = (...names) => options.some((o) => names.includes(o.name));
  const values = (...names) => options.filter((o) => names.includes(o.name) && o.value).map((o) => o.value);
  return { options, positionals, has, values };
}

/** Options that take a value, written as `-x` / `--name`. */
const opts = (...names) => new Set(names);

/** The value that follows a single-dash long option (`-derivedDataPath dir`), last one wins. */
function singleDashValue(args, ...names) {
  let found = null;
  for (let k = 0; k < args.length - 1; k++) {
    if (names.includes(args[k].word)) found = args[k + 1];
  }
  for (const a of args) {
    for (const name of names) {
      if (a.word.startsWith(`${name}=`)) found = { ...a, word: a.word.slice(name.length + 1) };
    }
  }
  return found;
}

const isRemote = (v) => /^[^/\\]+:/.test(v) && !/^[A-Za-z]:[\\/]/.test(v);
const isUrl = (v) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v);

/** The folder `git clone` makes when no folder is given: the last part of the URL. */
function repoNameFromUrl(url) {
  let s = String(url).replace(/[\\/]+$/, '');
  s = s.replace(/[\\/]\.git$/, '');
  s = s.replace(/\.git$/, '');
  const name = s.split(/[\\/:]/).pop();
  return name && name !== '.' && name !== '..' ? name : null;
}

const baseName = (v) => {
  const trimmed = String(v).replace(/[\\/]+$/, '');
  const b = trimmed.split(/[\\/]/).pop();
  return b && b !== '.' && b !== '..' ? b : null;
};

/* -------------------------------------------------------------- commands */

const CREATE_PACKAGE = /^(@[^/]+\/)?create-[\w.-]+(@[^/]*)?$/;
const CREATE_INITIALIZER = /^(@[^/]+\/)?[\w.-]+(@[^/]*)?$/;
const NPM_INSTALL = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'ci', 'clean-install', 'install-clean', 'ic', 'it', 'install-test', 'cit']);
const PNPM_INSTALL = new Set(['install', 'i', 'add', 'ci']);
const YARN_INSTALL = new Set(['install', 'add']);
const BUN_INSTALL = new Set(['install', 'i', 'add', 'a']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const KEYWORDS = new Set(['then', 'else', 'do', '!', '{', '}', 'if', 'elif', 'while', 'until', 'time', 'coproc']);
const SKIPPED_STATEMENTS = new Set(['for', 'case', 'select', 'function', 'fi', 'done', 'esac', 'xargs', 'find', 'parallel', 'watch']);
const WRAPPERS = new Set(['sudo', 'nohup', 'exec', 'command', 'builtin', 'stdbuf', 'caffeinate', 'unbuffer']);
const PYTHON = /^(python|python3|python3\.\d+|python2|py|pypy3?)$/;

/**
 * The program and arguments of one simple command, past assignments in front (`CI=1 npm ci`)
 * and wrappers (`sudo`, `nohup`, `env`, `timeout 60`); null when it cannot be read safely.
 */
function simpleCommand(words) {
  // Assignments in front (`CI=1 npm ci`) and wrappers (`sudo`, `nohup`, `env`, `timeout 60`)
  let k = 0;
  while (k < words.length) {
    const w = words[k];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.word) && !w.quoted) {
      k += 1;
      continue;
    }
    if (KEYWORDS.has(w.word)) {
      k += 1;
      continue;
    }
    if (WRAPPERS.has(w.word)) {
      // A wrapper with options of its own (`sudo -u someone`) is not read further
      if (words[k + 1] && words[k + 1].word.startsWith('-')) return null;
      k += 1;
      continue;
    }
    if (w.word === 'env') {
      k += 1;
      while (k < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k].word) || words[k].word === '-i')) k += 1;
      if (words[k] && words[k].word.startsWith('-')) return null;
      continue;
    }
    if (w.word === 'timeout' || w.word === 'nice') {
      k += 1;
      if (w.word === 'nice' && words[k]?.word === '-n') k += 2;
      else if (w.word === 'nice' && /^-\d+$/.test(words[k]?.word || '')) k += 1;
      else if (w.word === 'timeout') {
        if (words[k] && words[k].word.startsWith('-')) return null;
        k += 1;
      }
      continue;
    }
    break;
  }
  const cmdWord = words[k];
  if (!cmdWord || !cmdWord.safe) return null;
  return { name: baseName(cmdWord.word) || '', args: words.slice(k + 1) };
}

/**
 * The outputs of one simple command. `ctx` gives `resolve(word, base)` and `out(word, tree,
 * base)`, which check the word is safe and resolve it against the folder the command ran in.
 */
function commandOutputs(words, ctx, depth) {
  const cmd = simpleCommand(words);
  if (!cmd) return;
  const { name, args } = cmd;
  if (SKIPPED_STATEMENTS.has(name)) return;

  switch (name) {
    case 'cd':
    case 'pushd': {
      const target = args.filter((a) => !a.word.startsWith('-') || a.word === '-')[0];
      if (!target || target.word === '-') ctx.setCwd(ctx.homeDir || null);
      else ctx.setCwd(ctx.resolve(target));
      return;
    }
    case 'popd':
      ctx.setCwd(null);
      return;
    case 'mkdir': {
      const p = parseArgs(args, opts('-m', '--mode', '--context'));
      for (const a of p.positionals) ctx.out(a, true);
      return;
    }
    case 'touch': {
      const p = parseArgs(args, opts('-d', '-t', '-r', '--date', '--reference', '--time'));
      for (const a of p.positionals) ctx.out(a, false);
      return;
    }
    case 'tee': {
      const p = parseArgs(args, opts('--output-error'));
      for (const a of p.positionals) ctx.out(a, false);
      return;
    }
    case 'cp':
    case 'mv':
    case 'ditto':
    case 'install': {
      if (name === 'install' && args.some((a) => a.word === '-d' || a.word === '--directory')) {
        for (const a of parseArgs(args, opts('-m', '--mode', '-o', '--owner', '-g', '--group', '-S', '--suffix', '-t', '--target-directory')).positionals) {
          ctx.out(a, true);
        }
        return;
      }
      const p = parseArgs(args, opts('-t', '--target-directory', '-S', '--suffix', '-m', '--mode', '-o', '--owner', '-g', '--group'));
      const target = p.values('-t', '--target-directory').pop();
      let sources = p.positionals;
      let dest = target || null;
      if (!dest) {
        if (sources.length < 2) return;
        dest = sources[sources.length - 1];
        sources = sources.slice(0, -1);
      }
      if (!dest.safe) return;
      const noTargetDir = p.has('-T', '--no-target-directory');
      if (!target) ctx.out(dest, false);
      if (noTargetDir) return;
      // When the destination is a folder, each source lands inside it under its own name
      for (const src of sources) {
        if (!src.safe) continue;
        const b = baseName(src.word);
        if (b) ctx.out({ ...dest, word: path.join(dest.word, b) }, true);
      }
      return;
    }
    case 'rsync': {
      const p = parseArgs(
        args,
        opts('-e', '--rsh', '--exclude', '--include', '-f', '--filter', '--exclude-from', '--include-from', '--files-from', '--partial-dir', '-T', '--temp-dir', '--backup-dir', '--suffix', '--chmod', '--log-file', '--rsync-path', '--link-dest', '--compare-dest', '--copy-dest', '-B', '--block-size', '--timeout', '--port', '--bwlimit', '--max-size', '--min-size', '--out-format', '--password-file', '-M', '--remote-option')
      );
      if (p.positionals.length < 2) return;
      const dest = p.positionals[p.positionals.length - 1];
      if (!dest.safe || isRemote(dest.word)) return;
      ctx.out(dest, false);
      for (const src of p.positionals.slice(0, -1)) {
        // `src/` copies what is inside src, so nothing lands under its own name
        if (!src.safe || /[\\/]$/.test(src.word)) continue;
        const b = baseName(src.word);
        if (b && !isRemote(src.word)) ctx.out({ ...dest, word: path.join(dest.word, b) }, true);
      }
      return;
    }
    case 'git': {
      // Options before the subcommand; -C runs git in another folder
      let base = ctx.cwd;
      let j = 0;
      while (j < args.length && args[j].word.startsWith('-')) {
        const w = args[j].word;
        if (w === '-C') {
          base = args[j + 1] ? ctx.resolve(args[j + 1], base) : null;
          j += 2;
        } else if (w === '-c' || w === '--git-dir' || w === '--work-tree' || w === '--namespace' || w === '--exec-path') {
          j += 2;
        } else j += 1;
      }
      const sub = args[j]?.word;
      const rest = args.slice(j + 1);
      if (sub === 'clone') {
        const p = parseArgs(
          rest,
          opts('-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '--separate-git-dir', '-j', '--jobs', '-u', '--upload-pack', '--shallow-since', '--shallow-exclude', '--filter', '--template', '--server-option', '--bundle-uri', '--revision')
        );
        const [url, dir] = p.positionals;
        if (!url) return;
        if (dir) {
          ctx.out(dir, true, base);
          return;
        }
        if (!url.safe) return;
        const repo = repoNameFromUrl(url.word);
        const bare = p.has('--bare', '--mirror');
        if (repo) ctx.out({ word: bare ? `${repo}.git` : repo, safe: true }, true, base);
        return;
      }
      if (sub === 'worktree' && rest[0]?.word === 'add') {
        const p = parseArgs(rest.slice(1), opts('-b', '-B', '--reason'));
        if (p.positionals[0]) ctx.out(p.positionals[0], true, base);
      }
      return;
    }
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun': {
      const valued = {
        npm: opts('--prefix', '--registry', '--cache', '--userconfig', '--loglevel', '-w', '--workspace', '--tag', '--omit', '--include', '--save-prefix'),
        pnpm: opts('-C', '--dir', '--filter', '-F', '--registry', '--store-dir', '--reporter', '--config'),
        yarn: opts('--cwd', '--registry', '--modules-folder', '--cache-folder', '--mutex'),
        bun: opts('--cwd', '--registry', '--cache-dir', '-c', '--config', '--backend')
      }[name];
      const p = parseArgs(args, valued);
      const sub = p.positionals[0]?.word;
      if (p.has('-g', '--global') || p.options.some((o) => o.name === '--location' && o.value?.word === 'global') || sub === 'global') return;
      const prefix = p.values('--prefix', '-C', '--dir', '--cwd').pop();
      const base = prefix ? ctx.resolve(prefix) : ctx.cwd;
      const installs = { npm: NPM_INSTALL, pnpm: PNPM_INSTALL, yarn: YARN_INSTALL, bun: BUN_INSTALL }[name];
      if ((sub === undefined && name === 'yarn') || installs.has(sub)) {
        if (base) ctx.out({ word: 'node_modules', safe: true }, true, base);
        return;
      }
      if (sub === 'create' || (sub === 'init' && name !== 'bun')) {
        // The folder is the word right after the initializer (`npm create vite@latest my-app`)
        const initializer = p.positionals[1];
        const at = initializer ? args.indexOf(initializer) : -1;
        const dir = at === -1 ? null : args[at + 1];
        if (initializer && initializer.safe && CREATE_INITIALIZER.test(initializer.word) && dir && !dir.word.startsWith('-')) {
          ctx.out(dir, true, base);
        }
        return;
      }
      if (sub === 'exec' || sub === 'dlx' || sub === 'x') {
        const at = args.indexOf(p.positionals[0]);
        runPackage(args.slice(at + 1), ctx, depth);
      }
      return;
    }
    case 'npx':
    case 'pnpx':
    case 'bunx': {
      runPackage(args, ctx, depth);
      return;
    }
    case 'virtualenv': {
      const p = parseArgs(args, opts('-p', '--python', '--prompt', '--activators', '--seeder'));
      for (const a of p.positionals) ctx.out(a, true);
      return;
    }
    case 'uv': {
      const p = parseArgs(args, opts('-p', '--python', '--prompt', '--index-url', '--extra-index-url', '-i', '--directory', '--project', '--cache-dir', '-t', '--target', '--seed'));
      const sub = p.positionals[0]?.word;
      const dirOpt = p.values('--directory', '--project').pop();
      const base = dirOpt ? ctx.resolve(dirOpt) : ctx.cwd;
      if (sub === 'venv') {
        const dir = p.positionals[1];
        if (dir) ctx.out(dir, true, base);
        else if (base) ctx.out({ word: '.venv', safe: true }, true, base);
      } else if (sub === 'sync') {
        if (base) ctx.out({ word: '.venv', safe: true }, true, base);
      } else if (sub === 'pip' && p.positionals[1]?.word === 'install') {
        for (const t of p.values('-t', '--target')) ctx.out(t, true, base);
      }
      return;
    }
    case 'pip':
    case 'pip3': {
      pipOutputs(args, ctx);
      return;
    }
    case 'xcodebuild': {
      const dir = singleDashValue(args, '-derivedDataPath');
      if (dir) ctx.out(dir, true);
      return;
    }
    case 'swift': {
      const p = parseArgs(args, opts('--package-path', '--build-path', '--scratch-path', '-c', '--configuration', '--product', '--target', '--filter', '-j', '--jobs', '--triple', '--sdk', '--swift-sdk'));
      const sub = p.positionals[0]?.word;
      if (!['build', 'test', 'run'].includes(sub)) return;
      const buildPath = p.values('--build-path', '--scratch-path').pop();
      if (buildPath) {
        ctx.out(buildPath, true);
        return;
      }
      const pkg = p.values('--package-path').pop();
      const base = pkg ? ctx.resolve(pkg) : ctx.cwd;
      if (base) ctx.out({ word: '.build', safe: true }, true, base);
      return;
    }
    case 'cargo': {
      const p = parseArgs(args, opts('--target-dir', '--manifest-path', '-p', '--package', '--bin', '--example', '--test', '--bench', '--features', '-F', '-j', '--jobs', '--target', '--profile', '-Z', '--config', '--color'));
      const sub = p.positionals[0]?.word;
      if (!['build', 'b', 'test', 't', 'run', 'r', 'check', 'c', 'doc', 'd', 'bench', 'clippy'].includes(sub)) return;
      const targetDir = p.values('--target-dir').pop();
      if (targetDir) {
        ctx.out(targetDir, true);
        return;
      }
      const manifest = p.values('--manifest-path').pop();
      if (manifest) {
        const m = ctx.resolve(manifest);
        if (m) ctx.out({ word: 'target', safe: true }, true, path.dirname(m));
        return;
      }
      if (ctx.cwd) ctx.out({ word: 'target', safe: true }, true);
      return;
    }
    case 'go': {
      if (args[0]?.word !== 'build') return;
      const o = singleDashValue(args.slice(1), '-o', '--o');
      if (o) ctx.out(o, /[\\/]$/.test(o.word));
      return;
    }
    case 'tsc': {
      const outDir = singleDashValue(args, '--outDir', '--outdir');
      if (outDir) ctx.out(outDir, true);
      const declarationDir = singleDashValue(args, '--declarationDir', '--declarationdir');
      if (declarationDir) ctx.out(declarationDir, true);
      const outFile = singleDashValue(args, '--outFile', '--outfile');
      if (outFile) ctx.out(outFile, false);
      return;
    }
    case 'unzip': {
      for (let j = 0; j < args.length; j++) {
        const w = args[j].word;
        if (w === '-d' && args[j + 1]) ctx.out(args[j + 1], true);
        else if (/^-d.+/.test(w)) ctx.out({ ...args[j], word: w.slice(2) }, true);
      }
      return;
    }
    case 'tar':
    case 'bsdtar':
    case 'gtar': {
      tarOutputs(args, ctx);
      return;
    }
    case 'curl': {
      const p = parseArgs(args, opts('-A', '-b', '-c', '-d', '-D', '-e', '-E', '-F', '-H', '-K', '-m', '-o', '-r', '-T', '-u', '-U', '-w', '-x', '-X', '-y', '-Y', '-z', '-C', '-P', '-Q', '-t', '--output', '--header', '--data', '--data-raw', '--data-binary', '--url', '--user', '--request', '--user-agent', '--max-time', '--connect-timeout', '--cookie', '--cookie-jar', '--form', '--proxy', '--retry', '--write-out', '--config', '--referer', '--range', '--upload-file', '--cert', '--key', '--cacert', '--dump-header', '--output-dir'));
      const outDir = p.values('--output-dir').pop();
      const base = outDir ? ctx.resolve(outDir) : ctx.cwd;
      for (const o of p.values('-o', '--output')) {
        if (o.word !== '-') ctx.out(o, false, base);
      }
      return;
    }
    case 'wget': {
      const p = parseArgs(args, opts('-O', '-o', '-P', '-U', '-t', '-T', '-w', '-e', '-a', '-i', '-B', '-Q', '-l', '-D', '-R', '-A', '-X', '-I', '--output-document', '--output-file', '--directory-prefix', '--user-agent', '--header', '--tries', '--timeout', '--wait', '--execute', '--append-output', '--input-file', '--base', '--quota', '--level', '--domains', '--reject', '--accept', '--user', '--password'));
      for (const o of p.values('-O', '--output-document')) {
        if (o.word !== '-') ctx.out(o, false);
      }
      for (const o of p.values('-o', '--output-file', '-a', '--append-output')) ctx.out(o, false);
      for (const d of p.values('-P', '--directory-prefix')) ctx.out(d, true);
      return;
    }
    default: {
      if (PYTHON.test(name)) {
        pythonOutputs(args, ctx);
        return;
      }
      if (SHELLS.has(name) && depth < MAX_NESTING) {
        // `bash -c '...'` / `sh -lc '...'`: the script runs in the same folder
        for (let j = 0; j < args.length; j++) {
          const w = args[j].word;
          if (/^-[a-z]*c[a-z]*$/.test(w) && args[j + 1]) {
            if (args[j + 1].safe) ctx.nested(args[j + 1].word);
            return;
          }
          if (!w.startsWith('-')) return;
        }
      }
    }
  }
}

/**
 * `npx create-vite my-app`, `npx tsc --outDir dist`. The arguments are read as written: the
 * folder of a create- package is the word right after it, or nothing.
 */
function runPackage(args, ctx, depth) {
  let j = 0;
  while (j < args.length && args[j].word.startsWith('-')) {
    const w = args[j].word;
    if (w === '-c' || w === '--call') return;
    j += w === '-p' || w === '--package' ? 2 : 1;
  }
  const pkg = args[j];
  if (!pkg || !pkg.safe) return;
  const rest = args.slice(j + 1);
  if (CREATE_PACKAGE.test(pkg.word)) {
    const dir = rest[0];
    if (dir && !dir.word.startsWith('-')) ctx.out(dir, true);
    return;
  }
  const bare = pkg.word.replace(/(.)@[^/@]*$/, '$1');
  if (bare === 'tsc' || bare === 'typescript') {
    commandOutputs([{ word: 'tsc', safe: true }, ...rest], ctx, depth);
  }
}

function pipOutputs(args, ctx) {
  const p = parseArgs(args, opts('-t', '--target', '-r', '--requirement', '-c', '--constraint', '-i', '--index-url', '--extra-index-url', '-e', '--editable', '--prefix', '--root', '--python', '--cache-dir', '-f', '--find-links'));
  if (p.positionals[0]?.word !== 'install') return;
  for (const t of p.values('-t', '--target')) ctx.out(t, true);
}

function pythonOutputs(args, ctx) {
  const m = args.findIndex((a) => a.word === '-m');
  if (m === -1 || !args[m + 1]) return;
  const mod = args[m + 1].word;
  const rest = args.slice(m + 2);
  if (mod === 'venv' || mod === 'virtualenv') {
    const p = parseArgs(rest, opts('--prompt', '-p', '--python'));
    for (const a of p.positionals) ctx.out(a, true);
  } else if (mod === 'pip') {
    pipOutputs(rest, ctx);
  }
}

/** `tar -xzf a.tgz -C dir` extracts into dir; `tar -czf out.tgz src` writes out.tgz. */
function tarOutputs(args, ctx) {
  let extract = false;
  let create = false;
  let dir = null;
  let file = null;
  const takesValue = new Set(['f', 'C', 'b', 'T', 'X', 'g', 'K', 'N', 'L', 'V', 'F', 'H', 'I']);
  for (let j = 0; j < args.length; j++) {
    const w = args[j].word;
    if (w.startsWith('--')) {
      const [name, inline] = w.split(/=(.*)/s);
      const value = inline !== undefined ? { ...args[j], word: inline } : null;
      if (name === '--extract' || name === '--get') extract = true;
      else if (name === '--create') create = true;
      else if (name === '--directory') {
        dir = value || args[j + 1] || null;
        if (!value) j += 1;
      } else if (name === '--file') {
        file = value || args[j + 1] || null;
        if (!value) j += 1;
      }
      continue;
    }
    // Old style: the first argument is a bundle of letters without a dash (`tar xzf a.tgz`)
    const bundle = w.startsWith('-') ? w.slice(1) : j === 0 && /^[A-Za-z]+$/.test(w) ? w : null;
    if (bundle === null) continue;
    let consumed = 0;
    for (let c = 0; c < bundle.length; c++) {
      const letter = bundle[c];
      if (letter === 'x') extract = true;
      if (letter === 'c') create = true;
      if (takesValue.has(letter)) {
        const attached = w.startsWith('-') ? bundle.slice(c + 1) : '';
        const value = attached ? { ...args[j], word: attached } : args[j + 1 + consumed] || null;
        if (!attached) consumed += 1;
        if (letter === 'C') dir = value;
        if (letter === 'f') file = value;
        if (attached) break;
      }
    }
    j += consumed;
  }
  if (extract && dir) ctx.out(dir, true);
  if (create && file && file.word !== '-' && !isRemote(file.word)) ctx.out(file, false);
}

/* --------------------------------------------------------------- Windows */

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

const readable = (command, powershell) => {
  if (typeof command !== 'string' || command.length === 0 || command.length > MAX_COMMAND_CHARS) return null;
  return powershell ? plainPowerShell(command) : command;
};

/**
 * Whether a tool's commands are PowerShell: Claude Code has a tool of that name, and on Windows
 * the other apps' shell tools use it, while Claude Code's Bash is Git Bash.
 */
export function isPowerShellTool(name, sep = path.sep) {
  const tool = String(name || '').toLowerCase();
  return tool === 'powershell' || (sep === '\\' && tool !== 'bash');
}

/* ---------------------------------------------------------------- driver */

const isInsideOrSame = (child, parent) => {
  if (child === parent) return true;
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child.startsWith(p);
};

/**
 * @param {string} command  the command text, as a shell would read it
 * @param {string|null} cwd the folder it ran in (absolute), or null when unknown
 * @param {{homeDir?: string|null, isProtected?: (p: string) => boolean, powershell?: boolean}} options
 * @returns {{path: string, tree: boolean}[]}
 */
export function shellOutputs(command, cwd, { homeDir = null, isProtected = null, powershell = false } = {}) {
  const script = readable(command, powershell);
  if (!script) return [];
  const startCwd = typeof cwd === 'string' && path.isAbsolute(cwd) ? path.resolve(cwd) : null;
  const home = typeof homeDir === 'string' && path.isAbsolute(homeDir) ? path.resolve(homeDir) : null;
  const found = new Map();

  const run = (src, initialCwd, depth) => {
    let tokens;
    try {
      tokens = tokenize(src, home);
    } catch {
      return;
    }
    let cwdNow = initialCwd;
    const cwdStack = [];
    let words = [];
    let redirects = [];

    const ctx = {
      homeDir: home,
      get cwd() {
        return cwdNow;
      },
      setCwd(next) {
        cwdNow = next;
      },
      resolve(word, base = cwdNow) {
        if (!word || !word.safe || !word.word || isUrl(word.word)) return null;
        const named = windowsPathOf(word.word);
        if (!named) return null;
        if (path.isAbsolute(named)) return path.resolve(named);
        return base ? path.resolve(base, named) : null;
      },
      out(word, tree, base = cwdNow) {
        if (!word || !word.safe) return;
        const v = word.word;
        if (!v || v === '-' || /^\/dev(\/|$)/.test(v) || /^(nul|con)$/i.test(v) || isUrl(v)) return;
        const resolved = ctx.resolve(word, base);
        if (!resolved) return;
        // Never a root, the folder the command ran in or above it, the home folder or above it
        if (path.parse(resolved).root === resolved) return;
        if (cwdNow && isInsideOrSame(cwdNow, resolved)) return;
        if (base && isInsideOrSame(base, resolved)) return;
        if (home && isInsideOrSame(home, resolved)) return;
        if (isProtected && isProtected(resolved)) return;
        const prev = found.get(resolved);
        found.set(resolved, { path: resolved, tree: Boolean(tree) || Boolean(prev?.tree) });
      },
      nested(script) {
        run(script, cwdNow, depth + 1);
      }
    };

    const flush = () => {
      for (const r of redirects) {
        if (!r.target) continue;
        if (r.redirect === '>&' && (/^\d+$/.test(r.target.word) || r.target.word === '-')) continue;
        ctx.out(r.target, false);
      }
      if (words.length > 0) commandOutputs(words, ctx, depth);
      words = [];
      redirects = [];
    };

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok.op) {
        flush();
        if (tok.op === '(') cwdStack.push(cwdNow);
        else if (tok.op === ')') cwdNow = cwdStack.length ? cwdStack.pop() : cwdNow;
        continue;
      }
      if (tok.redirect === 'heredoc') continue;
      if (tok.redirect) {
        const next = tokens[t + 1];
        const target = next && next.word !== undefined ? next : null;
        if (target) t += 1;
        if (['>', '>>', '>|', '&>', '&>>', '>&'].includes(tok.redirect)) {
          redirects.push({ redirect: tok.redirect, target });
        }
        continue;
      }
      words.push(tok);
    }
    flush();
  };

  run(script, startCwd, 0);
  return [...found.values()];
}

/** The paths alone (see shellOutputs). */
export function shellOutputPaths(command, cwd, options = {}) {
  return shellOutputs(command, cwd, options).map((o) => o.path);
}

/* ------------------------------------------------------- Codex shell calls */

export const CODEX_SHELL_TOOLS = new Set(['shell', 'shell_command', 'exec_command', 'container.exec', 'local_shell']);
const shellQuote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;

/**
 * The command a Codex shell call runs, as one shell string, with the folder it ran in. An
 * argument list (`["bash", "-lc", "npm install"]`) is the script after -c, or else the list
 * quoted word by word. `powershell` says which shell it is for, by the list's program or else as
 * Codex does on this system. Read only to derive paths (outputs here, Markdown files read in Wrapped); never kept.
 */
export function codexShellCommand(payload, args) {
  const action = payload?.action && typeof payload.action === 'object' ? payload.action : null;
  const raw = args?.command ?? args?.cmd ?? action?.command ?? null;
  const workdir = [args?.workdir, args?.working_directory, args?.cwd, action?.working_directory].find((v) => typeof v === 'string') || null;
  let script = null;
  let powershell = isPowerShellTool('codex');
  if (typeof raw === 'string') script = raw;
  else if (Array.isArray(raw) && raw.length > 0 && raw.every((v) => typeof v === 'string')) {
    const prog = path.basename(raw[0]);
    if (prog === 'apply_patch' || prog === 'applypatch') return null;
    if (['bash', 'sh', 'zsh', 'dash'].includes(prog) && /^-\w*c$/.test(raw[1] || '') && typeof raw[2] === 'string') {
      script = raw[2];
      powershell = false;
    } else if (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(prog.split('\\').pop())) {
      // The script is what follows -Command, the last option
      const at = raw.findIndex((v) => /^-c(?:ommand)?$/i.test(v));
      if (at === -1 || at !== raw.length - 2) return null;
      script = raw[at + 1];
      powershell = true;
    } else {
      script = raw.map(shellQuote).join(' ');
      powershell = false;
    }
  }
  return script ? { script, workdir, powershell } : null;
}

/**
 * The patch of a Codex shell call that does nothing but apply one, as its older models write it:
 * `["apply_patch", "*** Begin Patch…"]`, or `apply_patch <<'EOF'` in a shell, in a folder it may
 * name first (`cd app && …`). Null for any other command, also one that goes on after the patch.
 */
export function codexShellPatch(payload, args) {
  const raw = args?.command ?? args?.cmd ?? payload?.action?.command ?? null;
  const workdir = [args?.workdir, args?.working_directory, args?.cwd, payload?.action?.working_directory].find((v) => typeof v === 'string') || null;
  const isPatch = (text) => typeof text === 'string' && /^\s*\*\*\* Begin Patch\r?\n/.test(text) && /\n\*\*\* End Patch\s*$/.test(text);
  if (Array.isArray(raw) && raw.length === 2 && /^apply_?patch$/.test(path.basename(String(raw[0])))) return isPatch(raw[1]) ? { patch: raw[1].trim(), workdir } : null;
  const script = codexShellCommand(payload, args)?.script;
  if (typeof script !== 'string' || !script.includes('*** Begin Patch')) return null;
  const lines = script.trim().split(/\r?\n/);
  const start = /^(?:cd ([^\s'"$`*?;&|<>()]+) && )?apply_?patch <<-?\s?['"]?(\w+)['"]?$/.exec(lines[0].trim());
  if (!start || lines.at(-1) !== start[2]) return null;
  const patch = lines.slice(1, -1).join('\n');
  if (!isPatch(patch) || start[1]?.startsWith('~')) return null;
  const folder = start[1] ? (path.isAbsolute(start[1]) || !workdir ? start[1] : path.join(workdir, start[1])) : workdir;
  return { patch: patch.trim(), workdir: folder };
}

/* ------------------------------------------------------ Markdown read by shell */

const MARKDOWN_PATH = /\.(md|mdx|mdc|markdown)$/i;
const FILE_WITH_ENDING = /^[^=:]*[^/\\=:]\.[A-Za-z][A-Za-z0-9]{0,9}$|^[A-Za-z]:[^=:]*\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const MARKDOWN_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'nl', 'wc', 'view', 'sed', 'awk', 'gawk', 'grep', 'egrep', 'fgrep', 'rg']);
// The first positional of these is a script or pattern, unless one was given by an option
const PATTERN_FIRST = {
  sed: ['-e', '--expression', '-f', '--file'],
  awk: ['-f', '--file'],
  gawk: ['-f', '--file'],
  grep: ['-e', '--regexp', '-f', '--file'],
  egrep: ['-e', '--regexp', '-f', '--file'],
  fgrep: ['-e', '--regexp', '-f', '--file'],
  rg: ['-e', '--regexp', '-f', '--file']
};

/**
 * The Markdown files (`.md`, `.mdx`, `.mdc`, `.markdown`) a shell command clearly reads:
 * named as an argument of `cat`, `head`, `tail`, `sed`, `grep`, … or as `< file`. For Wrapped
 * only, to see which instructions and skills a session looked at (AGENTS.md rule 6): the
 * command is read in memory and only the paths leave this function. As conservative as
 * shellOutputs: no variable, glob or substitution, and a relative path only when the folder
 * is known. A path here is what the command names, not proof that the file was there.
 *
 * @param {string} command
 * @param {string|null} cwd
 * @param {{homeDir?: string|null, powershell?: boolean}} options
 * @returns {string[]}
 */
export function shellMarkdownReads(command, cwd, options = {}) {
  return shellReads(command, cwd, { ...options, wanted: MARKDOWN_PATH });
}

/**
 * Every file a shell command clearly reads, by the same rules: only names with an ending that
 * starts with a letter, so a number or a pattern is not taken for a file. For the network of
 * prompts and files (prompt-network.js) only: paths leave, never the command, and what a
 * command names is likely, not recorded.
 */
export function shellFileReads(command, cwd, options = {}) {
  return shellReads(command, cwd, { ...options, wanted: FILE_WITH_ENDING });
}

function shellReads(command, cwd, { homeDir = null, powershell = false, wanted }) {
  const script = readable(command, powershell);
  if (!script) return [];
  const startCwd = typeof cwd === 'string' && path.isAbsolute(cwd) ? path.resolve(cwd) : null;
  const home = typeof homeDir === 'string' && path.isAbsolute(homeDir) ? path.resolve(homeDir) : null;
  const found = new Set();

  const run = (src, initialCwd, depth) => {
    let tokens;
    try {
      tokens = tokenize(src, home);
    } catch {
      return;
    }
    let cwdNow = initialCwd;
    const cwdStack = [];
    let words = [];
    let inputs = [];
    const resolve = (word) => {
      if (!word || !word.safe || !word.word || isUrl(word.word)) return null;
      const named = windowsPathOf(word.word);
      if (!named) return null;
      if (path.isAbsolute(named)) return path.resolve(named);
      return cwdNow ? path.resolve(cwdNow, named) : null;
    };
    const add = (word) => {
      if (!word || !word.safe || word.word.startsWith('-') || /[*?[\]{}]/.test(word.word) || !wanted.test(word.word)) return;
      const p = resolve(word);
      if (p) found.add(p);
    };

    const flush = () => {
      for (const target of inputs) add(target);
      const cmd = words.length > 0 ? simpleCommand(words) : null;
      words = [];
      inputs = [];
      if (!cmd) return;
      const { name, args } = cmd;
      if (name === 'cd' || name === 'pushd') {
        const target = args.filter((a) => !a.word.startsWith('-') || a.word === '-')[0];
        cwdNow = !target || target.word === '-' ? home : resolve(target);
        return;
      }
      if (name === 'popd') {
        cwdNow = null;
        return;
      }
      if (SHELLS.has(name)) {
        if (depth >= MAX_NESTING) return;
        for (let j = 0; j < args.length; j++) {
          const w = args[j].word;
          if (/^-[a-z]*c[a-z]*$/.test(w) && args[j + 1]) {
            if (args[j + 1].safe) run(args[j + 1].word, cwdNow, depth + 1);
            return;
          }
          if (!w.startsWith('-')) return;
        }
        return;
      }
      if (!MARKDOWN_READERS.has(name)) return;
      let skipFirst = Boolean(PATTERN_FIRST[name]) && !args.some((a) => {
        const v = a.word;
        return PATTERN_FIRST[name].some((o) => v === o || v.startsWith(`${o}=`) || (o.length === 2 && !o.startsWith('--') && v.startsWith(o) && !v.startsWith('--')));
      });
      let afterDashes = false;
      let valueNext = false;
      for (const a of args) {
        if (!afterDashes && a.word === '--') {
          afterDashes = true;
          continue;
        }
        if (!afterDashes && a.word.startsWith('-')) {
          // The pattern, script or number this option takes is no file
          valueNext = Boolean(PATTERN_FIRST[name]) && (/^(?:-e|--expression|--regexp)$/.test(a.word) || (/grep$|^rg$/.test(name) && /^(?:-[A-Za-z]*[ABCm]|--(?:after-|before-)?context|--max-count)$/.test(a.word)));
          continue;
        }
        if (valueNext) {
          valueNext = false;
          continue;
        }
        if (skipFirst) {
          skipFirst = false;
          continue;
        }
        add(a);
      }
    };

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok.op) {
        flush();
        if (tok.op === '(') cwdStack.push(cwdNow);
        else if (tok.op === ')') cwdNow = cwdStack.length ? cwdStack.pop() : cwdNow;
        continue;
      }
      if (tok.redirect === 'heredoc') continue;
      if (tok.redirect) {
        const next = tokens[t + 1];
        const target = next && next.word !== undefined ? next : null;
        if (target) t += 1;
        if (tok.redirect === '<' && target) inputs.push(target);
        continue;
      }
      words.push(tok);
    }
    flush();
  };

  run(script, startCwd, 0);
  return [...found];
}

/* ---------------------------------------------------------- what a command is */

// Tools whose name alone says it; those with subcommands are below
const TEST_TOOLS = new Set(['pytest', 'py.test', 'jest', 'vitest', 'mocha', 'ava', 'rspec', 'phpunit', 'pest', 'ctest', 'tox', 'nox', 'bats', 'nextest', 'xctest', 'karma', 'gotestsum']);
const BUILD_TOOLS = new Set(['webpack', 'rollup', 'esbuild', 'tsup', 'ninja', 'msbuild', 'tsc']);
const CHECK_TOOLS = new Set(['eslint', 'mypy', 'pyright', 'flake8', 'pylint', 'golangci-lint', 'shellcheck', 'swiftlint', 'stylelint', 'rubocop', 'clippy-driver', 'vue-tsc', 'phpstan', 'actionlint', 'hadolint']);
const SUBCOMMANDS = {
  cargo: { test: 'test', t: 'test', nextest: 'test', build: 'build', b: 'build', check: 'check', c: 'check', clippy: 'check' },
  go: { test: 'test', build: 'build', install: 'build', vet: 'check' },
  swift: { test: 'test', build: 'build' },
  dotnet: { test: 'test', build: 'build', publish: 'build' },
  deno: { test: 'test', compile: 'build', check: 'check', lint: 'check' },
  flutter: { test: 'test', build: 'build', analyze: 'check' },
  dart: { test: 'test', compile: 'build', analyze: 'check' },
  mvn: { test: 'test', verify: 'test', package: 'build', compile: 'build', install: 'build' },
  gradle: { test: 'test', check: 'test', build: 'build', assemble: 'build' },
  make: { test: 'test', tests: 'test', check: 'test', build: 'build', all: 'build', lint: 'check' },
  just: { test: 'test', build: 'build', check: 'check', lint: 'check' },
  rake: { test: 'test', spec: 'test', build: 'build' },
  rails: { test: 'test' },
  playwright: { test: 'test' },
  cypress: { run: 'test' },
  vite: { build: 'build' },
  next: { build: 'build', lint: 'check' },
  astro: { build: 'build', check: 'check' },
  docker: { build: 'build' },
  ruff: { check: 'check' },
  biome: { check: 'check', lint: 'check', ci: 'check' },
  mix: { test: 'test', compile: 'build' },
  bun: { test: 'test', build: 'build' },
  zig: { test: 'test', build: 'build' }
};
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** A package's own script, by the first part of its name (`test:unit`, `build-docs`). */
const scriptKind = (name) => {
  const first = String(name).toLowerCase().split(/[:_.-]/)[0];
  if (first === 'test' || first === 'tests' || first === 'e2e') return 'test';
  if (first === 'build' || first === 'compile' || first === 'bundle') return 'build';
  return first === 'lint' || first === 'typecheck' || first === 'check' ? 'check' : null;
};

function kindOfCommand(name, args) {
  const words = args.filter((a) => a.safe).map((a) => a.word);
  if (words.some((w) => w === '--help' || w === '--version')) return null;
  const tool = name.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  // The command another one runs: `npx jest`, `uv run pytest`, `python -m pytest`
  const inner = (rest) => {
    const at = rest.findIndex((w) => !w.startsWith('-'));
    return at === -1 ? null : kindOfCommand(baseName(rest[at]) || '', rest.slice(at + 1).map((word) => ({ word, safe: true })));
  };
  const plain = words.filter((w) => !w.startsWith('-'));
  if (tool === 'npx' || tool === 'bunx' || tool === 'pnpx' || tool === 'uvx') return inner(words);
  if (['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'bundle', 'rye'].includes(tool) && (plain[0] === 'run' || plain[0] === 'exec')) return inner(words.slice(words.indexOf(plain[0]) + 1));
  if (PYTHON.test(tool)) {
    const m = words.indexOf('-m');
    if (m === -1) return null;
    if (words[m + 1] === 'unittest') return 'test';
    return words[m + 1] === 'build' ? 'build' : inner(words.slice(m + 1));
  }
  if (tool === 'node') return words.includes('--test') ? 'test' : words.includes('--check') || words.includes('-c') ? 'check' : null;
  if (PACKAGE_RUNNERS.has(tool)) {
    if ((plain[0] === 'exec' || plain[0] === 'dlx' || plain[0] === 'x') && tool !== 'yarn') return inner(words.slice(words.indexOf(plain[0]) + 1));
    if (plain[0] === 'run' || plain[0] === 'run-script') return plain[1] ? scriptKind(plain[1]) : null;
    if (plain[0] === 'test' || (tool === 'npm' && plain[0] === 't')) return 'test';
    // Only `yarn build` and the like run a script without `run`
    return tool === 'npm' ? null : plain[0] ? scriptKind(plain[0]) || (tool === 'yarn' ? inner(words) : null) : null;
  }
  if (tool === 'tsc') return words.includes('--noEmit') ? 'check' : 'build';
  if (tool === 'prettier') return words.includes('--check') || words.includes('-c') ? 'check' : null;
  if (tool === 'cmake') return words.includes('--build') ? 'build' : null;
  if (tool === 'xcodebuild') return plain.some((w) => w === 'test' || w === 'test-without-building') ? 'test' : words.length && !words.some((w) => /^-(list|version|show)/.test(w)) ? 'build' : null;
  if (TEST_TOOLS.has(tool)) return 'test';
  if (BUILD_TOOLS.has(tool)) return 'build';
  if (CHECK_TOOLS.has(tool)) return 'check';
  const known = tool === 'gradlew' ? 'gradle' : tool === 'mvnw' ? 'mvn' : tool === 'gmake' ? 'make' : tool;
  const own = Object.hasOwn(SUBCOMMANDS, known) ? SUBCOMMANDS[known] : null;
  if (!own) return null;
  if (tool === 'make' && plain.length === 0) return 'build';
  for (const w of plain) {
    const label = Object.hasOwn(own, w) ? own[w] : null;
    if (label) return label;
    // The subcommand comes first, except for tools that take several goals
    if (!['mvn', 'mvnw', 'gradle', 'gradlew', 'make', 'gmake'].includes(tool)) return null;
  }
  return null;
}

/**
 * Whether a shell command runs tests, a build or a check (a linter, a type checker), in the
 * order it runs them: `'test' | 'build' | 'check'`, each once. For the path of a prompt in the
 * Network view (AGENTS.md rule 6): only these labels leave, never the command, and a command
 * that is not known by name gives none.
 */
export const shellCommandKinds = (command, options) => shellCommandRuns(command, options).kinds;

/** What follows a run with `&&` and hardly ever ends with an error of its own. */
const HARMLESS_AFTER = new Set(['echo', 'printf', 'true', ':', 'cd', 'pwd', 'date', 'cat', 'head', 'tail', 'ls', 'exit', 'wc', 'sleep']);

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

/**
 * The same with those whose outcome the command's own does not tell, as `untold`: an error of
 * theirs would not be in the record, and an error of the command need not be theirs. For those
 * in `unclear` only the latter holds.
 * @returns {{kinds: string[], untold: string[], unclear: string[]}}
 */
export function shellCommandRuns(command, { powershell = false } = {}) {
  const script = readable(command, powershell);
  if (!script) return { kinds: [], untold: [], unclear: [] };
  const found = new Set();
  const untold = new Set();
  const unclear = new Set();
  const run = (src, depth, told, clear) => {
    let tokens;
    try {
      tokens = tokenize(src, null);
    } catch {
      return;
    }
    let words = [];
    const set = { stops: false, pipes: false };
    const flush = (at) => {
      const turned = words[0]?.word === '!';
      const cmd = words.length ? simpleCommand(words) : null;
      words = [];
      if (cmd?.name === 'set') {
        if (cmd.args.some((a) => /^-[a-z]*e/.test(a.word) || a.word === 'errexit')) set.stops = true;
        if (cmd.args.some((a) => a.word === 'pipefail')) set.pipes = true;
      }
      if (!cmd || SKIPPED_STATEMENTS.has(cmd.name)) return;
      const isTold = () => told && !turned && toldByTheEnd(tokens, at, set);
      const isClear = () => clear && !moreCanFail(tokens, at);
      if (SHELLS.has(cmd.name)) {
        const c = cmd.args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a.word));
        if (c !== -1 && depth < MAX_NESTING && cmd.args[c + 1]?.safe) run(cmd.args[c + 1].word, depth + 1, isTold(), isClear());
        return;
      }
      const kind = kindOfCommand(cmd.name, cmd.args);
      if (!kind) return;
      found.add(kind);
      if (!isTold()) untold.add(kind);
      else if (!isClear()) unclear.add(kind);
    };
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok.op) flush(t);
      else if (tok.redirect === 'heredoc') continue;
      else if (tok.redirect) {
        if (tokens[t + 1]?.word !== undefined) t += 1;
      } else words.push(tok);
    }
    flush(tokens.length);
  };
  run(script, 0, true, true);
  return { kinds: [...found], untold: [...untold], unclear: [...unclear] };
}

/** Git's commands that put other versions of files in place: work done before, not by this command. */
const GIT_MOVES = new Set(['merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'reset', 'restore', 'checkout', 'switch', 'stash', 'clone', 'worktree', 'submodule', 'bisect']);
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

function gitMoves(args) {
  const words = args.map((a) => a.word);
  let i = 0;
  while (i < words.length && words[i].startsWith('-')) i += GIT_VALUE_OPTIONS.has(words[i]) ? 2 : 1;
  const rest = words.slice(i + 1);
  if (!GIT_MOVES.has(words[i])) return false;
  if (words[i] === 'stash') return !['list', 'show', 'drop', 'clear', 'create', 'store'].includes(rest[0]);
  if (words[i] === 'worktree') return rest[0] === 'add';
  // A new branch from where one stands changes no file
  if ((words[i] === 'checkout' && /^-[bB]$/.test(rest[0] || '')) || (words[i] === 'switch' && /^(-[cC]|--create)$/.test(rest[0] || ''))) return rest.length > 2;
  return true;
}

/** Commands that write no file of a project by themselves; what they send elsewhere is looked at apart. */
const WRITES_NOTHING = new Set([
  ...HARMLESS_AFTER, 'gh', 'mkdir', 'false', 'test', '[', '[[', 'grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'comm', 'export', 'set', 'unset', 'shift',
  'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'jq', 'seq', 'read', 'nl', 'less', 'more', 'stat', 'du', 'df', 'wait', 'break', 'continue', 'return', 'local', 'for', 'fi', 'done', 'esac'
]);
/** Tests and checks change no file of the project, unless they are told to put it right. */
const runsOnly = ({ name, args }) => ['test', 'check'].includes(kindOfCommand(name, args)) && !args.some((a) => /^(--fix|--write|-w|-u|--update.*)$/.test(a.word));
/** Git commands that change files by what they are given, and not to another version of them. */
const GIT_WRITES = new Set(['apply', 'am', 'mv', 'rm', 'clean', 'checkout-index', 'read-tree', 'filter-branch']);

const GIT_MOVES_INSIDE = /(?:\$\(|`)\s*git\s+(?:merge|pull|rebase|cherry-pick|revert|reset|restore|checkout|switch|stash)\b/;
/** A substitution that runs something else than Git or a command that only reads. */
const RUNS_INSIDE = /(?:\$\(|`)\s*(?!\(|(?:git|cat|date|pwd|echo|printf|mktemp|head|tail|ls|wc|grep|basename|dirname|realpath|readlink|jq|sort|seq)\b)/;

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
  // In a substitution, which is not read further
  if (GIT_MOVES_INSIDE.test(text)) return 'mixed';
  const script = readable(command, powershell);
  if (!script) return 'mixed';
  let moved = false;
  let writes = RUNS_INSIDE.test(script);
  const run = (src, depth) => {
    let tokens;
    try {
      tokens = tokenize(src, null);
    } catch {
      moved = writes = true;
      return;
    }
    let words = [];
    const next = () => {
      const all = words;
      words = [];
      const cmd = all.length ? simpleCommand(all) : null;
      if (!cmd) {
        const first = all.find((w) => !KEYWORDS.has(w.word) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.word));
        if (first && !WRITES_NOTHING.has(first.word)) writes = true;
        return;
      }
      if (SHELLS.has(cmd.name)) {
        const c = cmd.args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a.word));
        const inner = c === -1 ? null : cmd.args[c + 1];
        if (inner && depth < MAX_NESTING && inner.safe) return run(inner.word, depth + 1);
        writes = true;
        if (inner && /\bgit\b/.test(inner.word)) moved = true;
        return;
      }
      const name = cmd.name.toLowerCase().replace(/\.exe$/, '');
      if (name === 'git') {
        if (gitMoves(cmd.args)) moved = true;
        else if (cmd.args.some((a) => GIT_WRITES.has(a.word))) writes = true;
      } else if (name === 'sed' ? cmd.args.some((a) => /^(-[a-zA-Z]*i|--in-place)/.test(a.word)) : !WRITES_NOTHING.has(name) && !runsOnly(cmd)) writes = true;
    };
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (tok.op) next();
      else if (tok.redirect === 'heredoc') continue;
      else if (tok.redirect) {
        const target = tokens[t + 1]?.word;
        if (target === undefined) continue;
        t += 1;
        if (String(tok.redirect).includes('>') && !/^(\/dev\/(null|stdout|stderr)|&?\d|\/tmp\/.*)$/.test(target)) writes = true;
      } else words.push(tok);
    }
    next();
  };
  run(script, 0);
  return moved ? (writes ? 'mixed' : 'only') : null;
}

/** The same as a yes or no, for Wrapped's results: there every file of such a command is left out. */
export const shellMovesVersions = (command, options) => gitPlaces(command, options) !== null;
