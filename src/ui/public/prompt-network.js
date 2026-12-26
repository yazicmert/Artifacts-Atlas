/**
 * The Network view: prompts, the files each looked at and changed, and the later prompts that
 * came back to them. Rows are real buttons and the links are curves drawn between them, so no
 * label can lie on another and the keyboard and a screen reader reach everything. The data is
 * worked out in src/insights/prompt-network.js; prompt text is shown here and kept nowhere.
 *
 * It opens on the newest prompts (network-latest.js). With several apps each row names its app, and
 * the story of the files they both changed is a click away. A file opened is one story from top to bottom: which app changed it
 * with which prompt, what did not work, and where another app took over.
 */
import { createChangePanel, sideFor } from './change-panel.js';
import { createChangeView } from './change-view.js';
import { STEP_WAIT, createFileHistory, historyFiles, historySteps } from './file-history.js';
import { afterNote, beforeNote, chainEnd, laterPrompts, promptChain } from './network-chain.js';
import { copyResume, noResumeText, resumeButton, resumeWhere, undoOfChange, undoText, unfinishedReasons } from './network-continue.js';
import { HANDED_ROWS, PASS_ROWS, QUIET_ROWS, handedNote, handedSummary, handedTo, openedNote, wroteNote } from './network-handed.js';
import { CHAT_ROWS, MIN_COLUMNS, columnText, knewText, knowledgeChart, knowledgeText } from './network-knowledge.js';
import { LATEST_FILES, LATEST_ROWS, latestNotes, latestWork } from './network-latest.js';
import { markedHtml, momentsOf, reasoningHtml, stepPanels } from './network-reasoning.js';
import { mountVortex } from './network-vortex.js';
import { RESULT_ROWS, matchRanges, searchNetwork, wordsOf } from './network-search.js';
import { SKILL_ROWS, skillNote, skillSummary, useNote } from './network-skills.js';

export const PROMPTS_PER_PAGE = 16;
export const FILES_PER_PAGE = 22;
/** As much of a prompt as the window gets (EXCERPT_CHARS in src/insights/prompt-network.js). */
const EXCERPT_CHARS = 280;
const SIDE_ROWS = 10;
const STEP_ROWS = 8;
const PATH_ROWS = 14;
const PATH_FILES = 6;
const WORK_ROWS = 8;
const STORY_ROWS = 24;
const STORY_SCENES = 12;
const STORY_FILES = 6;
const TOP_FILES = 6;
const CHAIN_ROWS = 5;
const PLACE_ROWS = 4;
const MIN_WORKS = 5;
/** Behind another app's stretch, an app goes on with its own only this soon. */
const STRETCH_GAP = 6 * 3600000;
/** Lanes with a color of their own; the icon and the name say which app it is. */
const LANE_COLORS = 6;
const RUN_WORDS = { test: ['ran tests', 'tests'], build: ['ran a build', 'a build'], check: ['ran a code check', 'a code check'] };
/** The last run of a piece of work, in words. */
const runAtEnd = (r) => (!r ? '' : r.failed ? `${RUN_WORDS[r.kind][1]} at the end ended with an error` : `${RUN_WORDS[r.kind][0]} at the end${r.untold ? ', result not recorded' : ''}`);
const SVG_NS = 'http://www.w3.org/2000/svg';

/** The prompts of a page and the files they share it with, in an order that crosses few links. */
export function networkPage(net, page = 0) {
  // Newest on top; a prompt that only touched hubs has no link to draw
  // (in a small project every file can be one: then they are what there is to draw)
  const hubsDrawn = !net.prompts.some((p) => p.files.some((f) => !net.files[f.file].hub));
  const draws = (f) => hubsDrawn || !net.files[f.file].hub;
  const drawn = net.prompts.map((p, i) => i).filter((i) => net.prompts[i].files.some(draws)).reverse();
  const prompts = drawn.slice(page * PROMPTS_PER_PAGE, (page + 1) * PROMPTS_PER_PAGE);
  const row = new Map(prompts.map((p, r) => [p, r]));
  const touched = new Map();
  for (const p of prompts) {
    for (const f of net.prompts[p].files) {
      if (!draws(f)) continue;
      const t = touched.get(f.file) || touched.set(f.file, { changed: 0, links: 0, rows: 0 }).get(f.file);
      t.links += 1;
      t.rows += row.get(p);
      if (f.changed) t.changed += 1;
    }
  }
  // Those that join prompts first, then those that were changed
  const ranked = [...touched].sort((a, b) => b[1].links - a[1].links || b[1].changed - a[1].changed || a[0] - b[0]);
  const files = ranked.slice(0, FILES_PER_PAGE).sort((a, b) => a[1].rows / a[1].links - b[1].rows / b[1].links || a[0] - b[0]).map(([f]) => f);
  return { prompts, files, moreFiles: ranked.length - files.length, hubsDrawn, onlyHubs: net.prompts.filter((p) => p.files.length).length - drawn.length, pages: Math.max(1, Math.ceil(drawn.length / PROMPTS_PER_PAGE)) };
}

/** What a prompt built on, and which later ones came back to what it left. */
export function promptNeighbours(net, index) {
  const files = [...net.prompts[index].files].sort((a, b) => Number(net.files[a.file].hub) - Number(net.files[b.file].hub));
  return {
    // A file it looked at and then changed stands on the side of what came out, marked
    read: files.filter((f) => f.read && !f.changed),
    // The most changed first, where the lines are known
    changed: files.filter((f) => f.changed).sort((a, b) => (b.lines || 0) - (a.lines || 0)),
    before: net.steps.filter((s) => s.to === index).sort((a, b) => b.from - a.from),
    after: net.steps.filter((s) => s.from === index).sort((a, b) => a.to - b.to)
  };
}

export function fileNeighbours(net, file) {
  const links = net.prompts.flatMap((p, i) => p.files.filter((f) => f.file === file).map((f) => ({ prompt: i, ...f })));
  return { read: links.filter((l) => !l.changed), changed: links.filter((l) => l.changed) };
}

/**
 * A file's story: the prompts that changed it, or tried to, from the first to the last, in
 * chapters that end where another app took over. With several apps, those without a time stand
 * apart (`undated`): which came first is not recorded.
 */
export function fileStory(net, file) {
  const entries = [];
  net.prompts.forEach((p, i) => {
    const link = p.files.find((f) => f.file === file && f.changed) || null;
    const tried = (p.tried || []).find((t) => t.file === file)?.n || 0;
    if (!link && !tried) return;
    // What it ran after its last change of the file
    const parts = p.path.parts;
    const at = parts.findLastIndex((x) => x.kind === 'change' && x.files.includes(file));
    const run = at < 0 ? null : parts.slice(at + 1).findLast((x) => RUN_WORDS[x.kind]) || null;
    // Changed it, another app did, and changed it again: told each time, in its place
    const turns = link?.turns || [[link ? link.at : p.timed ? p.time : null]];
    turns.forEach(([when, until], k) => {
      const ends = k === turns.length - 1;
      entries.push({ prompt: i, app: p.app, at: when, link: link && turns.length > 1 ? { ...link, lines: null } : link, tried: ends ? tried : 0, run: ends && run ? { kind: run.kind, failed: run.failed > 0, ...(run.untold ? { untold: true } : {}) } : null, again: k > 0, ends, ...(link && turns.length > 1 ? { until } : {}) });
    });
  });
  const several = new Set(entries.map((e) => e.app)).size > 1;
  const undated = several ? entries.filter((e) => e.at === null) : [];
  const told = entries.filter((e) => !undated.includes(e));
  // Two chats at work at once: by when each changed it, where that is known of all
  if (several || told.every((e) => e.at !== null)) told.sort((a, b) => a.at - b.at || a.prompt - b.prompt);
  const chapters = [];
  for (const e of told) {
    if (chapters.at(-1)?.app !== e.app) chapters.push({ app: e.app, entries: [] });
    chapters.at(-1).entries.push(e);
  }
  return { chapters, undated, several, count: entries.length };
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
  const undated = [];
  const entries = [];
  const turnsOf = (l) => l.turns || (l.at === null ? [] : [[l.at, l.at]]);
  const begun = new Map();
  for (const p of net.prompts) for (const l of p.files) if (l.changed && shared.has(l.file)) for (const [at] of turnsOf(l)) (begun.get(l.file) || begun.set(l.file, []).get(l.file)).push({ at, app: p.app });
  net.prompts.forEach((p, prompt) => {
    const links = p.files.filter((f) => f.changed && shared.has(f.file));
    const tried = (p.tried || []).filter((t) => shared.has(t.file));
    if (!links.length && !tried.length) return;
    const did = links.flatMap((l) => turnsOf(l).map(([at, until], k, all) => ({ ...l, at, until, lines: all.length > 1 ? null : l.lines }))).sort((a, b) => a.at - b.at);
    if (!did.length) {
      const e = { prompt, app: p.app, links, tried, at: links.length || !p.timed ? null : p.time, again: false, ends: true };
      (e.at === null ? undated : entries).push(e);
      return;
    }
    const others = links.flatMap((l) => begun.get(l.file).filter((c) => c.app !== p.app).map((c) => c.at));
    const parts = [];
    for (const l of did) {
      const last = parts.at(-1)?.links.at(-1);
      if (!last || others.some((at) => at > last.at && at <= l.at)) parts.push({ prompt, app: p.app, links: [], tried: [], at: l.at, again: parts.length > 0, ends: false });
      parts.at(-1).links.push(l);
    }
    Object.assign(parts.at(-1), { tried, ends: true });
    entries.push(...parts);
  });
  entries.sort((a, b) => a.at - b.at || a.prompt - b.prompt);
  const scenes = [];
  const changes = new Map();
  const passes = new Map();
  const ways = new Map();
  for (const [n, e] of entries.entries()) {
    const files = [...e.links.map((l) => l.file), ...e.tried.map((t) => t.file)];
    const project = net.prompts[e.prompt].project;
    let scene = scenes.findLast((s) => s.app === e.app && s.project === project);
    const since = scene && files.some((f) => (changes.get(f) || []).some((c) => c.app !== e.app && c.n > scene.n));
    if (!scene || since || (scene !== scenes.at(-1) && e.at - scene.to > STRETCH_GAP)) {
      scene = { app: e.app, project, n, from: e.at, to: e.at, entries: [], files: [], took: [], gap: null };
      scenes.push(scene);
    }
    const k = scenes.indexOf(scene);
    scene.entries.push(e);
    for (const l of e.links) {
      scene.to = Math.max(scene.to, l.until);
      const before = changes.get(l.file) || changes.set(l.file, []).get(l.file);
      const last = before.at(-1);
      if (last && last.app !== e.app) {
        const took = scene.took.find((t) => t.scene === last.scene) || scene.took[scene.took.push({ scene: last.scene, app: last.app, files: [] }) - 1];
        took.files.push(l.file);
        scene.gap ??= Math.max(0, l.at - last.until);
        passes.set(l.file, (passes.get(l.file) || 0) + 1);
        const key = `${last.app}-${e.app}`;
        const way = ways.get(key) || ways.set(key, { from: last.app, to: e.app, count: 0, soonest: Infinity, latest: 0 }).get(key);
        const wait = Math.max(0, l.at - last.until);
        Object.assign(way, { count: way.count + 1, soonest: Math.min(way.soonest, wait), latest: Math.max(way.latest, wait) });
      }
      before.push({ app: e.app, scene: k, n, until: l.until });
      if (!scene.files.includes(l.file)) scene.files.push(l.file);
    }
  }
  // The files to follow: those that passed most, each with the apps in the order they had it
  const files = [...shared]
    .map((file) => ({ file, passes: passes.get(file) || 0, turns: (changes.get(file) || []).map((c) => c.app).filter((a, i, all) => a !== all[i - 1]) }))
    .sort((a, b) => b.passes - a.passes || a.file - b.file);
  // From which app to which, how often a file passed and how soon
  const handovers = [...ways.values()].sort((a, b) => b.count - a.count || a.from - b.from || a.to - b.to);
  return { scenes, undated, files, handovers, count: net.meetings.reduce((sum, m) => sum + m.count, 0), passes: handovers.reduce((n, h) => n + h.count, 0) };
}

/** What a stretch of work came to, in words. */
export function sceneNote(net, scene) {
  const links = scene.entries.flatMap((e) => e.links);
  const lines = links.every((l) => l.lines) ? links.reduce((n, l) => n + l.lines, 0) : 0;
  const tries = scene.entries.reduce((n, e) => n + e.tried.reduce((m, t) => m + t.n, 0), 0);
  const last = scene.entries.at(-1);
  const p = net.prompts[last.prompt];
  const own = new Set(last.links.map((l) => l.file));
  const at = p.path.parts.findLastIndex((x) => x.kind === 'change' && x.files.some((f) => own.has(f)));
  const run = at < 0 || !last.ends ? null : p.path.parts.slice(at + 1).findLast((x) => RUN_WORDS[x.kind]) || null;
  const fixes = scene.entries.slice(1).filter((e) => !e.again && net.prompts[e.prompt].correction).length;
  return [
    lines ? `${lines.toLocaleString('en-US')} ${lines === 1 ? 'line' : 'lines'} changed` : '',
    links.length && links.every((l) => l.likely) ? likelyWord({ whose: links.every((l) => l.whose === links[0].whose) ? links[0].whose : null }) : '',
    !tries ? '' : tries === 1 ? 'one try to change a file ended with an error' : `${tries} tries to change a file ended with an error`,
    fixes ? `${fixes} ${fixes === 1 ? 'prompt seems a correction' : 'prompts seem corrections'}` : '',
    runAtEnd(run),
    scene.entries[0].again && !p.unread ? 'still the prompt from before' : '',
    p.interrupted && last.ends ? 'you stopped it' : ''
  ].filter(Boolean).join(' · ');
}

/** How long after, in words. */
export function laterText(ms) {
  const min = Math.round(ms / 60000);
  const [n, unit] = min < 60 ? [min, 'minute'] : min < 60 * 36 ? [Math.round(min / 60), 'hour'] : [Math.round(min / 1440), 'day'];
  return n < 1 ? 'right after' : `${n} ${unit}${n === 1 ? '' : 's'} later`;
}

/** A length of time by itself, in words. */
export const spanText = (ms) => (ms < 30000 ? 'under a minute' : laterText(ms).replace(/ later$/, ''));

const percent = (n, of) => (n === of ? '100%' : n / of > 0.99 ? 'over 99%' : n && n / of < 0.01 ? 'under 1%' : `${Math.round((n / of) * 100)}%`);

/**
 * The view's numbers as they are shown: a figure, what it counts, and what opens under it.
 * One without anything to say is left out; fewer than two are not shown at all.
 */
