/** What the Network view says of a prompt, a change and a file, in words. Pure. */
import { lineRanges } from './model.js';
import { andList, joined, num, rangeText, times } from './words.js';

const RUNS = { test: ['ran tests', 'tests'], build: ['ran a build', 'a build'], check: ['ran a code check', 'a code check'] };
export const isRun = (part) => part.kind in RUNS;

/** A run of tests, a build or a code check; `failed` gets the words for one that ended with an error. */
const runText = (run, { failed, when = '' }) => {
  const [did, name] = RUNS[run.kind];
  return run.failed ? failed(did, name) : `${did}${when}${run.untold ? ', result not recorded' : ''}`;
};

/** The last run of a piece of work, in words. */
export const runAtEnd = (run) => (run ? runText(run, { when: ' at the end', failed: (_, name) => `${name} at the end ended with an error` }) : '');

/** Why a link is only likely: Git put files in place in the same command, or another command was at work. */
const LIKELY_WHY = { git: 'Git put files in place in the same command', other: 'another command was at work at the same time' };
const likelyWord = (whose) => (LIKELY_WHY[whose] ? `likely, ${LIKELY_WHY[whose]}` : 'likely');
const linesWord = (n) => `${num(n)} ${n === 1 ? 'line' : 'lines'}`;

export const linkNote = (l) =>
  joined([
    l.changed ? (l.lines ? linesWord(l.lines) : 'changed') : '',
    l.changed && l.read ? 'looked at too' : '',
    l.likely ? likelyWord(l.whose) : '',
    l.subagent ? 'by a subagent' : ''
  ], ', ');

/** The last test, build or check after a stretch's last change, when that is where its prompt ended. */
function runAfter(prompt, { links, ends }) {
  if (!ends) return null;
  const own = new Set(links.map((l) => l.file));
  const { parts } = prompt.path;
  const at = parts.findLastIndex((x) => x.kind === 'change' && x.files.some((f) => own.has(f)));
  return at < 0 ? null : parts.slice(at + 1).findLast(isRun) || null;
}

/** What a stretch of work came to, in words. */
export function sceneNote(net, scene) {
  const { entries } = scene;
  const links = entries.flatMap((e) => e.links);
  const last = entries.at(-1);
  const prompt = net.prompts[last.prompt];
  const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
  const lines = links.every((l) => l.lines) ? sum(links, (l) => l.lines) : 0;
  const tries = sum(entries, (e) => sum(e.tried, (t) => t.n));
  const fixes = entries.slice(1).filter((e) => !e.again && net.prompts[e.prompt].correction).length;
  const oneReason = links.every((l) => l.whose === links[0].whose);
  return joined([
    lines ? `${linesWord(lines)} changed` : '',
    links.length && links.every((l) => l.likely) ? likelyWord(oneReason ? links[0].whose : null) : '',
    tries ? `${tries === 1 ? 'one try' : `${tries} tries`} to change a file ended with an error` : '',
    fixes ? `${fixes} ${fixes === 1 ? 'prompt seems a correction' : 'prompts seem corrections'}` : '',
    runAtEnd(runAfter(prompt, last)),
    entries[0].again && !prompt.unread ? 'still the prompt from before' : '',
    prompt.interrupted && last.ends ? 'you stopped it' : ''
  ]);
}

/** What a prompt did to the file, in words. */
export function storyNote(net, e) {
  const { link } = e;
  const p = net.prompts[e.prompt];
  const lines = link && e.ends ? net.files[link.file]?.lines : null;
  const own = lines ? lineRanges(lines).get(e.prompt) : null;
  const did = link ? `changed it${link.lines ? `, ${linesWord(link.lines)}` : ''}` : 'tried to change it, which ended with an error';
  return joined([
    did + (link?.likely ? ` (${likelyWord(link.whose)})` : ''),
    own ? `the last to change ${rangeText(own)}` : '',
    link && e.tried ? 'one try ended with an error' : '',
    e.run ? `${e.run.failed ? '' : 'then '}${runText(e.run, { failed: (_, name) => `${name} after it ended with an error` })}` : '',
    e.again && !p.unread ? 'still the same prompt' : '',
    p.interrupted && e.ends ? 'you stopped it' : '',
    p.correction && !e.again ? 'seems a correction' : '',
    link?.subagent ? 'by a subagent' : ''
  ]);
}

function knownText({ known, length }) {
  if (length === null) return linesWord(known);
  if (known < length) return `${num(known)} of ${num(length)} lines`;
  return length === 1 ? 'its one line' : `all ${num(length)} lines`;
}

/** How much of the file is known, in words. */
export const linesSummary = (lines, day) =>
  joined([
    `The last prompt to change it is known for ${knownText(lines)}.`,
    lines.length === null ? 'How long the file is was not recorded.' : '',
    lines.later ? `This is how the file was after its last change here, ${day}. It was saved again later, so lines may have moved.` : ''
  ], ' ');

/**
 * Of a file chats worked on at the same time (src/insights/at-once.js), in words: who, and what
 * may be wrong here because of it. Empty when there was none.
 */
