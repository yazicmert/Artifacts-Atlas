/** The story of one file, and of the files several apps changed, from the changes in the data. Pure. */
import { isRun } from './notes.js';

/** Behind another app's stretch, an app goes on with its own only this soon. */
const STRETCH_GAP = 6 * 3600000;

const listIn = (map, key) => map.get(key) || map.set(key, []).get(key);
const byTime = (a, b) => a.at - b.at || a.prompt - b.prompt;

/** What a prompt ran after its last change of the file. */
function runAfter({ parts }, file) {
  const at = parts.findLastIndex((x) => x.kind === 'change' && x.files.includes(file));
  const run = at < 0 ? null : parts.slice(at + 1).findLast(isRun);
  return run ? { kind: run.kind, failed: run.failed > 0, ...(run.untold ? { untold: true } : {}) } : null;
}

/** One prompt in a file's story; changed it, another app did, and changed it again: told each time, in its place. */
function fileEntries(p, prompt, file) {
  const link = p.files.find((f) => f.file === file && f.changed) || null;
  const tried = (p.tried || []).find((t) => t.file === file)?.n || 0;
  if (!link && !tried) return [];
  const turns = link?.turns || [[link ? link.at : p.timed ? p.time : null]];
  const inParts = turns.length > 1;
  return turns.map(([at, until], k) => {
    const ends = k === turns.length - 1;
    return {
      prompt,
      app: p.app,
      at,
      link: inParts ? { ...link, lines: null } : link,
      tried: ends ? tried : 0,
      run: ends ? runAfter(p.path, file) : null,
      again: k > 0,
      ends,
      ...(inParts ? { until } : {})
    };
  });
}

/**
 * A file's story: the prompts that changed it, or tried to, from the first to the last, in
 * chapters that end where another app took over. With several apps, those without a time stand
 * apart (`undated`): which came first is not recorded.
 */
export function fileStory(net, file) {
  const entries = net.prompts.flatMap((p, i) => fileEntries(p, i, file));
  const several = new Set(entries.map((e) => e.app)).size > 1;
  const undated = several ? entries.filter((e) => e.at === null) : [];
  const told = entries.filter((e) => !undated.includes(e));
  // Two chats at work at once: by when each changed it, where that is known of all
  if (several || told.every((e) => e.at !== null)) told.sort(byTime);
  const chapters = [];
  for (const e of told) {
    if (chapters.at(-1)?.app !== e.app) chapters.push({ app: e.app, entries: [] });
    chapters.at(-1).entries.push(e);
  }
  return { chapters, undated, several, count: entries.length };
}

const turnsOf = (link) => link.turns || (link.at === null ? [] : [[link.at, link.at]]);

/** When each of the files was changed, and by which app: file → [{ at, app }]. */
function changesOf(net, shared) {
  const changes = new Map();
  for (const p of net.prompts) {
    for (const l of p.files) {
      if (l.changed && shared.has(l.file)) for (const [at] of turnsOf(l)) listIn(changes, l.file).push({ at, app: p.app });
    }
  }
  return changes;
}

/** What a prompt did to those files, cut where another app changed one of them between two of its own changes. */
function promptParts(p, prompt, links, tried, changes) {
  const did = links.flatMap((l) => turnsOf(l).map(([at, until], k, all) => ({ ...l, at, until, lines: all.length > 1 ? null : l.lines }))).sort((a, b) => a.at - b.at);
  if (!did.length) return [{ prompt, app: p.app, links, tried, at: links.length || !p.timed ? null : p.time, again: false, ends: true }];
  const others = links.flatMap((l) => changes.get(l.file).filter((c) => c.app !== p.app).map((c) => c.at));
  const parts = [];
  for (const l of did) {
    const last = parts.at(-1)?.links.at(-1);
    if (!last || others.some((at) => at > last.at && at <= l.at)) parts.push({ prompt, app: p.app, links: [], tried: [], at: l.at, again: parts.length > 0, ends: false });
    parts.at(-1).links.push(l);
  }
  Object.assign(parts.at(-1), { tried, ends: true });
  return parts;
}