export function networkFigures(net, story) {
  const { files, again, reach, places, work } = net.stats;
  const num = (n) => n.toLocaleString('en-US');
  const out = [];
  if (files.again) out.push({ key: 'files', value: `${num(files.again)} of ${num(files.total)}`, label: 'files were changed by more than one prompt' });
  if (again.typicalMs !== null) out.push({ key: 'again', value: again.typicalMs < 30000 ? 'Right after' : spanText(again.typicalMs), label: 'typically between one change of a file and the next' });
  if (reach.prompts) out.push({ key: 'reach', value: `${num(reach.typical)} ${reach.typical === 1 ? 'file' : 'files'}`, label: 'changed by a typical prompt that changed any' });
  if (places?.total) out.push({ key: 'places', value: `${num(places.total)} ${places.total === 1 ? 'place' : 'places'}`, label: `in files ${places.total === 1 ? 'was' : 'were'} changed by more than one prompt` });
  // Of only a few it would say nothing
  if (work?.total >= MIN_WORKS) out.push({ key: 'work', value: `${num(work.one)} of ${num(work.total)}`, label: 'pieces of work that changed files had one prompt' });
  const passed = story?.passes || 0;
  if (passed) out.push({ key: 'apps', value: passed === 1 ? 'Once' : passed === 2 ? 'Twice' : `${num(passed)} times`, label: 'a file passed from one app to another' });
  return out.length > 1 ? out : [];
}

/** The parts of a file each prompt changed last: prompt → [[first line, last line], …]. */
export function lineRanges(lines) {
  const out = new Map();
  let at = 1;
  for (const { n, prompt } of lines.runs) {
    if (prompt !== null) (out.get(prompt) || out.set(prompt, []).get(prompt)).push([at, at + n - 1]);
    at += n;
  }
  return out;
}

/** Lines in words: "line 4", "lines 40–62 and 80", "lines 1–12, 30–31 and 4 more parts". */
export function rangeText(ranges) {
  const num = (n) => n.toLocaleString('en-US');
  const shown = ranges.length > 3 ? ranges.slice(0, 2) : ranges;
  const words = shown.map(([a, b]) => (a === b ? num(a) : `${num(a)}–${num(b)}`));
  if (ranges.length > shown.length) words.push(`${ranges.length - shown.length} more parts`);
  return `${ranges.length === 1 && ranges[0][0] === ranges[0][1] ? 'line' : 'lines'} ${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]}`;
}

/** How much of the file is known, in words. */
export function linesSummary(lines, day) {
  const num = (n) => n.toLocaleString('en-US');
  const some = lines.length === null ? `${num(lines.known)} ${lines.known === 1 ? 'line' : 'lines'}` : lines.known === lines.length ? (lines.length === 1 ? 'its one line' : `all ${num(lines.length)} lines`) : `${num(lines.known)} of ${num(lines.length)} lines`;
  const share = `The last prompt to change it is known for ${some}.${lines.length === null ? ' How long the file is was not recorded.' : ''}`;
  return `${share}${lines.later ? ` This is how the file was after its last change here, ${day}. It was saved again later, so lines may have moved.` : ''}`;
}

/**
 * Of a file chats worked on at the same time (src/insights/at-once.js), in words: who, and what
 * may be wrong here because of it. Empty when there was none.
 */
export function atOnceText(net, i) {
  const f = net.files[i];
  if (!f.atOnce) return '';
  const { apps, chats, loose } = f.atOnce;
  const names = (list) => list.map((a) => net.apps[a].name);
  const join = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);
  const who = apps.length > 1 ? join(names(apps)) : `${chats === 2 ? 'Two' : chats} chats of ${names(apps)[0]}`;
  return [
    `${who} worked on this file at the same time.`,
    loose.length ? `${join(names(loose))} ${loose.length === 1 ? 'does' : 'do'} not record when a file was changed there, so the order below may be wrong.` : '',
    f.lines ? 'One may have written over the other without seeing it, so whose line is whose may be wrong.' : ''
  ].filter(Boolean).join(' ');
}

/** Of a file several apps changed: the apps whose lines are not known, in words. */
export function unplacedText(net, i) {
  const names = (net.files[i].unplaced || []).map((a) => net.apps[a].name);
  if (!names.length) return '';
  return `Which lines ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]} changed is not known here, so lines cannot be told apart by app.`;
}

/** Why a link is only likely: Git put files in place in the same command, or the app's records are only recognised. */
const LIKELY_WHY = { git: 'Git put files in place in the same command', other: 'another command was at work at the same time' };
const likelyWord = (l) => (LIKELY_WHY[l.whose] ? `likely, ${LIKELY_WHY[l.whose]}` : 'likely');

/** What a prompt did to the file, in words. */
export function storyNote(net, e) {
  const p = net.prompts[e.prompt];
  const lines = e.link && e.ends ? net.files[e.link.file]?.lines : null;
  const own = lines ? lineRanges(lines).get(e.prompt) : null;
  const did = !e.link ? 'tried to change it, which ended with an error' : e.link.lines ? `changed it, ${e.link.lines.toLocaleString('en-US')} ${e.link.lines === 1 ? 'line' : 'lines'}` : 'changed it';
  return [
    did + (e.link?.likely ? ` (${likelyWord(e.link)})` : ''),
    own ? `the last to change ${rangeText(own)}` : '',
    e.link && e.tried ? 'one try ended with an error' : '',
    e.run ? (e.run.failed ? `${RUN_WORDS[e.run.kind][1]} after it ended with an error` : `then ${RUN_WORDS[e.run.kind][0]}${e.run.untold ? ', result not recorded' : ''}`) : '',
    e.again && !p.unread ? 'still the same prompt' : '',
    p.interrupted && e.ends ? 'you stopped it' : '',
    p.correction && !e.again ? 'seems a correction' : '',
    e.link?.subagent ? 'by a subagent' : ''
  ].filter(Boolean).join(' · ');
}

/** What the agents of one part did, in words; the files they changed are named beside it. */
export function agentText({ did, calls, files }) {
  if (!did) return '';
  const said = [
    did.looked ? `looked at ${did.looked === 1 ? 'one file' : `${did.looked.toLocaleString('en-US')} files`}` : '',
    ...did.runs.map((r) => (r.failed ? `${RUN_WORDS[r.kind][0]}, which ended with an error` : `${RUN_WORDS[r.kind][0]}${r.untold ? ', result not recorded' : ''}`)),
    did.commands ? `ran ${did.commands === 1 ? 'one other command' : `${did.commands.toLocaleString('en-US')} other commands`}` : '',
    did.web ? 'looked on the web' : '',
    files.length ? 'changed' : ''
  ].filter(Boolean);
  return said.length ? `${calls === 1 ? 'It' : 'They'} ${said.join(' · ')}` : '';
}

/** What a part of a prompt's path says, in words. */
export function pathPartText(part) {
  const n = part.calls;
  const failed = !part.failed ? '' : part.failed === n ? (n === 1 ? 'ended with an error' : `all ${n} ended with an error`) : `${part.failed} of ${n} ended with an error`;
  const untold = part.untold && !part.failed ? `${n === 1 ? 'result' : 'results'} not recorded${part.mixed ? `, ${n === 1 ? 'its command' : part.mixed === 1 ? 'one command' : `${part.mixed} commands`} ended with an error` : ''}` : '';
  const files = part.files.length > 0;
  const said = {
    look: files ? 'Looked at' : 'Searched',
    change: files ? 'Changed' : 'Tried to change a file',
    test: n === 1 ? 'Ran tests' : `Ran tests ${n} times`,
    build: n === 1 ? 'Ran a build' : `Ran a build ${n} times`,
    check: n === 1 ? 'Ran a code check' : `Ran a code check ${n} times`,
    command: n === 1 ? 'Ran a command' : `Ran ${n} commands`,
    agent: n === 1 ? 'Gave work to an agent' : `Gave work to an agent ${n} times`,
    web: n === 1 ? 'Looked on the web' : `Looked on the web ${n} times`
  };
  return { title: said[part.kind] || 'Used a tool', failed, ...(untold ? { untold } : {}) };
}

/**
 * Where a path came back to a file it had changed: from the later part to the last one before
 * it that changed the file, and the files each part changed again.
 */
export function pathReturns(parts) {
  const last = new Map();
  const back = new Map();
  const again = parts.map(() => new Set());
  parts.forEach((part, i) => {
    if (part.kind !== 'change') return;
    for (const f of part.files) {
      if (last.has(f)) {
        again[i].add(f);
        back.set(`${last.get(f)}-${i}`, { from: last.get(f), to: i });
      }
      last.set(f, i);
    }
  });
  return { again, back: [...back.values()] };
}

const curve = (a, b) => {
  const mid = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
};
const arc = (x, y1, y2, reach) => `M${x} ${y1}C${x - reach} ${y1} ${x - reach} ${y2} ${x} ${y2}`;

const shortTokens = (n) => (n >= 999500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)));

/** What is recorded of the model's context at one prompt, in words; empty when nothing is. */
export function contextText(p) {
  const out = [];
  const c = p.context;
  if (c) {
    const size = c.first ?? c.last;
    const share = c.limit ? ` (${Math.round((size / c.limit) * 100)}% of its limit)` : '';
    const more = c.first !== null && c.peak >= size * 1.1 ? `, ${shortTokens(c.peak)} at most while it worked` : '';
    out.push(`The model had ${shortTokens(size)} tokens in front of it${share} ${c.first === null ? 'at the end of its answer' : 'when it began to answer'}${more}.`);
  }
  if (p.compactions) out.push(`Older messages were replaced by a summary ${p.compactions === 1 ? 'once' : p.compactions === 2 ? 'twice' : `${p.compactions} times`} while it worked.`);
  if (p.afterCompaction) out.push('This was the first prompt after older messages were replaced by a summary.');
  return out.join(' ');
}

/** That a prompt was written while the app was still at work, or others while it was at work on this one. */
export function duringText(net, i) {
  const p = net.prompts[i];
  const app = net.apps[p.app].name || 'the app';
  const next = net.prompts.filter((x) => x.during && x.round === i).length;
  const out = [];
  if (p.during) out.push(`You wrote this while ${app} was still at work on an earlier prompt. What it did from then on may be for either: the record does not say which.`);
  if (next) out.push(`You wrote ${next === 1 ? 'another prompt' : `${next} more prompts`} while ${app} was at work on this one. What it did from then on is told with ${next === 1 ? 'that one' : 'those'}.`);
  return out.join(' ');
}

/**
 * `preview` is the place at the side for the change that is shown. `onPreview` is told how it is
 * there: null (not at all), or `{ kept, side(pane, width) }`, the side it covers least at while
 * only the pointer holds it open.
 */