export function atOnceText(net, i) {
  const f = net.files[i];
  if (!f.atOnce) return '';
  const { apps, chats, loose } = f.atOnce;
  const names = (list) => andList(list.map((a) => net.apps[a].name));
  const who = apps.length > 1 ? names(apps) : `${chats === 2 ? 'Two' : chats} chats of ${names(apps)}`;
  return joined([
    `${who} worked on this file at the same time.`,
    loose.length ? `${names(loose)} ${loose.length === 1 ? 'does' : 'do'} not record when a file was changed there, so the order below may be wrong.` : '',
    f.lines ? 'One may have written over the other without seeing it, so whose line is whose may be wrong.' : ''
  ], ' ');
}

/** Of a file several apps changed: the apps whose lines are not known, in words. */
export function unplacedText(net, i) {
  const names = (net.files[i].unplaced || []).map((a) => net.apps[a].name);
  return names.length ? `Which lines ${andList(names)} changed is not known here, so lines cannot be told apart by app.` : '';
}

/** What the agents of one part did, in words; the files they changed are named beside it. */
export function agentText({ did, calls, files }) {
  if (!did) return '';
  const said = joined([
    did.looked ? `looked at ${did.looked === 1 ? 'one file' : `${num(did.looked)} files`}` : '',
    ...did.runs.map((r) => runText(r, { failed: (ran) => `${ran}, which ended with an error` })),
    did.commands ? `ran ${did.commands === 1 ? 'one other command' : `${num(did.commands)} other commands`}` : '',
    did.web ? 'looked on the web' : '',
    files.length ? 'changed' : ''
  ]);
  return said ? `${calls === 1 ? 'It' : 'They'} ${said}` : '';
}

/** What an app did in one part of a prompt's path: once, or `n` times. */
const PART_TITLES = {
  look: (n, files) => (files ? 'Looked at' : 'Searched'),
  change: (n, files) => (files ? 'Changed' : 'Tried to change a file'),
  test: (n) => (n === 1 ? 'Ran tests' : `Ran tests ${n} times`),
  build: (n) => (n === 1 ? 'Ran a build' : `Ran a build ${n} times`),
  check: (n) => (n === 1 ? 'Ran a code check' : `Ran a code check ${n} times`),
  command: (n) => (n === 1 ? 'Ran a command' : `Ran ${n} commands`),
  agent: (n) => (n === 1 ? 'Gave work to an agent' : `Gave work to an agent ${n} times`),
  web: (n) => (n === 1 ? 'Looked on the web' : `Looked on the web ${n} times`)
};

function failedText({ failed, calls: n }) {
  if (!failed) return '';
  if (failed < n) return `${failed} of ${n} ended with an error`;
  return n === 1 ? 'ended with an error' : `all ${n} ended with an error`;
}

function untoldText({ failed, untold, mixed, calls: n }) {
  if (!untold || failed) return '';
  const which = n === 1 ? 'its command' : mixed === 1 ? 'one command' : `${mixed} commands`;
  return `${n === 1 ? 'result' : 'results'} not recorded${mixed ? `, ${which} ended with an error` : ''}`;
}

/** What a part of a prompt's path says, in words. */
export function pathPartText(part) {
  const untold = untoldText(part);
  return { title: PART_TITLES[part.kind]?.(part.calls, part.files.length > 0) || 'Used a tool', failed: failedText(part), ...(untold ? { untold } : {}) };
}

const shortTokens = (n) => (n >= 999500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)));

function tokensText({ first, last, peak, limit }) {
  const size = first ?? last;
  const share = limit ? ` (${Math.round((size / limit) * 100)}% of its limit)` : '';
  const more = first !== null && peak >= size * 1.1 ? `, ${shortTokens(peak)} at most while it worked` : '';
  return `The model had ${shortTokens(size)} tokens in front of it${share} ${first === null ? 'at the end of its answer' : 'when it began to answer'}${more}.`;
}

/** What is recorded of the model's context at one prompt, in words; empty when nothing is. */
export const contextText = (p) =>
  joined([
    p.context ? tokensText(p.context) : '',
    p.compactions ? `Older messages were replaced by a summary ${times(p.compactions)} while it worked.` : '',
    p.afterCompaction ? 'This was the first prompt after older messages were replaced by a summary.' : ''
  ], ' ');

/** That a prompt was written while the app was still at work, or others while it was at work on this one. */
export function duringText(net, i) {
  const p = net.prompts[i];
  const app = net.apps[p.app].name || 'the app';
  const next = net.prompts.filter((x) => x.during && x.round === i).length;
  return joined([
    p.during ? `You wrote this while ${app} was still at work on an earlier prompt. What it did from then on may be for either: the record does not say which.` : '',
    next ? `You wrote ${next === 1 ? 'another prompt' : `${next} more prompts`} while ${app} was at work on this one. What it did from then on is told with ${next === 1 ? 'that one' : 'those'}.` : ''
  ], ' ');
}
