/**
 * Which of the scanned applications is at work now, for the summary in the menu bar or beside the
 * clock (AGENTS.md rule 7). Only while the user has it on. It is told from the application's own
 * folders, those its last scan read: the system says which files there were written, their place
 * and name say whether one is a session record (record-paths.js), and `lstat` says whether it is a
 * file and when it was made. No file is opened, no project is watched and no process is looked at.
 *
 * What it writes for the summary (`live.json`) holds names of applications, times and counts, never
 * a path. Nothing else is kept, and it changes nothing: no scan, no label, no file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { outermost } from './folder-follow.js';

export const LIVE_FILE = 'live.json';
/** Files written are looked at together, this long after the first. */
const LOOK_MS = 500;
/** While things go on the file is written this often; when an application starts, at once. */
const WRITE_MS = 5000;
/** Written again without news, so the summary can tell that someone is still looking. */
const ALIVE_MS = 60000;
/** An application whose record was written within this time is at work. */
export const WORKING_MS = 60000;
/** Times an earlier run left are taken over when it ended this short a time ago. */
const TAKE_OVER_MS = 10 * 60000;
const MAX_PENDING = 20000;
const MAX_FILES = 100000;

/** Laid beside a database by whoever opens it, also to read. */
const isDatabaseSide = (filePath) => /-(shm|journal)$/.test(filePath);

export class LiveActivity {
  /**
   * @param {Object} o
   * @param {{name: string, bundleId: string|null, twin?: number|null, folders: string[], isRecord: Function, left?: boolean}[]} o.apps
   *   `left`: not watched, because the system would ask or Linux would start
   * @param {(folder: string) => string|null} [o.realPath] where a folder really is; null: not watched
   * @param {string} o.dataDir where `live.json` goes; never watched itself
   */
  constructor({ apps, dataDir, realPath = (folder) => folder, watch = fs.watch, now = Date.now, lookMs = LOOK_MS, writeMs = WRITE_MS, aliveMs = ALIVE_MS }) {
    this.dataDir = dataDir;
    this.realPath = realPath;
    this.now = now;
    this.lookMs = lookMs;
    this.writeMs = writeMs;
    this.startedAt = now();
    this.watchers = [];
    const before = readLive(dataDir);
    const recent = before && this.startedAt - Date.parse(before.at) < TAKE_OVER_MS ? before.apps : [];
    this.apps = apps.map(({ name, bundleId = null, twin = null, folders, isRecord, left = false }) => {
      const was = recent.find((a) => a.name === name && (a.bundleId || null) === bundleId && (a.twin ?? null) === twin);
      const app = { name, bundleId, twin, isRecord, recordAt: Date.parse(was?.recordAt || '') || null, records: new Map(), files: new Set(), made: 0, more: false, pending: new Set(), watched: false };
      if (!left) for (const folder of outermost(folders)) this.follow(app, folder, watch);
      return app;
    });
    this.write();
    this.alive = setInterval(() => this.write(), aliveMs);
    this.alive.unref?.();
  }

  follow(app, folder, watch) {
    try {
      const real = this.realPath(folder);
      if (!real || !fs.lstatSync(real).isDirectory()) return;
      const watcher = watch(real, { recursive: true, persistent: false }, (_event, name) => {
        if (!name) return;
        const filePath = path.join(folder, String(name));
        if (filePath === this.dataDir || filePath.startsWith(this.dataDir + path.sep)) return;
        if (app.pending.size >= MAX_PENDING) app.more = true;
        else app.pending.add(filePath);
        this.lookTimer ??= setTimeout(() => this.look(), this.lookMs);
        this.lookTimer.unref?.();
      });
      watcher.on('error', () => watcher.close());
      this.watchers.push(watcher);
      app.watched = true;
    } catch {
      // A folder that went, or one the system does not watch: the others say what they can
    }
  }

  look() {
    clearTimeout(this.lookTimer);
    this.lookTimer = null;
    const now = this.now();
    let started = false;
    let changed = false;
    for (const app of this.apps) {
      const paths = [...app.pending];
      app.pending.clear();
      for (const filePath of paths) {
        const st = statOf(filePath);
        // Read, renamed or removed is not written; a database opened to read leaves empty files
        if (!st?.isFile() || !st.size || isDatabaseSide(filePath) || st.mtimeMs < this.startedAt - 2000) continue;
        changed = true;
        if (app.files.size >= MAX_FILES) app.more = true;
        else if (!app.files.has(filePath)) {
          app.files.add(filePath);
          if (st.birthtimeMs >= this.startedAt) app.made += 1;
        }
        const record = app.isRecord(filePath);
        if (!record) continue;
        if (!app.recordAt || now - app.recordAt > WORKING_MS) started = true;
        app.recordAt = now;
        app.records.set(record.session, now);
      }
      for (const [session, at] of app.records) if (now - at > WORKING_MS) app.records.delete(session);
    }
    if (started) this.write();
    else if (changed && !this.writeTimer) {
      this.writeTimer = setTimeout(() => this.write(), this.writeMs);
      this.writeTimer.unref?.();
    }
  }

  view() {
    const iso = (at) => (at ? new Date(at).toISOString() : null);
    return {
      version: 1,
      at: iso(this.now()),
      // The files are counted from here on
      since: iso(this.startedAt),
      apps: this.apps.map((a) => ({
        name: a.name,
        bundleId: a.bundleId,
        twin: a.twin,
        watched: a.watched,
        recordAt: iso(a.recordAt),
        // Where one file holds many sessions they cannot be told apart
        sessions: a.records.has(null) ? 0 : a.records.size,
        files: a.files.size,
        newFiles: a.made,
        atLeast: a.more
      }))
    };
  }

  write() {
    clearTimeout(this.writeTimer);
    this.writeTimer = null;
    if (this.closed) return;
    const file = path.join(this.dataDir, LIVE_FILE);
    try {
      fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(this.view()), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(`${file}.${process.pid}.tmp`, file);
    } catch {
      // The summary shows nothing live until the next time
      fs.rmSync(`${file}.${process.pid}.tmp`, { force: true });
    }
  }

  /** The file stays for whoever goes on; the summary takes no notice of one that is not renewed. */
  close() {
    if (this.closed) return;
    this.write();
    this.closed = true;
    clearTimeout(this.lookTimer);
    clearInterval(this.alive);
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }
}

function statOf(filePath) {
  try {
    return fs.lstatSync(filePath, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
}

function readLive(dataDir) {
  try {
    const live = JSON.parse(fs.readFileSync(path.join(dataDir, LIVE_FILE), 'utf8'));
    return live?.version === 1 && Array.isArray(live.apps) ? live : null;
  } catch {
    return null;
  }
}

export const removeLive = (dataDir) => fs.rmSync(path.join(dataDir, LIVE_FILE), { force: true });
