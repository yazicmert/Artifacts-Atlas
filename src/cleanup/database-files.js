import fs from 'node:fs';
import path from 'node:path';

/**
 * A SQLite database and the files beside it (`-wal`, `-journal`, `-shm`) are one thing: what
 * was written last stands in the side file until the database takes it in. Moving one without
 * the other loses that, or damages the database, so they move together or not at all.
 */
const SIDE_FILE = /-(?:wal|shm|journal)$/;
const CHANGES = ['-wal', '-journal'];

const holdsData = (file) => {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  return Boolean(st?.isFile() && st.size > 0);
};

/**
 * Why a file may not be put back at `destination`, or null. SQLite takes whatever side file
 * stands beside a database for its own: an old one beside a database the app made since, or a
 * new one beside the old database, would damage it. `entry` is the file's record, `replaces`
 * whether a file in its place makes way, and `partOf` the record of another file moved in the same
 * batch by its original path.
 */
export function whyNotPutBack({ entry, destination, replaces, partOf }) {
  const base = databaseOf(entry.originalPath);
  if (!base) {
    // Where something stands in its place, nothing is put there unless the user chose to replace it
    if (!replaces && fs.lstatSync(destination, { throwIfNoEntry: false })) return null;
    const side = CHANGES.map((end) => destination + end).find(holdsData);
    return side ? `RESTORE_DATABASE_IN_USE: ${path.basename(side)} there holds changes of another database of that name. Quit the app, then try again.` : null;
  }
  const own = partOf(base);
  const name = path.basename(base);
  const there = fs.lstatSync(base, { throwIfNoEntry: false });
  if (!there) return own?.status === 'QUARANTINED' ? `RESTORE_DATABASE_FIRST: put back ${name} first; this file belongs to it.` : null;
  // Beside its own database only, as it was put back
  const same = !(replaces && holdsData(destination)) && own?.status === 'RESTORED' && there.isFile() && there.size === own.sizeBytes && there.mtimeMs <= Date.parse(own.restoredAt) + 1000;
  return same ? null : `RESTORE_DATABASE_CHANGED: ${name} there is not the database this file belongs to, and would be damaged by it. It stays in the Quarantine.`;
}

/** The database a side file stands beside, by path, or null when the file is none. */
export const databaseOf = (file) => (SIDE_FILE.test(file) ? file.replace(SIDE_FILE, '') : null);

/** Looks at a folder once, however many of its files are asked about. */
export function databaseChecker() {
  const names = new Map();
  const inFolder = (dir) => {
    if (!names.has(dir)) {
      let list = new Set();
      try {
        list = new Set(fs.readdirSync(dir));
      } catch {
        // Cannot be listed: every file is checked again before it moves
      }
      names.set(dir, list);
    }
    return names.get(dir);
  };
  /**
   * The parts of a file's database that would be left behind when only `moving` (paths) move:
   * the database of a side file, or a side file that still holds changes.
   */
  const leftBehind = (file, moving) => {
    const dir = path.dirname(file);
    const name = path.basename(file);
    const there = inFolder(dir);
    if (SIDE_FILE.test(name)) {
      const base = name.replace(SIDE_FILE, '');
      if (!there.has(base)) return [];
      return moving.has(path.join(dir, base)) ? [] : [base];
    }
    return CHANGES.map((end) => name + end).filter((side) => there.has(side) && !moving.has(path.join(dir, side)) && holdsData(path.join(dir, side)));
  };
  /** The side files that stand beside a database now, by path. */
  const sidesOf = (file) => {
    const dir = path.dirname(file);
    const name = path.basename(file);
    if (SIDE_FILE.test(name)) return [];
    return CHANGES.filter((end) => inFolder(dir).has(name + end)).map((end) => path.join(dir, name + end));
  };
  return { leftBehind, sidesOf };
}

/** Splits files into those that may move and those whose database would be torn apart. */
export function keepDatabasesWhole(files, pathOf = (f) => f) {
  const { leftBehind } = databaseChecker();
  const moving = new Set(files.map(pathOf));
  const torn = [];
  let whole = files;
  // One part that stays keeps the others, so this is asked again until nothing changes
  for (;;) {
    const next = [];
    const before = torn.length;
    for (const file of whole) {
      const left = leftBehind(pathOf(file), moving);
      if (left.length) torn.push({ file, left });
      else next.push(file);
    }
    if (torn.length === before) return { whole, torn };
    for (const t of torn.slice(before)) moving.delete(pathOf(t.file));
    whole = next;
  }
}

export function databaseReason(name, left) {
  return SIDE_FILE.test(name)
    ? `This file belongs to the database ${left[0]} and can hold its latest changes, so it is not moved without it.`
    : `This database's latest changes are still in ${left[0]}. Quit the app, which takes them in, then scan again.`;
}