function sharedEntries(net, shared) {
  const changes = changesOf(net, shared);
  return net.prompts.flatMap((p, i) => {
    const links = p.files.filter((f) => f.changed && shared.has(f.file));
    const tried = (p.tried || []).filter((t) => shared.has(t.file));
    return links.length || tried.length ? promptParts(p, i, links, tried, changes) : [];
  });
}

/** Entries told one after the other: the stretches of work they make, and which files passed from app to app. */
class Telling {
  constructor(net) {
    this.net = net;
    this.scenes = [];
    this.changes = new Map(); // file → its changes so far: { app, scene, n, until }
    this.passes = new Map(); // file → how often it passed
    this.ways = new Map(); // from one app to another → how often, how soon
  }

  add(entry, n) {
    const scene = this.sceneFor(entry, n);
    scene.entries.push(entry);
    for (const link of entry.links) this.change(scene, link, n);
  }

  /** Its app's last stretch, unless another app changed one of its files since that began; else a new one. */
  sceneFor(entry, n) {
    const { app, at } = entry;
    const { project } = this.net.prompts[entry.prompt];
    const files = [...entry.links, ...entry.tried].map((x) => x.file);
    const own = this.scenes.findLast((s) => s.app === app && s.project === project);
    const isTaken = (file) => (this.changes.get(file) || []).some((c) => c.app !== app && c.n > own.n);
    if (own && !files.some(isTaken) && (own === this.scenes.at(-1) || at - own.to <= STRETCH_GAP)) return own;
    const scene = { app, project, n, from: at, to: at, entries: [], files: [], took: [], gap: null };
    this.scenes.push(scene);
    return scene;
  }

  change(scene, { file, at, until }, n) {
    const before = listIn(this.changes, file);
    const last = before.at(-1);
    if (last && last.app !== scene.app) this.pass(scene, file, last, Math.max(0, at - last.until));
    before.push({ app: scene.app, scene: this.scenes.indexOf(scene), n, until });
    scene.to = Math.max(scene.to, until);
    if (!scene.files.includes(file)) scene.files.push(file);
  }

  /** The stretch takes a file over from the app that changed it last, `wait` after that. */
  pass(scene, file, last, wait) {
    const took = scene.took.find((t) => t.scene === last.scene);
    if (took) took.files.push(file);
    else scene.took.push({ scene: last.scene, app: last.app, files: [file] });
    scene.gap ??= wait;
    this.passes.set(file, (this.passes.get(file) || 0) + 1);
    const key = `${last.app}-${scene.app}`;
    const way = this.ways.get(key) || { from: last.app, to: scene.app, count: 0, soonest: Infinity, latest: 0 };
    this.ways.set(key, { ...way, count: way.count + 1, soonest: Math.min(way.soonest, wait), latest: Math.max(way.latest, wait) });
  }

  /** The apps in the order they had a file. */
  turns(file) {
    return (this.changes.get(file) || []).map((c) => c.app).filter((app, i, all) => app !== all[i - 1]);
  }
}

/**
 * The story of the files several apps changed: stretches of work by one app (`scenes`), oldest
 * first, and what each took over from another. A prompt joins its app's last stretch unless
 * another app changed one of its files since that began; behind another app's stretch, only
 * within a few hours. A prompt whose time is not recorded has no place in it (`undated`).
 * Apps can work at the same time: a prompt is told in parts (`again`, `ends`) where another app
 * changed one of its files between two of its own changes, so who took over from whom holds.
 */
export function projectStory(net) {
  const shared = new Set(net.meetings.flatMap((m) => m.files));
  const entries = sharedEntries(net, shared);
  const telling = new Telling(net);
  entries.filter((e) => e.at !== null).sort(byTime).forEach((e, n) => telling.add(e, n));
  const handovers = [...telling.ways.values()].sort((a, b) => b.count - a.count || a.from - b.from || a.to - b.to);
  return {
    scenes: telling.scenes,
    undated: entries.filter((e) => e.at === null),
    // The files to follow: those that passed most, each with the apps in the order they had it
    files: [...shared]
      .map((file) => ({ file, passes: telling.passes.get(file) || 0, turns: telling.turns(file) }))
      .sort((a, b) => b.passes - a.passes || a.file - b.file),
    handovers,
    count: net.meetings.reduce((sum, m) => sum + m.count, 0),
    passes: handovers.reduce((n, h) => n + h.count, 0)
  };
}