export function createPromptNetworkView({ root, preview, escapeHtml, pluralize, appMark = () => '', loadChange = null, loadReasoning = null, onAllProjects = null, onPreview = () => {}, onWider = () => {} }) {
  let net = null;
  let page = 0;
  let focus = null;
  // Every row of an opened prompt or file, not only the first of each side
  let whole = false;
  // The newest prompts come first; what the apps did between them and the links are a click away
  let story = null;
  let view = 'latest';
  let latestRows = LATEST_ROWS;
  let openOnly = false;
  let allScenes = false;
  let allFiles = false;
  // The number whose details are open, and whether all its files are listed
  let figure = null;
  let allTop = false;
  // How the AI came from the opened prompt to what it did: { prompt, value, failed }, for as long as it is open
  let reasoning = null;
  let vortex = null;
  // Where the page stood when a row was opened, to come back to
  let stood = 0;
  // What is looked for, and which of its lists are shown whole
  let query = '';
  let allFound = new Set();
  const plural = pluralize;
  const day = (t) => (t === null ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
  const many = () => new Set(net.prompts.map((p) => p.project)).size > 1;

  const severalApps = () => net.apps.length > 1;
  const appNames = (list) => list.map((a) => net.apps[a].name).join(' + ');
  const andList = (words) => (words.length > 2 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(' and '));
  /** A text with what was looked for marked in it. */
  const marked = (text) => {
    if (!query) return escapeHtml(text);
    let out = '';
    let last = 0;
    for (const [from, to] of matchRanges(text, wordsOf(query))) {
      out += `${escapeHtml(text.slice(last, from))}<mark class="net-found">${escapeHtml(text.slice(from, to))}</mark>`;
      last = to;
    }
    return out + escapeHtml(text.slice(last));
  };
  const said = (p) => (p.unread ? `<span class="net-text is-unread">${escapeHtml(net.apps[p.app].name)} worked here</span>` : `<span class="net-text">${focus ? escapeHtml(p.text) : marked(p.text)}</span>`);

  const promptRow = (i, { note = '', cls = '', app = severalApps(), when = true, step = null } = {}) => {
    const p = net.prompts[i];
    const changed = p.files.filter((f) => f.changed).length;
    const read = p.files.length - changed;
    const meta = [app && !p.unread ? net.apps[p.app].name : '', !when || (p.unread && !p.timed) ? '' : day(p.time), many() && p.project ? p.project : '', p.during ? 'written while it worked' : '', note || [changed ? `${changed} changed` : '', read ? `${read} looked at` : ''].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-prompt ${cls}" data-prompt="${i}"${step === null ? '' : ` data-at-step="${step}"`}>${said(p)}<span class="net-meta">${escapeHtml(meta)}</span></button>`;
  };
  /** Shows a change in the Preview: what the lines were, and what they became. */
  const changeToggle = (prompt, file, { label = 'Show Change', step = null } = {}) =>
    loadChange && net.files[file].key && !net.prompts[prompt].unread
      ? `<div class="net-change"><button type="button" class="chip-btn net-change-btn" aria-pressed="false" data-change="${prompt}" data-change-file="${file}"${step === null ? '' : ` data-at-step="${step}"`}>${label}</button></div>`
      : '';
  const clock = (t) => (t === null ? '' : new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }));

  const splitName = (name) => {
    const at = name.lastIndexOf('/');
    return { base: name.slice(at + 1), folder: at > 0 ? name.slice(0, at) : '' };
  };
  const fileRow = (i, note = '', cls = '') => {
    const f = net.files[i];
    const { base, folder } = splitName(f.name);
    const gone = f.gone ? 'not there any more' : f.folderGone ? 'its project folder is elsewhere' : '';
    const meta = [note, f.apps.length > 1 ? appNames(f.apps) : '', folder, gone].filter(Boolean).join(' · ');
    return `<button type="button" class="net-row net-file ${cls}" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${escapeHtml(base)}</span>${meta ? `<span class="net-meta">${escapeHtml(meta)}</span>` : ''}</button>`;
  };
  const linkNote = (l) =>
    [
      l.changed ? (l.lines ? `${plural(l.lines, 'line')}` : 'changed') : '',
      l.changed && l.read ? 'looked at too' : '',
      l.likely ? likelyWord(l) : '',
      l.subagent ? 'by a subagent' : ''
    ].filter(Boolean).join(', ');
  const column = (title, rows, more, empty) =>
    `<div class="net-column"><h3 class="net-column-title">${title}</h3>${rows.join('') || `<p class="insight-quiet">${empty}</p>`}${more > 0 ? `<p class="net-more">${plural(more, 'more file')} not drawn</p>` : ''}</div>`;
  const showAll = (hidden) => (hidden > 0 ? `<button type="button" class="chip-btn net-all" data-all>Show ${hidden.toLocaleString('en-US')} More</button>` : '');

  const retentionHtml = () => (net.retention ? `<p class="insight-quiet">Claude Code deletes a session's record ${net.retention.defaultDays} days after it was last used, unless <code>${escapeHtml(net.retention.setting)}</code> in its settings keeps them longer. Changes from a deleted record cannot be shown.</p>` : '');
  const timeOf = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  /** The newest prompts, by day, each with the files it changed: a file shows its lines in the Preview. */
  function latestHtml() {
    const unfinished = new Map((net.unfinished || []).map((u) => [u.prompt, u]));
    if (!unfinished.size) openOnly = false;
    const { days: list, total, more } = latestWork(net, { rows: latestRows, only: openOnly ? [...unfinished.keys()] : null });
    const item = (i) => {
      const p = net.prompts[i];
      const changed = [...p.files].filter((f) => f.changed).sort((a, b) => (b.lines || 0) - (a.lines || 0) || a.file - b.file);
      const looked = p.files.length - changed.length;
      const files = changed.slice(0, LATEST_FILES).map((l) => `<button type="button" class="word-chip net-hub" data-change="${i}" data-change-file="${l.file}" aria-pressed="false" title="${escapeHtml(net.files[l.file].name)}${l.likely ? ' (likely)' : ''}">${escapeHtml(base(l.file))}</button>`).join('');
      const rest = [changed.length > LATEST_FILES ? `and ${plural(changed.length - LATEST_FILES, 'more file')}` : '', !changed.length ? (looked ? `Changed no file, looked at ${looked.toLocaleString('en-US')}` : p.tried?.length ? 'Tried to change a file, which ended with an error' : 'Changed no file') : ''].filter(Boolean).join(' · ');
      const notes = openOnly ? unfinishedReasons(unfinished.get(i)) : latestNotes(p);
      const again = openOnly ? resumeButton(sessionOf(p), i) : '';
      const when = p.timed ? timeOf(p.time) : '';
      return `<li class="net-latest-item">${promptRow(i, { when: false, note: when || 'no recorded time' })}<div class="net-latest-files">${files}${rest ? `<span class="net-meta">${escapeHtml(rest)}</span>` : ''}</div>${notes.length ? `<p class="net-latest-notes">${escapeHtml(notes.join(' · '))}</p>` : ''}${again ? `<div class="net-resume">${again}<div class="net-resume-said" role="status"></div></div>` : ''}</li>`;
    };
    const filter = unfinished.size ? `<button type="button" class="chip-btn net-only-open" data-unfinished aria-pressed="${openOnly}" title="Work whose last test, build or code check ended with an error, or that you stopped">Left Unfinished <span class="insight-num">${unfinished.size.toLocaleString('en-US')}</span></button>` : '';
    const older = net.numbers.notShown;
    return `<div class="net-latest"><div class="net-latest-head"><p class="net-summary">${openOnly ? `${total === 1 ? 'One piece of work seems' : `${total.toLocaleString('en-US')} pieces of work seem`} unfinished, newest first. Some may be done: what you did by hand is not recorded, and which prompts belong together is an estimate.` : `${plural(total, 'prompt')} that looked at or changed files, newest first.`}</p>${filter}</div>
      ${list.map((d) => `<section><h3 class="net-column-title">${escapeHtml(d.title)}</h3><ul>${d.prompts.map(item).join('')}</ul></section>`).join('')}
      ${more ? `<button type="button" class="chip-btn net-all" data-older>Show ${Math.min(more, LATEST_ROWS)} More</button>` : ''}
      <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.${older ? ` ${plural(older, 'older prompt')} with files ${older === 1 ? 'is' : 'are'} not listed.` : ''}</p>${likelyHtml()}${retentionHtml()}</div>`;
  }

  function overviewHtml() {
    const p = networkPage(net, page);
    const hubs = net.files.map((f, i) => [f, i]).filter(([f]) => f.hub).sort((a, b) => b[0].changedBy - a[0].changedBy);
    const n = net.numbers;
    const pager = p.pages > 1
      ? `<div class="net-pager"><button type="button" class="chip-btn" data-page="${page + 1}"${page + 1 >= p.pages ? ' disabled' : ''}>Earlier Prompts</button><span class="net-meta">${page + 1} of ${p.pages}</span><button type="button" class="chip-btn" data-page="${page - 1}"${page === 0 ? ' disabled' : ''}>Later Prompts</button></div>`
      : '';
    const crossed = net.steps.some((s) => s.changed.length && net.prompts[s.from].app !== net.prompts[s.to].app && p.prompts.includes(s.from) && p.prompts.includes(s.to));
    return `${severalApps() && !net.meetings.length ? `<p class="insight-quiet net-meet-none">No file here was changed by more than one of ${escapeHtml(andList(net.apps.map((a) => a.name)))}.</p>` : ''}<p class="net-summary">${n.changing.toLocaleString('en-US')} of ${plural(n.prompts, 'prompt')} changed files, ${plural(n.filesChanged, 'file')} in all.${n.cameBack ? ` ${n.cameBack.toLocaleString('en-US')} came back to a file an earlier prompt had changed${n.hubs && !p.hubsDrawn ? ', those below that most work passes through left out' : ''}.` : ''}</p>
      <div class="net-stage net-overview" data-stage="overview">
        <svg class="net-links" aria-hidden="true"></svg>
        <div class="net-column"><h3 class="net-column-title">Prompts, newest first</h3>${p.prompts.map((i) => promptRow(i)).join('')}</div>
        ${column('Files', p.files.map((i) => fileRow(i)), p.moreFiles, 'No file that is not a hub.')}
      </div>
      ${legendHtml(true, crossed)}${pager}
      ${hubs.length && !p.hubsDrawn ? `<section class="net-hubs"><h3 class="net-column-title">Files most work passes through</h3><p class="insight-quiet">Changed by a fifth of the prompts or more. They would join everything with everything, so they are not drawn above.${p.onlyHubs ? ` ${plural(p.onlyHubs, 'prompt')} touched only these.` : ''}</p><div class="word-chips">${hubs.map(([f, i]) => `<button type="button" class="word-chip net-hub" data-file="${i}">${escapeHtml(f.name)} <span class="insight-num">${f.changedBy}</span></button>`).join('')}</div></section>` : ''}
      ${likelyHtml()}${retentionHtml()}${n.notShown ? `<p class="insight-quiet">The latest ${n.shown.toLocaleString('en-US')} prompts with files; ${n.notShown.toLocaleString('en-US')} earlier ones are only in the numbers.</p>` : ''}`;
  }

  const base = (i) => splitName(net.files[i].name).base;
  const fileLink = (i) => `<button type="button" class="net-inline" data-file="${i}" title="${escapeHtml(net.files[i].name)}">${escapeHtml(base(i))}</button>`;
  const fileList = (list) => {
    const shown = list.length > 3 ? list.slice(0, 2) : list;
    return andList([...shown.map(fileLink), ...(list.length > shown.length ? [`${list.length - shown.length} more`] : [])]);
  };
  /** The apps as lanes, in the order they come in. */
  const lanesOf = (list) => {
    const lanes = [...new Set(list.map((x) => x.app))];
    return { count: lanes.length, at: (app) => lanes.indexOf(app) };
  };
  // By the app, not by its place in this story: the same color wherever it is
  const appInk = (k) => (k < LANE_COLORS ? `var(--series-${k + 1})` : 'var(--ink-3)');
  /** One stretch on the river: the app's mark in its lane, and what it did beside it. */
  const sceneHtml = (lanes, app, key, body, hollow = false) =>
    `<li class="net-scene" data-scene="${key}" data-app="${app}" style="--lane:${lanes.at(app)};--lane-ink:${appInk(app)}"><span class="net-node${hollow ? ' is-hollow' : ''}">${appMark(net.apps[app])}</span><div class="net-scene-body">${body}</div></li>`;
  const riverHtml = (lanes, items, cut = false) => `<div class="net-river${cut ? ' is-cut' : ''}" style="--lanes:${lanes.count}"><svg class="net-links" aria-hidden="true"></svg><ol>${items.join('')}</ol></div>`;
  const days = (from, to) => (day(from) === day(to) ? day(from) : `${day(from)} – ${day(to)}`);

  const views = () => [['latest', 'Latest'], ...(historyFiles(net).length ? [['history', 'File History']] : []), ...(net.knowledge?.length ? [['knowledge', 'What It Knew']] : []), ...(net.handed?.files.length ? [['handed', 'Handed On']] : []), ...(story ? [['story', 'Between Apps']] : []), ...(usedSkills().length ? [['skills', 'Skills']] : []), ['prompts', 'Links and Numbers']];
  const usedSkills = () => (net.skills || []).map((s, i) => i).filter((i) => net.skills[i].uses);
  const skillRow = (i) => `<button type="button" class="net-row net-skill" data-skill="${i}"><span class="net-name">${focus ? escapeHtml(net.skills[i].name) : marked(net.skills[i].name)}</span><span class="net-meta">${escapeHtml(skillNote(net, net.skills[i], plural))}</span></button>`;
  const afterNoteHtml = '<p class="insight-quiet net-story-note">A file counts when it changed after the skill was used and before that prompt ended. That says when, not why; what later prompts did is not counted, and the Preview shows all that a prompt changed in a file.</p>';

  // The columns drawn for each app, for what the pointer is on
  let columns = [];
  /** How each app came to know the project: what every chat opened, for the first time or again. */
  function knowledgeHtml() {
    columns = [];
    const one = (a, k) => {
      const name = net.apps[a.app].name || 'The app';
      const wrote = new Set(a.chats.flatMap((c) => c.wrote.map((w) => w.prompt)));
      const chart = knowledgeChart(a, k, wrote);
      columns.push({ cols: chart.cols, chats: a.chats.length });
      const key = `chats:${k}`;
      const all = [...a.chats].reverse();
      const shown = allFound.has(key) ? all : all.slice(0, CHAT_ROWS);
      const row = (c) => {
        const opened = [c.fresh ? `${c.fresh.toLocaleString('en-US')} for the first time` : '', c.back ? `${c.back.toLocaleString('en-US')} an earlier chat had` : '', c.again ? `${c.again.toLocaleString('en-US')} after a summary` : ''].filter(Boolean);
        const down = [...new Map(c.wrote.map((w) => [w.file, w])).values()];
        const text = `<span class="net-text">${escapeHtml(c.text)}</span><span class="net-meta">${escapeHtml([`Chat ${c.nth + 1}`, c.from === null ? '' : days(c.from, c.to), plural(c.prompts, 'prompt')].filter(Boolean).join(' · '))}</span>`;
        return `<li class="net-latest-item">${c.first === null ? `<div class="net-row is-still">${text}</div>` : `<button type="button" class="net-row net-prompt" data-prompt="${c.first}">${text}</button>`}<p class="net-knew-how">${opened.length ? `Opened ${escapeHtml(andList(opened))}` : 'Opened nothing new to it'}${c.loaded.length ? ` · began with ${escapeHtml(andList(c.loaded.slice(0, 4)))}${c.loaded.length > 4 ? ` and ${c.loaded.length - 4} more` : ''}` : ''}</p>${down.length ? `<div class="net-latest-files"><span class="net-meta">Wrote down</span>${down.map((w) => `<button type="button" class="word-chip net-hub" data-change="${w.prompt}" data-change-file="${w.file}" aria-pressed="false" title="${escapeHtml(net.files[w.file].name)}">${escapeHtml(base(w.file))}</button>`).join('')}</div>` : ''}</li>`;
      };
      return `<section class="net-knew">${net.knowledge.length > 1 ? `<h3 class="net-chapter-app">${appMark(net.apps[a.app])}${escapeHtml(name)}</h3>` : ''}<p class="net-summary">${escapeHtml(knowledgeText(a, name, { days: net.days }))}</p>
        ${chart.cols.length < MIN_COLUMNS ? '' : `<figure class="net-knew-figure">${chart.svg}<figcaption><p class="net-knew-said net-meta" data-said="${k}">Each column is ${chart.cols.some((c) => c.prompts.length > 1) ? 'a prompt or a few' : 'a prompt'}, its height the files its chat had opened by then. Rest the pointer on one, or click it.</p>
        <div class="net-legend"><span><i class="net-knew-key is-fresh"></i>First time</span><span><i class="net-knew-key is-again"></i>Again</span><span><i class="net-knew-key is-open"></i>Opened earlier in this chat</span><span><i class="net-knew-key is-ever"></i>All files opened so far</span>${wrote.size ? '<span><i class="net-knew-key is-wrote"></i>Wrote something down</span>' : ''}</div>${a.earlier ? `<p class="net-more">${plural(a.earlier, 'earlier prompt')} not drawn</p>` : ''}</figcaption></figure>`}
        ${a.reopened.length ? `<h3 class="net-column-title">Opened again by later chats, the most first</h3><div class="word-chips">${a.reopened.map((r) => `<button type="button" class="word-chip net-hub" data-file="${r.file}" title="${escapeHtml(net.files[r.file].name)}">${escapeHtml(base(r.file))}${r.n > 1 ? ` <span class="chip-count">${r.n.toLocaleString('en-US')} times</span>` : ''}</button>`).join('')}</div>` : ''}
        <div class="net-latest"><h3 class="net-column-title">Chats, newest first</h3><ul>${shown.map(row).join('')}</ul></div>${all.length > shown.length ? `<button type="button" class="chip-btn net-all" data-found="${key}">Show ${(all.length - shown.length).toLocaleString('en-US')} More</button>` : ''}</section>`;
    };
    return `${net.knowledge.map(one).join('')}<p class="insight-quiet net-story-note">A new chat begins without what earlier ones had opened, and a summary replaces what was there. What goes on is what was written down, such as instructions, skills or the app's own memory files. This says which files were opened, not what the model understood: it does not learn from a chat. At least this many, as only files the records name are counted, and what only a subagent opened was not in the chat itself.</p>${likelyHtml()}${retentionHtml()}`;
  }

  /** The skills the prompts used, the most used first. */
  function skillsHtml() {
    const used = usedSkills();
    const shown = allFound.has('skills') ? used : used.slice(0, SKILL_ROWS);
    const read = net.skills.filter((s) => !s.uses).map((s) => s.name);
    return `<div class="net-skills"><p class="net-summary">${plural(used.length, 'skill')} used here, the most used first.</p><div class="net-counts">${shown.map(skillRow).join('')}</div>
      ${used.length > shown.length ? `<button type="button" class="chip-btn net-all" data-found="skills">Show ${(used.length - shown.length).toLocaleString('en-US')} More</button>` : ''}
      ${read.length ? `<p class="insight-quiet">Only the file was read, which is no use of it: ${escapeHtml(read.slice(0, SKILL_ROWS).join(', '))}${read.length > SKILL_ROWS ? ` and ${read.length - SKILL_ROWS} more` : ''}.</p>` : ''}${afterNoteHtml}</div>`;
  }

  /** One skill: where and how it was used, prompt by prompt, with the files that changed after it. */
  function skillHtml(i) {
    const s = net.skills[i];
    const rows = whole ? s.prompts : s.prompts.slice(0, SKILL_ROWS);
    const item = (k) => {
      const use = net.prompts[k].skills.find((x) => x.name === s.name);
      const files = whole ? use.files : use.files.slice(0, LATEST_FILES);
      const more = use.files.length - files.length;
      const chips = files.map((f) => `<button type="button" class="word-chip net-hub" data-change="${k}" data-change-file="${f}" aria-pressed="false" title="${escapeHtml(net.files[f].name)}">${escapeHtml(base(f))}</button>`).join('');
      return `<li class="net-latest-item">${promptRow(k, { note: useNote(use) })}<div class="net-latest-files">${chips ? `<span class="net-meta">Changed after it</span>${chips}` : '<span class="net-meta">No file changed after it</span>'}${more ? `<span class="net-meta">and ${plural(more, 'more file')}</span>` : ''}</div></li>`;
    };
    const older = s.promptCount - s.prompts.length;
    return `<div class="net-asked"><p class="net-cell-name">${escapeHtml(s.name)}</p><p class="net-meta">${escapeHtml([skillNote(net, s, plural).split(' · ')[0], s.from === null ? '' : days(s.from, s.to), severalApps() ? andList(s.apps.map((a) => net.apps[a].name)) : ''].filter(Boolean).join(' · '))}</p></div>
      <p class="net-summary">${escapeHtml(skillSummary(s, plural))}</p>
      ${s.places.length > 1 ? `<h3 class="net-column-title">Where</h3>${barsHtml(s.places.map((x) => ({ label: escapeHtml(x.name || 'No project folder'), n: x.uses })))}` : ''}
      <div class="net-latest net-skill-prompts"><h3 class="net-column-title">Prompts that used it, newest first</h3><ul>${rows.map(item).join('')}</ul></div>
      ${showAll(s.prompts.length - rows.length)}${older ? `<p class="net-more">${plural(older, 'older prompt')} not listed</p>` : ''}${afterNoteHtml}`;
  }

  /** A note from the prompt that wrote it to the one that opened it after. */
  const passHtml = (x) => {
    const end = (at, note) => (at.prompt === null ? `<div class="net-row is-still"><span class="net-text">An older prompt</span><span class="net-meta">${escapeHtml([severalApps() ? net.apps[at.app].name : '', note].filter(Boolean).join(' · '))}</span></div>` : promptRow(at.prompt, { note, when: false }));
    return `<div class="net-pass${x.likely ? ' is-likely' : ''}">${end(x.from, wroteNote(x, clock(x.wroteAt)))}<span class="net-pass-arrow" aria-hidden="true">→</span>${end(x.to, openedNote(x, clock(x.at)))}</div>`;
  };
  /** What one chat wrote down and another one opened later, the one opened last first. */
  function handedHtml() {
    const { files, quiet, untimed } = net.handed;
    const shown = allFound.has('handed') ? files : files.slice(0, HANDED_ROWS);
    const more = (f) => (f.passes.length > 1 ? `<button type="button" class="net-inline net-pass-more" data-file="${f.file}">${plural(f.passes.length - 1, 'earlier time')}</button>` : '');
    const still = allFound.has('quiet') ? quiet : quiet.slice(0, QUIET_ROWS);
    return `<div class="net-handed"><p class="net-summary">${escapeHtml(handedSummary(net, plural))}</p>
      <ul>${shown.map((f) => `<li class="net-latest-item">${fileRow(f.file, handedNote(net, f, plural))}${passHtml(f.passes[0])}${more(f)}</li>`).join('')}</ul>
      ${files.length > shown.length ? `<button type="button" class="chip-btn net-all" data-found="handed">Show ${(files.length - shown.length).toLocaleString('en-US')} More</button>` : ''}
      ${quiet.length ? `<section><h3 class="net-column-title">Written, and not opened by a later chat as far as is recorded</h3><div class="word-chips">${still.map((i) => `<button type="button" class="word-chip net-hub" data-file="${i}" title="${escapeHtml(net.files[i].name)}">${escapeHtml(base(i))}</button>`).join('')}${quiet.length > still.length ? `<button type="button" class="chip-btn" data-found="quiet">Show ${(quiet.length - still.length).toLocaleString('en-US')} More</button>` : ''}</div></section>` : ''}
      <p class="insight-quiet net-story-note">Notes, plans, instructions and other Markdown files, by their names and the times the apps recorded. This says what was opened after it was written, not that it was written for that chat or was of use to it. What a file says is not read.${untimed ? ` Of ${plural(untimed, 'more file')} it is not recorded when they were written or opened.` : ''}${net.apps.some((a) => a.unread) ? ' Of an app shown without its prompts only what it wrote is known, not what it opened.' : ''}</p>${likelyHtml()}${retentionHtml()}</div>`;
  }
  /** The same for one file, on its page. */
  const handedOfFile = (i) => {
    const f = net.handed?.files.find((x) => x.file === i);
    if (!f) return { html: '', hidden: 0 };
    const shown = whole ? f.passes : f.passes.slice(0, PASS_ROWS);
    return { html: `<section class="net-handed"><h3 class="net-column-title">Handed on</h3>${shown.map(passHtml).join('')}</section>`, hidden: f.passes.length - shown.length };
  };
  /** The notes a prompt opened that another chat had written. */
  const handedToHtml = (i) => {
    const got = handedTo(net, i);
    const shown = got.slice(0, LATEST_FILES);
    return got.length ? `<div class="net-used-skills"><span class="net-meta">Handed on from an earlier chat</span>${shown.map(({ file, pass }) => `<button type="button" class="word-chip net-hub" data-file="${file}" title="${escapeHtml(`${net.files[file].name}: ${openedNote(pass, clock(pass.at))}`)}">${escapeHtml(base(file))}</button>`).join('')}${got.length > shown.length ? `<span class="net-meta">and ${got.length - shown.length} more</span>` : ''}</div>` : '';
  };

  const viewsHtml = () => `<div class="net-views" role="group" aria-label="What to show">${views().map(([k, label]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${label}</button>`).join('')}</div>`;

  /** Of a prompt that was found: how far it reached, and whether others changed its lines since. */
  const foundNote = (i) => {
    const changed = net.prompts[i].files.filter((f) => f.changed).length;
    const later = changed ? laterPrompts(net, i) : 0;
    return later ? `${changed} changed, ${later === 1 ? 'a later prompt' : `${later.toLocaleString('en-US')} later prompts`} changed its lines` : '';
  };

  /** What was found, instead of the story or the prompts until the box is empty again. */
  function resultsHtml() {
    const { files, prompts, skills } = searchNetwork(net, query);
    const list = (key, all, row) => {
      const shown = allFound.has(key) ? all : all.slice(0, RESULT_ROWS);
      return `${shown.map(row).join('')}${all.length > shown.length ? `<button type="button" class="chip-btn net-all" data-found="${key}">Show ${(all.length - shown.length).toLocaleString('en-US')} More</button>` : ''}`;
    };
    const fileFound = (i) => {
      const f = net.files[i];
      const { base: name, folder } = splitName(f.name);
      const note = [!f.changedBy ? 'only looked at' : f.apps.some((a) => net.apps[a].unread) ? 'changed' : `changed by ${plural(f.changedBy, 'prompt')}`, f.gone ? 'not there any more' : f.folderGone ? 'its project folder is elsewhere' : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="net-row net-file" data-file="${i}" title="${escapeHtml(f.name)}"><span class="net-name">${marked(name)}</span><span class="net-meta">${folder ? `${marked(folder)} · ` : ''}${escapeHtml(note)}</span></button>`;
    };
    const elsewhere = net.projectId && (net.projects || []).length > 1 && onAllProjects ? '<button type="button" class="chip-btn" data-all-projects>Search All Projects</button>' : '';
    const count = andList([[files, 'file'], [prompts, 'prompt'], [skills, 'skill']].filter(([all]) => all.length).map(([all, word]) => plural(all.length, word)));
    const older = net.numbers.notShown ? ` ${plural(net.numbers.notShown, 'older prompt')} with files ${net.numbers.notShown === 1 ? 'is' : 'are'} not in it.` : '';
    return `<div class="net-results"><p class="net-summary" role="status">${count ? `${count} found.` : `Nothing here has “${escapeHtml(query)}”.`}</p>
      ${skills.length ? `<section><h3 class="net-column-title">Skills</h3>${list('skills', skills, skillRow)}</section>` : ''}
      ${files.length ? `<section><h3 class="net-column-title">Files</h3>${list('files', files, fileFound)}</section>` : ''}
      ${prompts.length ? `<section><h3 class="net-column-title">Prompts, newest first</h3>${list('prompts', prompts, (i) => promptRow(i, { note: foundNote(i) }))}</section>` : ''}
      <p class="insight-quiet">Looks in the names of files and skills and in the first ${EXCERPT_CHARS} letters of each prompt${net.days ? ` of the last ${net.days} days` : ''}${net.projectId ? ', in this project' : ''}.${older}</p>${elsewhere}</div>`;
  }

  /** Counts as bars on one scale; each says its number, so no color has to be read. */
  const barsHtml = (rows) => {
    const max = Math.max(1, ...rows.map((r) => r.n));
    const all = rows.reduce((n, r) => n + r.n, 0);
    return `<ul class="net-bars">${rows.map((r) => `<li><span>${r.label}</span><span class="net-bar-track"><i style="width:${(r.n / max) * 100}%"></i></span><span class="net-meta">${r.n.toLocaleString('en-US')}${r.n ? ` · ${percent(r.n, all)}` : ''}</span></li>`).join('')}</ul>`;
  };
  const numberRow = (r, note) =>
    r.file === null
      ? `<div class="net-row net-count is-plain"><span class="net-name">${escapeHtml(r.name)}</span><span class="net-meta">${escapeHtml(note)}</span></div>`
      : `<button type="button" class="net-row net-count" data-file="${r.file}" title="${escapeHtml(r.name)}"><span class="net-name">${escapeHtml(base(r.file))}</span><span class="net-meta">${escapeHtml(note)}</span></button>`;

  function figureHtml(key) {
    const { files, again, reach, places, work } = net.stats;
    if (key === 'places') {
      return `<h3 class="net-column-title">Prompts that changed the same place</h3>${barsHtml([{ label: '2 prompts', n: places.two }, { label: '3 prompts', n: places.three }, { label: '4 or more', n: places.more }])}
        <h3 class="net-column-title">Places most prompts changed</h3><div class="net-counts">${places.top.map((r) => numberRow(r, `${rangeText([[r.from, r.to]])} · ${plural(r.prompts, 'prompt')}`)).join('')}</div>
        <p class="insight-quiet">A place is lines that were replaced by others at the same spot, where they stood after the last recorded change. Changed again can mean it was hard to get right, or simply that the work went on.${places.unplaced ? ` In ${plural(places.unplaced, 'file')} the lines of a change are not recorded, so there may be more.` : ''}${together}</p>`;
    }
    if (key === 'work') {
      return `<h3 class="net-column-title">Prompts in one piece of work</h3>${barsHtml([{ label: '1 prompt', n: work.one }, { label: '2 or 3 prompts', n: work.few }, { label: '4 or more', n: work.more }])}
        ${work.longest.length ? `<h3 class="net-column-title">Work that had the most prompts</h3>${work.longest.map((w) => promptRow(w.prompt, { note: [plural(w.prompts, 'prompt'), w.ms === null ? '' : `over ${spanText(w.ms)}`, w.corrections ? `${w.corrections} ${w.corrections === 1 ? 'seems a correction' : 'seem corrections'}` : '', runAtEnd(w.run)].filter(Boolean).join(' · ') })).join('')}` : ''}
        <p class="insight-quiet">Which prompts belong together is an estimate, from their wording, their time and the files they changed. More prompts can simply mean more work: it is a count, not a grade.</p>`;
    }
    const together = net.prompts.some((p) => p.during) ? ' A prompt written while the app was still at work counts with the one before it.' : '';
    // Changes Git or another command may have made instead
    const unsure = files.unsure ? ` ${plural(files.unsure, 'likely change')} ${files.unsure === 1 ? 'is' : 'are'} left out too: Git or another command may have made ${files.unsure === 1 ? 'it' : 'them'}.` : '';
    if (key === 'files') {
      const rows = allTop ? files.top : files.top.slice(0, TOP_FILES);
      const list = rows.map((r) => {
        const by = [r.prompts ? plural(r.prompts, 'prompt') : '', r.stretches ? plural(r.stretches, 'stretch', 'stretches') + ' of work' : ''].filter(Boolean).join(' and ');
        return numberRow(r, [by, r.days === null ? '' : `on ${plural(r.days, 'day')}${r.days > 1 ? `, ${days(r.from, r.to)}` : ''}`, severalApps() ? andList(r.apps.map((a) => net.apps[a].name)) : ''].filter(Boolean).join(' · '));
      });
      const more = files.top.length - rows.length;
      const left = files.again - files.top.length;
      return `<h3 class="net-column-title">Files prompts came back to the most</h3><div class="net-counts">${list.join('')}</div>${more ? `<button type="button" class="chip-btn net-all" data-top>Show ${more} More</button>` : left ? `<p class="net-more">${plural(left, 'more file')} not listed</p>` : ''}
        <p class="insight-quiet">Often changed can mean it was hard to get right, or simply that the work was there.${files.elsewhere ? ` ${plural(files.elsewhere, 'file')} outside the ${many() ? 'projects' : 'project'} ${files.elsewhere === 1 ? 'is' : 'are'} not counted: who else changed ${files.elsewhere === 1 ? 'it' : 'them'} is not looked up.` : ''}${together}${unsure}</p>`;
    }
    if (key === 'again') {
      const once = files.total - files.again;
      return `<h3 class="net-column-title">From one change of a file to the next</h3>${barsHtml([{ label: 'Within an hour', n: again.hour }, { label: '1 hour to a day', n: again.day }, { label: '1 to 7 days', n: again.week }, { label: 'After a week', n: again.later }])}
        ${once ? `<p class="insight-quiet">${plural(once, 'file')} ${once === 1 ? 'was' : 'were'} changed by one prompt and not again so far.</p>` : ''}
        ${again.longest.length ? `<h3 class="net-column-title">Longest wait before a file was changed again</h3><div class="net-counts">${again.longest.map((r) => numberRow(r, `after ${spanText(r.ms)}`)).join('')}</div>` : ''}
        <p class="insight-quiet">All that one prompt did to a file is one change.${again.untimed ? ` ${plural(again.untimed, 'file')} ${again.untimed === 1 ? 'is' : 'are'} left out: the time of a change is not recorded.` : ''}${together}${unsure}</p>`;
    }
    if (key === 'reach') {
      return `<h3 class="net-column-title">Files one prompt changed</h3>${barsHtml([{ label: '1 file', n: reach.one }, { label: '2 to 5 files', n: reach.few }, { label: '6 or more', n: reach.many }])}
        ${reach.widest.length ? `<h3 class="net-column-title">Prompts that changed the most files</h3>${reach.widest.map((w) => promptRow(w.prompt, { note: `${w.files} files in ${plural(w.folders, 'folder')}` })).join('')}` : ''}
        <p class="insight-quiet">Files it only looked at are not counted: apps record those differently.${together}${unsure}</p>`;
    }
    return `<h3 class="net-column-title">Who took a file over from whom</h3><ul class="net-ways">${story.handovers.map((h) => `<li><span class="net-turn-marks" aria-hidden="true">${[h.from, h.to].map((a) => `<span style="--lane-ink:${appInk(a)}">${appMark(net.apps[a])}</span>`).join('')}</span><span>${escapeHtml(net.apps[h.to].name)} from ${escapeHtml(net.apps[h.from].name)}</span><span class="net-meta">${h.count === 1 ? 'once' : h.count === 2 ? 'twice' : `${h.count} times`} · ${wait(h)}</span></li>`).join('')}</ul>
      <p class="insight-quiet">Counted file by file, only between changes whose times both apps recorded.</p>`;
  }
  const wait = ({ soonest, latest }) => {
    const [a, b] = [soonest, latest].map(spanText);
    return a === b ? (soonest < 30000 ? 'right after' : `after ${a}`) : `after ${a} to ${b}`;
  };
  /** The numbers above the story: closed until one is chosen, one at a time. */
  function figuresHtml() {
    const list = networkFigures(net, story);
    if (!list.length) return '';
    return `<section class="net-figures" aria-label="In numbers"><div class="net-figure-row${list.length > 4 ? ' is-many' : ''}">${list.map((f) => `<button type="button" class="net-figure" data-figure="${f.key}" aria-expanded="${figure === f.key}"${figure === f.key ? ' aria-controls="net-figure-details"' : ''}><span class="net-figure-value">${f.value}</span><span class="net-figure-label">${f.label}</span></button>`).join('')}</div>${figure ? `<div class="net-figure-details" id="net-figure-details">${figureHtml(figure)}</div>` : ''}</section>`;
  }

  /** The files several apps changed, told from the first change to the last. */
  function storyHtml() {
    const { scenes, undated, files, count, passes } = story;
    const lanes = lanesOf(scenes);
    const skip = allScenes ? 0 : Math.max(0, scenes.length - STORY_SCENES);
    const items = scenes.slice(skip).map((scene, n) => {
      const name = net.apps[scene.app].name;
      const took = [...new Set(scene.took.map((t) => t.app))].map((a) => `${fileList(scene.took.filter((t) => t.app === a).flatMap((t) => t.files))} from ${escapeHtml(net.apps[a].name)}`);
      // One wait can be told; several files taken at several times have no single one
      const wait = scene.took.length === 1 && scene.took[0].files.length === 1 ? `, ${laterText(scene.gap)}` : '';
      const passed = new Set(scene.took.flatMap((t) => t.files));
      const own = scene.files.filter((f) => !passed.has(f));
      const tried = [...new Set(scene.entries.flatMap((e) => e.tried.map((t) => t.file)))];
      const what = !scene.files.length ? `Tried to change ${fileList(tried)}.`
        : took.length ? `Took over ${took.join(took.length > 2 ? '; ' : ' and ')}${wait}.${own.length ? ` Also changed ${own.length > 2 ? `${own.length} other files` : fileList(own)}.` : ''}`
          : `${skip + n === 0 && !net.days ? 'Began with' : 'Changed'} ${fileList(own)}.`;
      // A prompt told in parts is one prompt
      const [first, ...rest] = scene.entries.filter((e, k, all) => all.findIndex((x) => x.prompt === e.prompt) === k);
      const p = net.prompts[first.prompt];
      const quote = `<button type="button" class="net-quote${p.unread ? ' is-unread' : ''}" data-prompt="${first.prompt}">${p.unread ? 'What you asked it is not shown' : escapeHtml(p.text)}</button>`;
      const note = sceneNote(net, scene);
      return sceneHtml(lanes, scene.app, skip + n, `<h3 class="net-scene-app">${escapeHtml(name)} <span class="net-meta">${escapeHtml([days(scene.from, scene.to), many() ? scene.project : ''].filter(Boolean).join(' · '))}</span></h3>
        <p class="net-scene-what">${what}</p>${quote}
        ${rest.length ? `<details class="net-looks"><summary>${p.unread ? `${plural(rest.length, 'more time')} it worked here` : plural(rest.length, 'more prompt')}</summary>${rest.map((e) => promptRow(e.prompt, { app: false })).join('')}</details>` : ''}
        ${note ? `<p class="net-meta net-scene-note">${escapeHtml(note)}</p>` : ''}`, !scene.files.length);
    });
    const most = files[0];
    const told = new Set([...scenes.map((s) => s.app), ...undated.map((e) => net.prompts[e.prompt].app)]);
    const absent = net.apps.filter((a, i) => !told.has(i)).map((a) => escapeHtml(a.name));
    const lead = [
      `${plural(count, 'file')} here ${count === 1 ? 'was' : 'were'} changed by more than one app.`,
      absent.length ? `${absent.length === 1 ? `${absent[0]} did not change` : `Neither ${absent.join(' nor ')} changed`} ${count === 1 ? 'it' : 'any of them'}.` : '',
      passes ? `${passes === 1 ? 'A file' : count === 1 ? 'It' : 'Files'} passed between them ${passes === 1 ? 'once' : passes === 2 ? 'twice' : `${passes} times`}${most.passes > 2 && files.length > 1 ? `, ${fileLink(most.file)} the most, ${most.passes} times` : ''}.` : ''
    ].filter(Boolean).join(' ');
    const rows = allFiles ? files : files.slice(0, STORY_FILES);
    return `<p class="net-summary">${lead}</p>
      ${skip ? `<button type="button" class="chip-btn net-all" data-scenes>Show ${skip.toLocaleString('en-US')} Earlier</button>` : ''}
      ${items.length ? riverHtml(lanes, items, skip > 0) : ''}
      ${undated.length ? `<details class="net-looks"><summary>${plural(undated.length, 'prompt')} without a recorded time</summary>${undated.map((e) => promptRow(e.prompt)).join('')}</details>` : ''}
      <section class="net-follow"><h3 class="net-column-title">Follow one file</h3>${rows.map(({ file, passes: n, turns }) => {
        const shown = turns.slice(-7);
        return `<button type="button" class="net-row net-turns" data-file="${file}" title="${escapeHtml(net.files[file].name)}"><span class="net-name">${escapeHtml(base(file))}</span><span class="net-turn-marks" aria-hidden="true">${turns.length > shown.length ? '<span class="net-meta">…</span>' : ''}${shown.map((a) => `<span style="--lane-ink:${appInk(a)}">${appMark(net.apps[a])}</span>`).join('')}</span><span class="net-meta">${escapeHtml(n ? `passed ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}` : andList(net.files[file].apps.map((a) => net.apps[a].name)))}${net.files[file].atOnce ? ' · at the same time' : ''}</span></button>`;
      }).join('')}${files.length > rows.length ? `<button type="button" class="chip-btn net-all" data-files>Show ${files.length - rows.length} More</button>` : ''}</section>
      <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>${likelyHtml()}`;
  }
  const likelyHtml = () => {
    const names = net.apps.filter((a) => a.likely).map((a) => a.name);
    return names.length ? `<p class="insight-quiet">What ${escapeHtml(andList(names))} changed is likely: Atlas recognises ${names.length === 1 ? 'its' : 'their'} records but has not verified them.</p>` : '';
  };

  const legendHtml = (arcs, crossed = false) => `<div class="net-legend"><span><i class="net-key net-key-changed"></i>Changed</span><span><i class="net-key net-key-read"></i>Looked at</span><span><i class="net-key net-key-likely"></i>Likely looked at, from a command</span>${arcs ? '<span><i class="net-key net-key-back"></i>Came back to its file</span>' : ''}${crossed ? '<span><i class="net-key net-key-other"></i>Another app came back to it</span>' : ''}</div>`;
  const cut = (list) => ({ rows: whole ? list : list.slice(0, SIDE_ROWS), more: whole ? 0 : Math.max(0, list.length - SIDE_ROWS) });
  const cutSteps = (steps) => ({ rows: whole ? steps : steps.slice(0, STEP_ROWS), more: whole ? 0 : Math.max(0, steps.length - STEP_ROWS) });
  const stepList = (title, steps, key) =>
    steps.length
      ? `<section class="net-steps"><h3 class="net-column-title">${title}</h3>${cutSteps(steps).rows
          .map((s) => {
            const names = (list) => list.slice(0, 3).map((f) => splitName(net.files[f].name).base).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
            const note = [s.changed.length ? `changed again: ${names(s.changed)}` : '', s.read.length ? `looked at: ${names(s.read)}` : ''].filter(Boolean).join(' · ');
            return promptRow(s[key], { note });
          })
          .join('')}</section>`
      : '';

  const took = (ms) => {
    const min = Math.round(ms / 60000);
    return ms < 60000 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  };

  /** What the app did for a prompt, in order. */
  function pathHtml(p) {
    const { parts, other, calls, ms, unchecked, cut: missing, cutAt } = p.path;
    if (!parts.length) return { html: '', hidden: 0 };
    const { again } = pathReturns(parts);
    const likely = new Set(p.files.filter((f) => f.likely && !f.changed).map((f) => f.file));
    const rows = whole ? parts : parts.slice(0, PATH_ROWS);
    let hidden = parts.length - rows.length;
    const items = rows.map((part, k) => {
      const { title, failed, untold } = pathPartText(part);
      const files = whole ? part.files : part.files.slice(0, PATH_FILES);
      const more = part.files.length - files.length;
      hidden += more;
      const chips = files
        .map((f) => `<button type="button" class="word-chip net-hub${likely.has(f) ? ' is-likely' : ''}" data-file="${f}" title="${escapeHtml(net.files[f].name)}${likely.has(f) ? ' (likely, from a command)' : ''}">${escapeHtml(splitName(net.files[f].name).base)}${again[k].has(f) ? ' <span class="net-again">again</span>' : ''}</button>`)
        .join('');
      const gap = missing && k === cutAt ? `<li class="net-part net-part-gap"><span class="net-meta">${plural(missing, 'part')} in between not shown</span></li>` : '';
      return `${gap}<li class="net-part is-${part.kind}${part.failed ? ' has-failed' : ''}" data-part="${k}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body"><span class="net-part-title">${title}${failed ? ` <span class="net-failed">${failed}</span>` : ''}${untold ? ` <span class="net-meta" title="How this went is not told by how its command ended, for example because more ran after it">${untold}</span>` : ''}${agentText(part) ? ` <span class="net-meta">${agentText(part)}</span>` : ''}</span>${chips}${more ? `<span class="net-meta">and ${plural(more, 'more file')}</span>` : ''}</div></li>`;
    });
    const notes = [
      parts.length === rows.length && p.interrupted ? 'You stopped it here.' : '',
      parts.length === rows.length && unchecked ? 'No test, build or check is recorded after its last change.' : ''
    ].filter(Boolean);
    const sum = [plural(calls, 'tool call'), ms !== null ? `over ${took(ms)}` : ''].filter(Boolean).join(' ');
    return {
      hidden,
      html: `<section class="net-path-section"><h3 class="net-column-title">What it did, in order</h3>
        <p class="insight-quiet">${sum}${other ? `, ${other.toLocaleString('en-US')} of them to other tools` : ''}.</p>
        <div class="net-path"><svg class="net-links" aria-hidden="true"></svg><ol class="net-parts">${items.join('')}</ol></div>
        ${notes.map((t) => `<p class="net-more">${t}</p>`).join('')}</section>`
    };
  }

  /** The prompts of one piece of work, where it began and where it was put right. */
  function workHtml(i) {
    const work = net.prompts[i].work;
    if (work === null) return { html: '', hidden: 0 };
    const all = net.prompts.map((p, k) => k).filter((k) => net.prompts[k].work === work);
    const at = all.indexOf(i);
    const from = whole ? 0 : Math.max(0, Math.min(at - 3, all.length - WORK_ROWS));
    const rows = whole ? all : all.slice(from, from + WORK_ROWS);
    const items = rows.map((k) => {
      const p = net.prompts[k];
      const changed = p.files.filter((f) => f.changed).length;
      const note = [k === all[0] ? 'started it' : p.correction ? 'seems a correction' : '', changed ? `${changed} changed` : '', p.interrupted ? 'you stopped it' : ''].filter(Boolean).join(' · ') || 'no file changed';
      return `<li${k === i ? ' aria-current="true"' : ''}>${promptRow(k, { note, cls: k === i ? 'is-current' : '' })}</li>`;
    });
    return {
      hidden: all.length - rows.length,
      html: `<section class="net-steps"><h3 class="net-column-title">The piece of work it belongs to</h3><p class="insight-quiet">Which prompts belong together is an estimate, from their wording, their time and the files they changed.</p><ol class="net-work">${items.join('')}</ol></section>`
    };
  }

  /** Its chat again, and what the app's own undo likely leaves. */
  const sessionOf = (p) => (p.unread ? null : net.sessions?.[p.sessionId] || null);
  function continueHtml(p, i) {
    const session = sessionOf(p);
    if (!session) return '';
    const app = net.apps[p.app].name;
    const undo = undoText(p, session.undo, app, (file) => base(file));
    const again = session.resume.command
      ? `<div class="net-resume"><div class="net-resume-said" role="status"><code class="net-resume-code">${escapeHtml(session.resume.command)}</code><span class="net-meta">${escapeHtml(`Opens this chat in ${app} again. ${resumeWhere(session.resume, p.project)}`)}</span></div>${resumeButton(session, i)}</div>`
      : `<p class="insight-quiet">${escapeHtml(noResumeText(session.resume, app))}</p>`;
    return `<section class="net-steps net-continue"><h3 class="net-column-title">Go on from here</h3>${again}${undo ? `<p class="net-undo">${escapeHtml(undo)}</p>` : ''}</section>`;
  }
  /** The command of the chat a prompt is in, copied and shown beside its button. */
  function pressResume(el) {
    const p = net.prompts[Number(el.dataset.resume)];
    return copyResume({ session: sessionOf(p), project: p.project, box: (el.closest('.net-resume') || el.closest('.net-preview-resume')).querySelector('.net-resume-said'), escapeHtml });
  }

  /** File by file: whose lines this prompt changed, and who changed its lines since. */
  function chainHtml(i) {
    const p = net.prompts[i];
    if (!loadChange || p.unread) return { html: '', hidden: 0 };
    const all = promptChain(net, i);
    const told = all.filter((c) => c.before.length || c.after.length);
    const quiet = all.filter((c) => !told.includes(c));
    const rows = cut(told);
    let hidden = rows.more;
    const step = (k, file, note) => `<li class="net-part is-change"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body">${promptRow(k, { note: `${day(net.prompts[k].time)}${net.prompts[k].time === null ? '' : ' · '}${note}`, when: false })}${changeToggle(k, file)}</div></li>`;
    const items = rows.rows.map((c) => {
      const before = whole ? c.before : c.before.slice(-CHAIN_ROWS);
      const after = whole ? c.after : c.after.slice(0, CHAIN_ROWS);
      hidden += c.before.length - before.length + c.after.length - after.length;
      const lines = net.files[c.file].lines;
      const end = chainEnd(net, c, lines ? lineRanges(lines).get(i) || null : null, rangeText);
      const left = c.after.length - after.length;
      return `<section class="net-chain"><h4 class="net-chain-file">${fileLink(c.file)}</h4><ol class="net-parts">${before.map((b) => step(b.prompt, c.file, beforeNote(b))).join('')}
        <li class="net-part is-change is-here"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body"><span class="net-part-title">This prompt</span><span class="net-meta">${escapeHtml(c.link.lines ? `changed ${plural(c.link.lines, 'line')}` : 'changed it')}</span>${changeToggle(i, c.file)}</div></li>
        ${after.map((a) => step(a.prompt, c.file, afterNote(a))).join('')}</ol>${left || end ? `<p class="insight-quiet">${escapeHtml([left ? `${plural(left, 'more later prompt')} changed these lines.` : '', end].filter(Boolean).join(' '))}</p>` : ''}</section>`;
    });
    const chips = (title, list) => {
      const shown = cut(list);
      hidden += shown.more;
      return list.length ? `<div class="net-chain-quiet"><p class="insight-quiet">${title}</p>${shown.rows.map((c) => changeToggle(i, c.file, { label: escapeHtml(base(c.file)) })).join('')}</div>` : '';
    };
    const placed = quiet.filter((c) => c.state === 'placed' && !c.lost && !c.elsewhere);
    const shared = placed.filter((c) => net.files[c.file].atOnce?.prompts.includes(i));
    const html = `<section class="net-steps net-changes"><h3 class="net-column-title">What it changed, and what became of it</h3>
      ${items.length ? `<p class="insight-quiet">Prompts that changed the same lines, file by file, from the first to the last. What you changed by hand is not recorded.</p>${items.join('')}` : ''}
      ${chips(`No other prompt is recorded to have changed these lines${items.length ? ' in' : ''}:`, placed)}
      ${chips('Which lines were changed, by this prompt or after it, is not recorded in full here:', quiet.filter((c) => !placed.includes(c)))}
      ${shared.length ? `<p class="insight-quiet">${escapeHtml(`Another chat worked on ${andList(shared.map((c) => base(c.file)))} at the same time, so this may be off there.`)}</p>` : ''}</section>`;
    return { hidden, html: all.length ? html : '' };
  }

  /** The skills a prompt used, each leading to where else it was used. */
  const skillsOfHtml = (p) => {
    const used = (p.skills || []).filter((s) => s.uses);
    return used.length ? `<div class="net-used-skills"><span class="net-meta">${used.length === 1 ? 'Skill' : 'Skills'} it used</span>${used.map((s) => `<button type="button" class="word-chip net-hub" data-skill="${net.skills.findIndex((x) => x.name === s.name)}" title="${escapeHtml(useNote(s))}">${escapeHtml(s.name)}</button>`).join('')}</div>` : '';
  };

  /** A skill of its steps, leading to where else it was used. */
  const skillChip = (name) => {
    const at = net.skills.findIndex((s) => s.name === name);
    return at < 0 ? `<span class="net-reason-file">${escapeHtml(name)}</span>` : `<button type="button" class="word-chip net-hub" data-skill="${at}">${escapeHtml(name)}</button>`;
  };
  /** What a file of its steps is drawn as. */
  const reasoningChip = (i) => {
    const p = net.prompts[i];
    // A file is a button where the network has it: by its key, or by its name when only one of this prompt's files has it
    const at = (f) => {
      const byKey = f.key ? net.files.findIndex((x) => x.key === f.key) : -1;
      if (byKey >= 0) return byKey;
      const same = p.files.filter((l) => base(l.file) === f.name);
      return same.length === 1 ? same[0].file : -1;
    };
    return (f, changed) => {
      const k = at(f);
      if (k < 0) return `<span class="net-reason-file">${escapeHtml(f.name)}</span>`;
      const own = changed && loadChange && net.files[k].key && p.files.some((l) => l.file === k && l.changed);
      return `<button type="button" class="word-chip net-hub" ${own ? `data-change="${i}" data-change-file="${k}" aria-pressed="false"` : `data-file="${k}"`} title="${escapeHtml(net.files[k].name)}">${escapeHtml(f.name)}</button>`;
    };
  };
  const reasoningBody = (i) => {
    if (reasoning?.failed) return '<p class="insight-quiet">Its record could not be read.</p>';
    if (!reasoning?.value) return '<p class="insight-quiet">Reading its record…</p>';
    return reasoningHtml(reasoning.value, { app: net.apps[net.prompts[i].app].name || 'The app', whole, listed: Boolean(reasoning.listed), escapeHtml, chip: reasoningChip(i) });
  };
  /** The picture goes with the texts it holds, as soon as the prompt is left. */
  function endVortex() {
    vortex?.stop();
    vortex = null;
  }
  /** The picture of its steps starts, or stands where it stood when the view is drawn again. */
  function startVortex(i) {
    endVortex();
    const box = root.querySelector('[data-vortex]');
    if (!box || !reasoning?.value) return;
    const mine = reasoning;
    const how = { escapeHtml, chip: reasoningChip(i), skill: skillChip };
    const { rows } = mine.value;
    const moments = momentsOf(rows);
    vortex = mountVortex(box, {
      steps: moments.map((m) => ({ changed: m.did.length > 0, letters: (rows[m.from].notes || []).reduce((sum, n) => sum + n.text.length, 0) })),
      at: mine.at ?? 0,
      panels: (k) => stepPanels(mine.value, moments, k, how),
      onStep: (k) => {
        mine.at = k;
        mark();
      }
    });
    box.parentElement.querySelector('.net-reason-list').addEventListener('toggle', (e) => {
      mine.listed = e.target.open;
    });
  }
  const reasoningSection = (i) => (loadReasoning && !net.prompts[i].unread ? `<section class="net-reason-section" data-reasoning><h3 class="net-column-title">How it got there</h3><div>${reasoningBody(i)}</div></section>` : '');
  /** The whole prompt, with the words that came up again; until it is read, its start. */
  const askedHtml = (i) => {
    const got = reasoning?.value?.prompt;
    return got?.text ? `${markedHtml(got.text, got.marks, escapeHtml)}${got.more ? ' …' : ''}` : escapeHtml(net.prompts[i].text);
  };
  /** Read for the prompt that is open, and only while it is. */
  async function readReasoning(i) {
    const asked = (reasoning = { prompt: i, value: null, failed: false });
    const { sessionId, turn } = net.prompts[i];
    try {
      const value = await loadReasoning({ sessionId, turn });
      if (reasoning === asked) asked.value = value;
    } catch {
      asked.failed = true;
    }
    if (reasoning !== asked || focus?.kind !== 'prompt' || focus.index !== i) return;
    const place = root.querySelector('[data-reasoning] > div');
    if (!place) return;
    // What the user reads further down stays where it is when this grows above it
    const below = [...root.children].find((el) => el.getBoundingClientRect().top >= (stage()?.getBoundingClientRect().top ?? 0));
    const top = below?.getBoundingClientRect().top;
    place.innerHTML = reasoningBody(i);
    root.querySelector('.net-asked .net-cell-text').innerHTML = askedHtml(i);
    startVortex(i);
    if (below && stage()?.scrollTop) stage().scrollTop += below.getBoundingClientRect().top - top;
    mark();
    drawLinks();
  }

  /** The other prompts of its round, each leading to its own part of the work. */
  const roundHtml = (i) => {
    const head = net.prompts[i].during ? net.prompts[i].round : i;
    if (head === null) return '';
    const all = net.prompts.map((p, k) => k).filter((k) => k !== i && (k === head || (net.prompts[k].during && net.prompts[k].round === head)));
    return all.length ? `<details class="net-looks"><summary>${plural(all.length, 'other prompt')} of the same stretch of work</summary>${all.map((k) => promptRow(k)).join('')}</details>` : '';
  };

  function promptHtml(i) {
    const n = promptNeighbours(net, i);
    const read = cut(n.read);
    const changed = cut(n.changed);
    const p = net.prompts[i];
    const way = pathHtml(p);
    const work = workHtml(i);
    const about = [severalApps() ? net.apps[p.app].name : '', p.unread && !p.timed ? '' : day(p.time), p.project].filter(Boolean).join(' · ');
    const head = `<div class="net-asked"><p class="net-cell-text">${p.unread ? `${escapeHtml(net.apps[p.app].name)} worked here. What you asked it is not shown.` : askedHtml(i)}</p><p class="net-meta">${escapeHtml(about)}</p>${[duringText(net, i), contextText(p), knewText(p)].filter(Boolean).map((t) => `<p class="net-meta net-context">${escapeHtml(t)}</p>`).join('')}${skillsOfHtml(p)}${handedToHtml(i)}</div>${roundHtml(i)}`;
    const on = continueHtml(p, i);
    if (!n.read.length && !n.changed.length) return `${head}${reasoningSection(i)}${way.html}${showAll(way.hidden + work.hidden)}${on}${work.html}`;
    const chain = chainHtml(i);
    const steps = cutSteps(n.before).more + cutSteps(n.after).more;
    return `${head}${reasoningSection(i)}${chain.html}${way.html}${on}${work.html}
      <h3 class="net-column-title net-files-title">All its files</h3>
      <div class="net-stage net-focus" data-stage="focus">
        <svg class="net-links" aria-hidden="true"></svg>
        ${column('Looked at', read.rows.map((l) => fileRow(l.file, linkNote(l), l.likely ? 'is-likely' : '')), 0, 'No file it only looked at is recorded.')}
        <div class="net-column net-center"><div class="net-cell"><p class="net-cell-name">${p.unread ? 'This work' : 'This prompt'}</p></div></div>
        ${column('Changed', changed.rows.map((l) => fileRow(l.file, linkNote(l), 'is-changed')), 0, 'It changed no file.')}
      </div>
      ${legendHtml(false)}
      ${stepList('It built on', n.before, 'from')}${stepList('Later prompts that came back to its files', n.after, 'to')}
      ${showAll(read.more + changed.more + way.hidden + work.hidden + chain.hidden + steps)}`;
  }

  /** The file from its first line to its last, by the prompt that changed each line last. */
  function linesHtml(i) {
    const { lines, apps } = net.files[i];
    // One after the other they are told apart by when; line by line only where the records say where
    const notes = [atOnceText(net, i), unplacedText(net, i)].filter(Boolean).map((t) => `<p class="insight-quiet net-at-once">${escapeHtml(t)}</p>`).join('');
    if (!lines) return notes;
    const several = new Set(lines.runs.filter((r) => r.prompt !== null).map((r) => net.prompts[r.prompt].app)).size > 1;
    const order = [...new Set(lines.runs.map((r) => r.prompt))].filter((p) => p !== null).sort((a, b) => a - b);
    // One app: the later the change, the darker. Several: each in its color
    const ink = (p) => (several ? appInk(net.prompts[p].app) : `color-mix(in srgb, var(--ink) ${order.length < 2 ? 70 : Math.round(28 + (57 * order.indexOf(p)) / (order.length - 1))}%, var(--surface))`);
    const told = lines.runs.reduce((n, r) => n + r.n, 0);
    // Where the end is not recorded, a last part without one
    const total = lines.length ?? told * 1.08;
    let at = 0;
    const parts = lines.runs.map((r) => {
      const x = at;
      at += r.n;
      const place = `left:${(x / total) * 100}%;width:${(r.n / total) * 100}%`;
      return r.prompt === null ? `<i class="is-unknown" style="${place}"></i>` : `<i data-line-of="${r.prompt}" style="${place};background:${ink(r.prompt)}"></i>`;
    });
    if (lines.length === null) parts.push(`<i class="is-unknown" style="left:${(at / total) * 100}%;right:0"></i>`);
    const keys = several
      ? apps.filter((a) => order.some((p) => net.prompts[p].app === a)).map((a) => `<span><i class="net-line-key" style="background:${appInk(a)}"></i>${escapeHtml(net.apps[a].name)}</span>`).join('')
      : order.length > 1 ? `<span><i class="net-line-key" style="background:linear-gradient(90deg, ${ink(order[0])}, ${ink(order.at(-1))})"></i>Earlier to later</span>` : '';
    return `<section class="net-lines"><h3 class="net-column-title">Who changed which lines last</h3>
      <p class="net-lines-sum">${escapeHtml(linesSummary(lines, day(lines.at)))}</p>${notes}
      <div class="net-line-strip${lines.length === null ? ' is-open' : ''}" data-lines="${i}" data-total="${total}" role="img" aria-label="${escapeHtml(`The file from its first line to its last. ${plural(order.length, 'prompt')} changed the lines that are known; each says which below.`)}">${parts.join('')}</div>
      <div class="net-legend">${keys}${lines.known !== lines.length ? '<span><i class="net-line-key is-unknown"></i>Older, or not recorded</span>' : ''}</div>
      <div class="net-line-said"><p class="insight-quiet">Choose a part to see its prompt.</p></div></section>`;
  }

  /** Places in the file more than one prompt changed: each opens on its prompts, oldest first. */
  function placesHtml(i) {
    const { chain, gone, folderGone } = net.files[i];
    const all = gone || folderGone ? [] : (chain?.places || []).filter((x) => x.prompts.length > 1).sort((a, b) => b.prompts.length - a.prompts.length || a.from - b.from);
    if (!all.length) return { html: '', hidden: 0 };
    const rows = whole ? all : all.slice(0, PLACE_ROWS);
    const item = (x) => {
      const where = rangeText([[x.from, x.to]]);
      const own = [...x.prompts].sort((a, b) => a - b);
      return `<details class="net-looks"><summary>${escapeHtml(`${where[0].toUpperCase()}${where.slice(1)} · ${plural(own.length + x.more, own.some((k) => net.prompts[k].unread) ? 'time' : 'prompt')}`)}</summary>${own.map((k) => `<div class="net-place-step">${promptRow(k)}${changeToggle(k, i)}</div>`).join('')}</details>`;
    };
    return {
      hidden: all.length - rows.length,
      html: `<section class="net-steps net-places"><h3 class="net-column-title">Places more than one prompt changed</h3><p class="insight-quiet">Lines that were replaced by others at the same spot, where they stood after the last recorded change.</p>${rows.map(item).join('')}${all.length > rows.length ? `<p class="net-more">${plural(all.length - rows.length, 'more place')}</p>` : ''}</section>`
    };
  }

  /** The part of the file under the pointer: its lines, its prompt, and where else that one is. */
  function sayLine(strip, x) {
    const { lines } = net.files[Number(strip.dataset.lines)];
    const box = strip.getBoundingClientRect();
    const line = Math.min(Number(strip.dataset.total) - 1, Math.max(0, ((x - box.left) / box.width) * Number(strip.dataset.total)));
    let at = 0;
    const run = lines.runs.find((r) => (at += r.n) > line) || null;
    const said = strip.closest('.net-lines').querySelector('.net-line-said');
    const key = run ? `${at}|${run.prompt}` : 'end';
    if (said.dataset.at === key) return;
    said.dataset.at = key;
    const where = run ? rangeText([[at - run.n + 1, at]]) : '';
    said.innerHTML = run && run.prompt !== null
      ? promptRow(run.prompt, { note: where })
      : `<p class="insight-quiet">${run ? `${where[0].toUpperCase()}${where.slice(1)}: older, or changed by something that is not recorded.` : 'What comes after this is not recorded.'}</p>`;
    lightLines(run ? run.prompt : null);
  }
  function lightLines(prompt) {
    for (const strip of root.querySelectorAll('.net-line-strip')) {
      const parts = [...strip.querySelectorAll('[data-line-of]')];
      const own = parts.filter((el) => el.dataset.lineOf === String(prompt));
      strip.classList.toggle('is-lit', own.length > 0);
      for (const el of parts) el.classList.toggle('is-on', own.includes(el));
    }
  }

  const fileHead = (i) => {
    const { base, folder } = splitName(net.files[i].name);
    return `<div class="net-asked"><p class="net-cell-name">${escapeHtml(base)}</p>${folder ? `<p class="net-meta">${escapeHtml(folder)}</p>` : ''}</div>`;
  };
  /** One file, change by change (file-history.js), in the rows and words of this view. */
  const history = createFileHistory({
    root, escapeHtml, plural,
    openStep: (of, file, step) => panel.show({ net: of, file, step }, { keep: true, wait: STEP_WAIT }),
    words: { day: (t) => day(t), said, fileRow, appMark, head: fileHead }
  });

  /** Under a change in the Preview: its chat again, and whether the app's undo would leave it. */
  function previewOn(of, { prompt, link }) {
    const p = prompt === null ? null : of.prompts[prompt];
    const session = p && sessionOf(p);
    if (!session) return '';
    const undo = undoOfChange(link, session.undo, of.apps[p.app].name);
    const again = resumeButton(session, prompt);
    return `${undo ? `<p class="net-meta net-undo">${escapeHtml(undo)}</p>` : ''}${again ? `<div class="net-preview-resume">${again}<div class="net-resume-said" role="status"></div></div>` : ''}`;
  }

  /** The change shown beside the view (change-panel.js). */
  const changeView = createChangeView({ root: preview, escapeHtml, plural });
  const panel = createChangePanel({
    root: preview, loadChange, changeView, escapeHtml, onWider,
    words: { head: fileHead, promptRow, note: (e) => storyNote(net, e), range: rangeText, clock, name: base, appName: (of, step) => of.apps[step.app].name, on: previewOn },
    onShown: (now, { kept, at }) => {
      mark();
      if (!now) history.closed();
      onPreview(now && { kept, side: (pane, width) => (at ? sideFor(textOf(at), pane, width) : 'right') });
    }
  });
  /** Where the words of a row are: a row can be as wide as the view. */
  function textOf(el) {
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('.net-name') || el);
    return range.getBoundingClientRect();
  }
  const steps = new Map();
  const stepsOf = (file) => steps.get(file) || steps.set(file, historySteps(net, file, fileStory(net, file)).steps).get(file);
  /** All one prompt did to a file, also when its story tells it in parts. */
  function wholeStep(file, prompt) {
    const own = stepsOf(file).filter((s) => s.prompt === prompt);
    const last = own.findLast((s) => s.link) || own.at(-1);
    return last && last.until !== undefined ? { ...last, link: net.prompts[prompt].files.find((l) => l.file === file && l.changed), until: undefined, again: false, ends: true } : last || null;
  }
  /**
   * The change a place in the view stands for: of the prompt it is about, else the file's latest.
   * Only a file, its lines or a change stand for one; a prompt leads to its own page. A file
   * nothing here changed has none (null).
   */
  function targetOf(at) {
    const el = at.closest?.('[data-change], [data-file], .net-file[data-history], [data-line-of]');
    if (!net || !el || !root.contains(el)) return null;
    const { change, changeFile, atStep, lineOf } = el.dataset;
    const asked = change ?? lineOf;
    const file = Number(changeFile ?? el.dataset.file ?? el.dataset.history ?? focus.index);
    const all = stepsOf(file);
    let step;
    if (atStep !== undefined) step = all[Number(atStep)];
    else if (asked !== undefined) step = wholeStep(file, Number(asked));
    else {
      const scene = !focus && !query && view === 'story' ? story.scenes[el.closest('.net-scene')?.dataset.scene] : null;
      if (focus?.kind === 'prompt') step = wholeStep(file, focus.index);
      else if (scene) step = all.findLast((s) => scene.entries.some((e) => e.prompt === s.prompt) && (s.until === undefined || (s.at >= scene.from && s.at <= scene.to)));
      step ||= all.findLast((s) => s.link) || all.at(-1);
    }
    return step ? { net, file, step } : null;
  }
  /** Which place in the view stands for the change that is shown. */
  function mark() {
    for (const el of root.querySelectorAll('[data-change], .net-row[data-file], .net-file[data-history], .net-line-strip [data-line-of]')) {
      const target = panel.shown() ? targetOf(el) : null;
      const on = Boolean(target) && panel.shows(target);
      if (el.dataset.change !== undefined) el.setAttribute('aria-pressed', String(on));
      else el.classList.toggle('is-shown', on);
    }
  }

  /** A file's story, top to bottom: who changed it with which prompt, and what did not work. */
  function fileHtml(i) {
    const f = net.files[i];
    const story = fileStory(net, i);
    const read = fileNeighbours(net, i).read.reverse();
    const head = fileHead(i);
    const places = placesHtml(i);
    const handed = handedOfFile(i);
    const looks = read.length
      ? `<details class="net-looks"><summary>${plural(read.length, 'prompt')} only looked at it</summary>${read.map((l) => promptRow(l.prompt, { note: linkNote(l) || 'looked at', cls: l.likely ? 'is-likely' : '' })).join('')}</details>`
      : '';
    if (!story.count) return `${head}<p class="insight-quiet">No prompt here changed it.</p>${looks}`;
    // The latest part of a long story; the earlier one is a click away
    let skip = whole ? 0 : Math.max(0, story.count - story.undated.length - STORY_ROWS);
    const hidden = skip;
    const order = [...story.chapters.flatMap((c) => c.entries), ...story.undated];
    const change = (e) => (e.link ? changeToggle(e.prompt, i, { step: order.indexOf(e) }) : '');
    const row = (e, app = false) => `<li class="net-part ${e.link ? 'is-change' : 'has-failed'}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body">${promptRow(e.prompt, { note: storyNote(net, e), app, when: !app, step: order.indexOf(e) })}${change(e)}</div></li>`;
    const lanes = lanesOf(story.chapters);
    const chapters = story.chapters
      .map((c, k) => {
        const rows = c.entries.slice(skip);
        skip = Math.max(0, skip - c.entries.length);
        if (!rows.length) return '';
        if (story.several) {
          return sceneHtml(lanes, c.app, k, `<h3 class="net-scene-app">${escapeHtml(net.apps[c.app].name)}</h3>${rows.map((e) => promptRow(e.prompt, { note: storyNote(net, e), app: false, step: order.indexOf(e) }) + change(e)).join('')}`, !c.entries.some((e) => e.link));
        }
        return `<section class="net-chapter">${severalApps() ? `<h3 class="net-chapter-app">${appMark(net.apps[c.app])}${escapeHtml(net.apps[c.app].name)}</h3>` : ''}<ol class="net-parts">${rows.map((e) => row(e)).join('')}</ol></section>`;
      })
      .filter(Boolean);
    const counts = net.apps.map((a, k) => [a.name, [...story.chapters.flatMap((c) => c.entries), ...story.undated].filter((e) => e.app === k && e.link).length, a]).filter(([, n]) => n);
    const total = counts.reduce((n, c) => n + c[1], 0);
    const passed = story.chapters.length - 1;
    const sum = story.several
      ? `${andList(counts.map(([name, n]) => `${name} changed it ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}`))}.${passed > 0 && !story.undated.length ? ` It passed from one app to another ${passed === 1 ? 'once' : passed === 2 ? 'twice' : `${passed} times`}.` : ''}`
      : total ? `${plural(total, 'prompt')} changed it.` : 'No prompt changed it.';
    return `${head}<p class="net-summary">${escapeHtml(sum)}</p>${total && loadChange ? `<button type="button" class="chip-btn net-all" data-history="${i}">Step Through Its Changes</button>` : ''}${linesHtml(i)}${places.html}${handed.html}
      ${hidden ? `<button type="button" class="chip-btn net-all" data-all>Show ${hidden.toLocaleString('en-US')} Earlier</button>` : showAll(places.hidden + handed.hidden)}
      <div class="net-story">${story.several ? riverHtml(lanes, chapters) : chapters.join('')}</div>
      ${story.undated.length ? `<section class="net-chapter"><h3 class="net-column-title">When is not recorded</h3><ol class="net-parts">${story.undated.map((e) => row(e, true).replace('<li class="net-part', '<li class="net-part is-undated')).join('')}</ol></section>` : ''}
      ${f.gone ? '<p class="net-more">The file is not there any more.</p>' : ''}
      <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>
      ${likelyHtml()}${looks}`;
  }

  /** From a part of the path that changed a file again, back to the part that changed it before. */
  function drawPath() {
    const box = root.querySelector('.net-path');
    if (!box || box.offsetParent === null) return;
    const svg = box.querySelector('.net-links');
    const at = box.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${at.width} ${at.height}`);
    svg.replaceChildren();
    const dot = new Map([...box.querySelectorAll('[data-part]')].map((el) => [Number(el.dataset.part), el.querySelector('.net-dot').getBoundingClientRect()]));
    for (const { from, to } of pathReturns(net.prompts[focus.index].path.parts).back) {
      const [a, b] = [dot.get(to), dot.get(from)];
      if (!a || !b) continue;
      const [y1, y2] = [a, b].map((r) => r.top + r.height / 2 - at.top);
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', arc(a.left - at.left - 3, y1, y2, Math.min(40, 14 + Math.abs(y1 - y2) / 12)));
      p.setAttribute('class', 'net-link is-back');
      svg.append(p);
    }
  }

  /**
   * The river: each app's lane, and from the stretch that had a file to the one that took it
   * over, a band that crosses to its lane. The more files, the wider.
   */
  function drawRiver() {
    const box = root.querySelector('.net-river');
    if (!box || box.offsetParent === null) return;
    const svg = box.querySelector('.net-links');
    const at = box.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${at.width} ${at.height}`);
    const nodes = new Map([...box.querySelectorAll('.net-scene')].map((el) => {
      const r = el.querySelector('.net-node').getBoundingClientRect();
      return [Number(el.dataset.scene), { app: Number(el.dataset.app), x: r.left + r.width / 2 - at.left, y: r.top + r.height / 2 - at.top }];
    }));
    const all = [...nodes.values()];
    const laneX = new Map(all.map((n) => [n.app, n.x]));
    const links = focus
      ? [...nodes.keys()].slice(1).map((k) => ({ from: k - 1, to: k, app: nodes.get(k - 1)?.app, n: 1 }))
      : [...nodes.keys()].flatMap((k) => story.scenes[k].took.map((t) => ({ from: t.scene, to: k, app: t.app, n: t.files.length })));
    const parts = [];
    const ends = new Map([...laneX.keys()].map((app) => [app, all.filter((n) => n.app === app).map((n) => n.y)]));
    links.forEach(({ from, to, app, n }, k) => {
      const b = nodes.get(to);
      // Straight from the stretch before it, the band runs all the way down: that is the thread
      // to follow. From further up only the crossing is drawn, out of the other app's lane
      const a = nodes.get(from) || { x: laneX.get(app) ?? b.x, y: b.y - 76 };
      const turn = Math.max(a.y, b.y - 76);
      const top = from === to - 1 ? a.y : turn;
      const mid = (turn + b.y) / 2;
      // A crossing leaves its app's lane: the lane reaches it, and it grows out of the lane
      ends.get(app)?.push(turn);
      const grow = from === to - 1 ? '' : `<stop offset="0" style="stop-color:${appInk(app)};stop-opacity:0.3"/>`;
      parts.push(`<linearGradient id="net-band-${k}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${turn}" y2="${b.y}">${grow}<stop offset="0.15" style="stop-color:${appInk(app)}"/><stop offset="0.85" style="stop-color:${appInk(b.app)}"/></linearGradient><path class="net-band" stroke="url(#net-band-${k})" stroke-width="${Math.min(12, 3 + (n - 1) * 1.5)}" d="M${a.x} ${top}V${turn}C${a.x} ${mid} ${b.x} ${mid} ${b.x} ${b.y}"/>`);
    });
    const lanes = [...laneX].map(([app, x]) => `<path class="net-lane" style="stroke:${appInk(app)}" d="M${x} ${Math.min(...ends.get(app))}V${Math.max(...ends.get(app))}"/>`);
    svg.innerHTML = [...lanes, ...parts].join('');
  }

  /** The curves, from where the rows are now. */
  function drawLinks() {
    drawRiver();
    if (focus?.kind === 'prompt') drawPath();
    const stage = root.querySelector('.net-stage');
    if (!stage || stage.offsetParent === null) return;
    const svg = stage.querySelector(':scope > .net-links');
    const box = stage.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    svg.replaceChildren();
    const side = (el, right) => {
      const r = el.getBoundingClientRect();
      return { x: (right ? r.right : r.left) - box.left, y: r.top + r.height / 2 - box.top };
    };
    const add = (d, cls, data) => {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', `net-link ${cls}`);
      for (const [k, v] of Object.entries(data)) p.dataset[k] = v;
      svg.append(p);
    };
    const kind = (l) => (l.changed ? (l.likely ? 'is-changed is-likely' : 'is-changed') : l.likely ? 'is-likely' : 'is-read');
    if (stage.dataset.stage === 'overview') {
      const promptEl = new Map([...stage.querySelectorAll('[data-prompt]')].map((e) => [Number(e.dataset.prompt), e]));
      const fileEl = new Map([...stage.querySelectorAll('[data-file]')].map((e) => [Number(e.dataset.file), e]));
      for (const s of net.steps) {
        if (!s.changed.length || !promptEl.has(s.from) || !promptEl.has(s.to)) continue;
        const a = side(promptEl.get(s.to), false);
        const b = side(promptEl.get(s.from), false);
        add(arc(a.x, a.y, b.y, Math.min(44, 14 + Math.abs(b.y - a.y) / 9)), net.prompts[s.to].app === net.prompts[s.from].app ? 'is-back' : 'is-back is-other', { p: s.to, q: s.from });
      }
      // Changes on top of looks
      for (const pass of [false, true]) {
        for (const [p, el] of promptEl) {
          for (const l of net.prompts[p].files) if (Boolean(l.changed) === pass && fileEl.has(l.file)) add(curve(side(el, true), side(fileEl.get(l.file), false)), kind(l), { p, f: l.file });
        }
      }
      return;
    }
    const cell = stage.querySelector('.net-cell');
    const [left, , right] = stage.querySelectorAll('.net-column');
    // Stacked in a narrow window: the columns say it without curves
    if (left.getBoundingClientRect().right > cell.getBoundingClientRect().left) return;
    for (const el of left.querySelectorAll('.net-row')) add(curve(side(el, true), side(cell, false)), el.classList.contains('is-likely') ? 'is-likely' : 'is-read', {});
    for (const el of right.querySelectorAll('.net-row')) add(curve(side(cell, true), side(el, false)), 'is-changed', {});
  }

  /** Lights what a row is linked to, and dims the rest. */
  function light(row) {
    const stage = root.querySelector('.net-overview');
    if (!stage) return;
    stage.classList.toggle('is-lit', Boolean(row));
    const rows = new Set(row ? [row] : []);
    for (const path of stage.querySelectorAll('.net-link')) {
      const { p, q, f } = path.dataset;
      const on = Boolean(row) && (row.dataset.prompt !== undefined ? p === row.dataset.prompt || q === row.dataset.prompt : f === row.dataset.file);
      path.classList.toggle('is-on', on);
      if (!on) continue;
      for (const v of [p, q]) if (v !== undefined) rows.add(stage.querySelector(`[data-prompt="${v}"]`));
      if (f !== undefined) rows.add(stage.querySelector(`[data-file="${f}"]`));
    }
    for (const el of stage.querySelectorAll('.net-row')) el.classList.toggle('is-on', rows.has(el));
  }

  function render({ focusRow = null } = {}) {
    if (!net) return;
    history.leave();
    endVortex();
    const home = query ? 'Results' : { latest: 'Latest', story: 'Between Apps', history: 'Files', skills: 'Skills', knowledge: 'What It Knew', handed: 'Handed On' }[view] || 'Links and Numbers';
    const up = focus?.from ? { history: 'File History', skill: 'Skill', prompt: 'Prompt' }[focus.from.kind] || 'Its Story' : home;
    // From one prompt or file to the next: one step back, or out of them all
    const back = focus ? `<nav class="net-crumb" aria-label="Network level"><button type="button" class="chip-btn" data-back><span aria-hidden="true">‹</span> ${up}</button>${focus.from ? `<button type="button" class="chip-btn" data-out>${home}</button>` : ''}</nav>` : query ? '' : viewsHtml();
    if (focus?.kind !== 'prompt' || reasoning?.prompt !== focus.index) reasoning = null;
    const opened = () => (focus.kind === 'prompt' ? promptHtml(focus.index) : focus.kind === 'skill' ? skillHtml(focus.index) : focus.kind === 'history' ? history.html(net, focus.index, fileStory(net, focus.index), focus.at || 0) : fileHtml(focus.index));
    root.innerHTML = back + (focus ? opened() : query ? resultsHtml() : { latest: latestHtml, knowledge: knowledgeHtml, story: storyHtml, skills: skillsHtml, handed: handedHtml, history: () => history.filesHtml(net) }[view]?.() ?? figuresHtml() + overviewHtml());
    history.settle();
    if (focus?.kind === 'prompt' && !reasoning && loadReasoning && !net.prompts[focus.index].unread) readReasoning(focus.index);
    else if (focus?.kind === 'prompt') startVortex(focus.index);
    // The step the user came for is shown at once
    if (focus?.kind === 'history') history.go(history.at());
    mark();
    drawLinks();
    // Back to the row it was opened from, or the first when that one is on another page
    if (focusRow) (root.querySelector(focusRow) || root.querySelector('.net-row'))?.focus();
  }

  const stage = () => root.closest('.stage-panel');
  /** Below what is read of a prompt when it opens: how far from the end, which that does not change; else null. */
  const pastReasoning = () => {
    const [box, at] = [root.querySelector('[data-reasoning]'), stage()];
    return box && at && box.getBoundingClientRect().bottom <= at.getBoundingClientRect().top ? at.scrollHeight - at.scrollTop : null;
  };
  /** @param {boolean} withPreview the change that is shown belongs to what opens */
  const open = (next, withPreview = false) => {
    if (withPreview) panel.keep();
    else panel.clear();
    if (!focus) stood = stage()?.scrollTop || 0;
    // Back leads where it was opened, and one already on the way there is gone back to, not opened twice
    if (focus) {
      const way = [];
      for (let f = { ...focus, at: focus.kind === 'history' ? history.at() : 0, stood: stage()?.scrollTop || 0, fromEnd: pastReasoning(), whole }; f; f = f.from) way.push(f);
      const seen = way.findIndex((f) => f.kind === next.kind && f.index === next.index);
      next.from = way[seen < 0 ? 0 : seen + 1] || null;
    }
    focus = next;
    whole = false;
    render({ focusRow: '[data-back]' });
    stage()?.scrollTo({ top: 0 });
  };
  /** @param {boolean} out all the way, to where the first one was opened */
  const goBack = (out = false) => {
    let was = focus;
    if (out) while (was.from) was = was.from;
    panel.clear();
    focus = was.from || null;
    whole = Boolean(focus?.whole);
    render({ focusRow: `[data-${was.kind}="${was.index}"]${was.kind === 'file' ? `, [data-change-file="${was.index}"]` : ''}` });
    const end = was.from?.fromEnd ?? null;
    stage()?.scrollTo({ top: end === null ? (was.from ? was.from.stood : stood) : stage().scrollHeight - end });
  };

  root.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || !net) return;
    if (el.dataset.resume !== undefined) return void pressResume(el);
    if (el.dataset.change !== undefined) return void pressChange(el);
    if (el.dataset.found !== undefined) {
      allFound.add(el.dataset.found);
      // The rows of the list the button stands under, which is one of several with several apps
      const list = { files: '.net-file', skills: '.net-skill', prompts: '.net-prompt', quiet: '.net-hub' }[el.dataset.found] || '.net-latest-item';
      const boxes = () => [...root.querySelectorAll('.net-knew, .net-results section, .net-skills, .net-handed')];
      const nth = boxes().indexOf(el.closest('.net-knew, .net-results section, .net-skills, .net-handed'));
      const shown = boxes()[nth].querySelectorAll(list).length;
      render();
      const next = boxes()[nth]?.querySelectorAll(list)[shown];
      (next?.querySelector('button') || next)?.focus();
    } else if (el.dataset.allProjects !== undefined) onAllProjects();
    else if (el.dataset.step !== undefined) history.go(Number(el.dataset.step));
    else if (el.dataset.stepBy !== undefined) history.go(history.at() + Number(el.dataset.stepBy));
    else if (el.dataset.history !== undefined) open({ kind: 'history', index: Number(el.dataset.history) });
    else if (el.dataset.historyMore !== undefined) {
      const first = root.querySelectorAll('.net-history-files .net-row').length;
      history.more();
      render({ focusRow: `.net-history-files .net-row:nth-of-type(${first + 1})` });
    }
    else if (el.dataset.back !== undefined) goBack();
    else if (el.dataset.out !== undefined) goBack(true);
    else if (el.dataset.view !== undefined) {
      view = el.dataset.view;
      panel.clear();
      render({ focusRow: `[data-view="${view}"]` });
    } else if (el.dataset.unfinished !== undefined) {
      openOnly = !openOnly;
      latestRows = LATEST_ROWS;
      render({ focusRow: '[data-unfinished]' });
    } else if (el.dataset.older !== undefined) {
      const first = root.querySelectorAll('.net-latest-item').length;
      latestRows += LATEST_ROWS;
      render();
      root.querySelectorAll('.net-latest-item .net-row')[first]?.focus();
    } else if (el.dataset.figure !== undefined) {
      figure = figure === el.dataset.figure ? null : el.dataset.figure;
      allTop = false;
      render({ focusRow: `[data-figure="${el.dataset.figure}"]` });
    } else if (el.dataset.top !== undefined) {
      allTop = true;
      render({ focusRow: `.net-count:nth-of-type(${TOP_FILES + 1})` });
    } else if (el.dataset.scenes !== undefined) {
      allScenes = true;
      render({ focusRow: '.net-quote' });
    } else if (el.dataset.files !== undefined) {
      allFiles = true;
      render({ focusRow: `.net-turns:nth-of-type(${STORY_FILES + 1})` });
    } else if (el.dataset.all !== undefined) {
      whole = true;
      const at = stage()?.scrollTop || 0;
      render();
      // Its button is gone. What it added stands above and below, so the page stays where it was
      root.querySelector('[data-back]')?.focus({ preventScroll: true });
      stage()?.scrollTo({ top: at });
    }
    else if (el.dataset.page !== undefined) {
      page = Number(el.dataset.page);
      render();
      const first = root.querySelector('.net-overview');
      if (first && stage()) stage().scrollTop += first.getBoundingClientRect().top - stage().getBoundingClientRect().top - 12;
      first?.querySelector('.net-prompt')?.focus({ preventScroll: true });
    } else if (el.dataset.skill !== undefined) open({ kind: 'skill', index: Number(el.dataset.skill) });
    else if (el.dataset.prompt !== undefined) open({ kind: 'prompt', index: Number(el.dataset.prompt) });
    else if (el.dataset.file !== undefined) {
      // A file that is opened has its change beside its story
      const target = targetOf(el);
      if (target) panel.show(target, { keep: true });
      open({ kind: 'file', index: Number(el.dataset.file) }, Boolean(target));
    }
  });
  /** A change that is clicked stays beside the view; clicked again, it goes. */
  function pressChange(el) {
    const target = targetOf(el);
    if (!target) return;
    if (panel.kept() && panel.shows(target)) return void panel.clear();
    // The view gets narrower: what was clicked stays where it is
    const top = el.getBoundingClientRect().top;
    panel.show(target, { keep: true, at: el });
    stage()?.scrollBy(0, el.getBoundingClientRect().top - top);
  }
  /** Closed with a key or its button: the focus goes back to what stands for the change. */
  function closePreview() {
    const place = root.querySelector('[data-change][aria-pressed="true"], .is-shown, [data-step][aria-current="step"]');
    const inside = preview.contains(document.activeElement);
    panel.clear();
    if (inside) (place || root.querySelector('[data-back], [data-view]'))?.focus({ preventScroll: true });
  }
  const place = preview.closest('.provenance-inspector') || preview;
  place.addEventListener('pointerenter', () => panel.stay());
  place.addEventListener('pointerleave', () => panel.point(null));
  place.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panel.shown()) return;
    e.stopPropagation();
    closePreview();
  });
  preview.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || !net) return;
    if (el.closest('[data-changes]')) changeView.press(el);
    else if (el.dataset.resume !== undefined) pressResume(el);
    else if (el.dataset.keep !== undefined) panel.keep();
    else if (el.dataset.close !== undefined) closePreview();
    else if (el.dataset.wider !== undefined) {
      panel.keep();
      panel.wider();
    }
    else if (el.dataset.history !== undefined) {
      const { file, step } = panel.shown();
      open({ kind: 'history', index: file, at: Math.max(0, stepsOf(file).findIndex((s) => s.prompt === step.prompt && (step.until === undefined || s.at === step.at))) }, true);
    } else if (el.dataset.file !== undefined) open({ kind: 'file', index: Number(el.dataset.file) }, true);
    else if (el.dataset.prompt !== undefined) open({ kind: 'prompt', index: Number(el.dataset.prompt) }, true);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (panel.shown() || focus)) {
      e.stopPropagation();
      if (panel.shown()) closePreview();
      else goBack();
    } else if (focus?.kind === 'history' && history.key(e)) e.preventDefault();
  });
  const rowOf = (e) => e.target.closest?.('.net-overview .net-row') || null;
  // A prompt of a file's story shows its lines in the strip above
  const lineRowOf = (e) => e.target.closest?.('.net-story [data-prompt], .net-line-said [data-prompt]') || null;
  const lit = (e) => {
    light(rowOf(e));
    if (!e.target.closest?.('.net-line-strip')) lightLines(lineRowOf(e)?.dataset.prompt ?? null);
  };
  const point = (e) => {
    const strip = e.target.closest?.('.net-line-strip');
    if (strip) sayLine(strip, e.clientX);
  };
  root.addEventListener('pointerover', lit);
  const columnOf = (e) => {
    const [app, at] = (e.target.closest?.('[data-column]')?.dataset.column || '').split(':').map(Number);
    return columns[app]?.cols[at] ? { app, column: columns[app].cols[at], chats: columns[app].chats } : null;
  };
  root.addEventListener('pointerover', (e) => {
    const on = view === 'knowledge' && !focus ? columnOf(e) : null;
    if (on) root.querySelector(`[data-said="${on.app}"]`).textContent = columnText(on.column, on.chats);
  });
  root.addEventListener('click', (e) => {
    const on = view === 'knowledge' && !focus ? columnOf(e) : null;
    const prompt = on?.column.prompts.findLast((p) => p !== null);
    if (prompt !== undefined && prompt !== null) open({ kind: 'prompt', index: prompt });
  });
  root.addEventListener('pointermove', point);
  // The change of what the pointer rests on opens at the side; a page that moves under it asks for nothing
  let under = null;
  let where = '';
  root.addEventListener('pointermove', (e) => {
    const here = `${e.clientX},${e.clientY}`;
    if (e.pointerType === 'touch' || here === where) return;
    where = here;
    const el = e.target.closest('button, [data-line-of]');
    if (el === under) return;
    under = el;
    panel.point(el && targetOf(el), el);
  });
  root.addEventListener('pointerleave', () => {
    under = null;
    panel.point(null);
  });
  root.addEventListener('pointerdown', point);
  root.addEventListener('pointerleave', () => {
    light(null);
    lightLines(null);
  });
  root.addEventListener('focusin', lit);
  root.addEventListener('focusout', () => {
    light(null);
    lightLines(null);
  });
  // A stretch opened or closed moves those below it
  root.addEventListener('toggle', () => drawLinks(), true);
  new ResizeObserver(() => drawLinks()).observe(root);

  return {
    show(next) {
      panel.clear();
      steps.clear();
      net = next;
      page = 0;
      focus = null;
      whole = false;
      story = next.meetings.length ? projectStory(next) : null;
      allFound = new Set();
      view = 'latest';
      latestRows = LATEST_ROWS;
      openOnly = false;
      allScenes = false;
      allFiles = false;
      figure = null;
      allTop = false;
      history.reset();
      reasoning = null;
      render();
    },
    /** What the box has now; an opened prompt or file gives way to what is found. */
    search(text) {
      const next = text.trim();
      if (next === query) return;
      query = next;
      panel.clear();
      allFound = new Set();
      focus = null;
      whole = false;
      render();
      stage()?.scrollTo({ top: 0 });
    },
    /** From the box to the first thing found. */
    enterResults() {
      root.querySelector('.net-results .net-row')?.focus();
    },
    /** The skills the prompts used; false when none is recorded. */
    openSkills() {
      if (!net || !usedSkills().length) return false;
      view = 'skills';
      render({ focusRow: '.net-skill' });
      return true;
    },
    /** The story of one file, by the key the network gave it; false when it is not in it. */
    openFile(key) {
      const index = net ? net.files.findIndex((f) => f.key === key) : -1;
      if (index < 0) return false;
      open({ kind: 'file', index });
      return true;
    },
    clear() {
      history.leave();
      endVortex();
      panel.clear();
      net = null;
      focus = null;
      reasoning = null;
    }
  };
}
