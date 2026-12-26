// The words of one command: which program it runs, its options and what it names

/** The names of options that take a value, written as `-x` / `--name`. */
export const opts = (...names) => new Set(names);

/** `--name=value`, or `--name` with the value after it when it is one that takes one. */
function longOption(args, k, valued) {
  const { word } = args[k];
  const eq = word.indexOf('=');
  if (eq !== -1) return { found: [{ name: word.slice(0, eq), value: { ...args[k], word: word.slice(eq + 1) } }], used: 1 };
  return valued.has(word) ? { found: [{ name: word, value: args[k + 1] || null }], used: 2 } : { found: [{ name: word, value: null }], used: 1 };
}

/** One dash and its letters, which may be bundled with a value at the end (`-sSLo out`). */
function shortOptions(args, k, valued) {
  const { word } = args[k];
  const found = [];
  for (let c = 1; c < word.length; c++) {
    const name = `-${word[c]}`;
    if (!valued.has(name)) {
      found.push({ name, value: null });
      continue;
    }
    const rest = word.slice(c + 1);
    found.push({ name, value: rest ? { ...args[k], word: rest } : args[k + 1] || null });
    return { found, used: rest ? 1 : 2 };
  }
  return { found, used: 1 };
}

/** Splits arguments into options and positionals. `valued` lists the options that take a value. */
export function parseArgs(args, valued = new Set()) {
  const options = [];
  let positionals = [];
  for (let k = 0; k < args.length; ) {
    const { word } = args[k];
    if (word === '--') {
      positionals = positionals.concat(args.slice(k + 1));
      break;
    }
    if (!word.startsWith('-') || word.length === 1 || /^-\d/.test(word)) {
      positionals.push(args[k]);
      k += 1;
      continue;
    }
    const { found, used } = word.startsWith('--') ? longOption(args, k, valued) : shortOptions(args, k, valued);
    for (const option of found) options.push(option);
    k += used;
  }
  const values = (...names) => options.filter((o) => names.includes(o.name) && o.value).map((o) => o.value);
  return { options, positionals, values, value: (...names) => values(...names).pop(), has: (...names) => options.some((o) => names.includes(o.name)) };
}

/** The value of a single-dash long option (`-derivedDataPath dir`), last one wins. */
export function singleDashValue(args, ...names) {
  let found = null;
  for (let k = 0; k < args.length - 1; k++) {
    if (names.includes(args[k].word)) found = args[k + 1];
  }
  for (const a of args) {
    const name = names.find((n) => a.word.startsWith(`${n}=`));
    if (name) found = { ...a, word: a.word.slice(name.length + 1) };
  }
  return found;
}

export const isRemote = (v) => /^[^/\\]+:/.test(v) && !/^[A-Za-z]:[\\/]/.test(v);
export const isUrl = (v) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v);

/** A path without the slashes at its end. */
function trimmed(v) {
  const text = String(v);
  let end = text.length;
  while (end > 0 && (text[end - 1] === '/' || text[end - 1] === '\\')) end -= 1;
  return text.slice(0, end);
}

const lastPart = (text, between) => {
  const name = text.split(between).pop();
  return name && name !== '.' && name !== '..' ? name : null;
};

/** The last part of a path, or null. */
export const baseName = (v) => lastPart(trimmed(v), /[\\/]/);

/** The folder `git clone` makes when no folder is given: the last part of the URL. */
export const repoNameFromUrl = (url) => lastPart(trimmed(url).replace(/[\\/]\.git$/, '').replace(/\.git$/, ''), /[\\/:]/);
