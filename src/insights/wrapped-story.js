/**
 * Wrapped in plain words: a few sentences that say what the numbers of wrappedForWindow mean,
 * so a reader does not have to work it out from a wall of figures. Each sentence is built from
 * those numbers only and says how it was counted where that matters. Nothing here judges what
 * the user wanted: steps, corrections and added words are signals from wording and file overlap
 * (AGENTS.md rule 6), and the sentences say "seems", "usually" and "may".
 *
 * A sentence that quotes a prompt or a word the user typed is display-only, like the rest of
 * the window's Wrapped: it goes out with the response and is kept nowhere.
 */

import { promptExcerpt } from '../provenance/session-prompt.js';

const PROMPT_CHARS = 80;

const num = (n) => n.toLocaleString('en-US');
const plural = (n, word) => `${num(n)} ${n === 1 ? word : `${word}s`}`;
/** A count with the verb that goes with it. */
const verb = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${num(n)} times`);
const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''));
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const sumOf = (items, valueOf) => (items || []).reduce((sum, x) => sum + (valueOf(x) || 0), 0);

/** A share is never rounded to nothing or to everything. */
function pct(x) {
  if (x > 0 && x < 0.005) return 'less than 1%';
  if (x < 1 && x >= 0.995) return 'more than 99%';
  return `${Math.round(x * 100)}%`;
}

function duration(ms) {
  const minutes = Math.round(Number(ms || 0) / 60000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `about ${plural(minutes, 'minute')}`;
  return `about ${plural(Math.round(minutes / 6) / 10, 'hour')}`;
}

/** From where a number is told in each unit: just below, it would round up to a thousand of the smaller one. */
const UNITS = [[999.95e6, 1e9, 1, 'billion'], [999.5e3, 1e6, 1, 'million'], [1e4, 1e3, 0, 'thousand']];

function shortCount(n) {
  const unit = UNITS.find(([from]) => n >= from);
  if (!unit) return num(n);
  const [, size, digits, name] = unit;
  return `${(n / size).toFixed(digits)} ${name}`;
}

/** How much work it was. */
const overallText = (w, n) => `You worked with ${w.application?.name || 'the app'} in ${plural(n.sessionCount, 'session')}: ${plural(n.promptCount, 'prompt')} over ${duration(n.activeMs)} of active time.`;

/** Where the prompts went: one project carrying most of them colors everything below. */
function projectsText(w, n) {
  const projects = (w.projects || []).filter((p) => p.prompts > 0);
  if (projects.length < 2 || !n.promptCount) return '';
  const [top] = projects;
  const share = top.prompts / n.promptCount;
  const name = top.name || 'work outside a project';
  if (share >= 0.6) return `${capital(pct(share))} of your prompts were for ${name}, so what follows is mostly about it. Pick another project, or an earlier week or month on the timeline, to see the rest.`;
  return `Your prompts went to ${plural(Math.max(w.projectCount || 0, projects.length), 'project')}; ${name} had the most (${pct(share)}).`;
}

/** How many prompts requests took, by the typical one: a few long ones would pull an average up. */
function promptsPerRequest(sizes, average) {
  const total = sumOf(sizes, (b) => b.requests);
  if (!total) return `Requests took ${(average || 0).toFixed(1)} prompts on average.`;
  const single = sizes[0].requests;
  if (single === total) return total === 1 ? 'The one request took a single prompt.' : 'Every request took a single prompt.';
  if (single * 2 > total) return `Most requests took a single prompt (${pct(single / total)}).`;
  let seen = 0;
  const { label } = sizes.find((b) => (seen += b.requests) * 2 >= total);
  if (label === '1') return 'Half of the requests took a single prompt, the others more.';
  return `A request typically took ${label === '6+' ? 'six prompts or more' : `${label} prompts`}.`;
}

/** How requests went: a step is a request and the prompts that carried on with it. */
function requestsText(w, n) {
  if (!n.stepCount) return '';
  const corrected = n.stepsWithCorrections;
  const fix = corrected
    ? `In ${num(corrected)} of ${plural(n.stepCount, 'request')} (${pct(corrected / n.stepCount)}) you seem to have had to correct it, going by your wording.`
    : 'None seems to have needed a correction.';
  return `${promptsPerRequest(w.requestSizes, n.promptsPerStep)} ${fix}`;
}

/** What can have become of a file besides being as it was last left. */
function lostParts(n) {
  const inSession = (n.filesChangedInSession || 0) + (n.filesChangedInOtherSession || 0);
  const outside = n.filesChangedOutside || 0;
  const otherwise = Math.max(0, (n.filesChangedLater || 0) - inSession - outside);
  const was = (rest) => (k) => `${verb(k, 'was', 'were')} ${rest}`;
  const kinds = [
    [n.filesRewrittenLater, was('rewritten in a later session')],
    [n.filesRewrittenByOtherApp, was('rewritten later by another app you added to the scan')],
    [inSession, was('changed while a session ran (by a command it ran, or by you)')],
    [outside, was('changed by you or another program while no session ran')],
    [otherwise, was('changed later')],
    [n.filesGone, (k) => `${verb(k, 'is', 'are')} gone`],
    [n.filesUnknown, (k) => `what became of ${num(k)} is not known`],
    [n.filesFolderGone, (k) => was(`in project folders that are no longer where they were (moved, renamed or deleted), so what became of ${k === 1 ? 'it' : 'them'} is not known`)(k)]
  ];
  return kinds.filter(([count]) => count).map(([count, say]) => say(count));
}

/** Files and lines leave out what only commands changed or wrote; said when there is some. */
const besideCommands = (w, text) => (w.results?.totals?.byCommand ? ` ${text}` : '');

/**
 * What is left of what it wrote: each file once, as the last session that wrote it left it.
 * Only a file's last save time is known; it is compared with when each session wrote and ran.
 */
function filesText(w, n) {
  if (!n.filesWritten) return '';
  const kept = n.filesKept ? `${verb(n.filesKept, 'is', 'are')} still as ${n.filesKept === 1 ? 'it was' : 'they were'} last left` : 'none is still as it was last left';
  const wrote = n.filesWritten === 1 ? 'the one file' : `the ${plural(n.filesWritten, 'file')}`;
  const shared = n.filesInManySessions ? ` ${plural(n.filesInManySessions, 'file')} ${n.filesInManySessions === 1 ? 'was' : 'were'} worked on in more than one session.` : '';
  return `Of ${wrote} it wrote, ${list([kept, ...lostParts(n)])}.${shared}${besideCommands(w, 'Files only its commands changed are not among them.')}`;
}

/** The request that took the most going back and forth. */
function stuckText(w) {
  const [hardest] = w.hardestSteps || [];
  const h = hardest?.numbers;
  if (!h || (h.prompts <= 1 && !h.corrections && !h.interrupts)) return '';
  const asked = hardest.firstPrompt ? `“${promptExcerpt(hardest.firstPrompt, PROMPT_CHARS).replace(/[.!?;:,]+$/, '')}”` : 'one request';
  const what = [[h.corrections, 'correction'], [h.interrupts, 'stop'], [h.toolErrors, 'failed tool call']].filter(([count]) => count);
  return `The request with the most going back and forth was ${asked}: ${[[h.prompts, 'prompt'], ...what].map(([count, word]) => plural(count, word)).join(', ')}. “Where it got stuck” below shows how it went.`;
}

/** Words that came only after the first prompt, in more than one request. */
function wordsText(w) {
  const words = (w.addedWords || []).filter((x) => x.steps > 1).slice(0, 3).map((x) => `“${x.word}”`);
  return words.length ? `In more than one request you added ${list(words)} only after your first prompt. Saying ${words.length === 1 ? 'it' : 'them'} at the start may save a round.` : '';
}

/** Failed tool calls, when they were a real share. */
function errorsText(w, n) {
  const share = n.toolErrors / n.toolCalls;
  return n.toolCalls >= 10 && share >= 0.1 ? `${num(n.toolErrors)} of its ${plural(n.toolCalls, 'tool call')} (${pct(share)}) failed: it often had to try again.` : '';
}

/** What it wrote, by language. */
function languagesText(w) {
  const langs = w.languages || [];
  const lines = sumOf(langs, (l) => l.lines);
  if (!lines) return '';
  const [top] = langs;
  const share = pct(top.lines / lines);
  const wrote = top.lines * 2 >= lines
    ? `Most of what it wrote was ${top.language}: ${share} of ${plural(lines, 'line')}.`
    : `It wrote ${plural(lines, 'line')} in ${plural(langs.length, 'language')}, ${top.language} the most (${share}).`;
  return `${wrote}${besideCommands(w, 'Lines its commands wrote are not counted.')}`;
}

function skillsText(w) {
  const [skill] = w.skills || [];
  return skill?.calls ? `Your most used skill was ${skill.name}: ${plural(skill.calls, 'use')} in ${plural(skill.sessions || 1, 'session')}.` : '';
}

/** Tokens, with what reading from the cache means. */
function tokensText(w, n) {
  const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = n.tokens || {};
  const total = input + output + cacheRead + cacheWrite;
  if (!total) return '';
  const cached = cacheRead / total;
  const agents = sumOf(Object.values(n.subagentTokens || {}), (x) => x);
  return [
    `The model read and wrote about ${shortCount(total)} tokens (pieces of text).`,
    cached >= 0.5 && `${capital(pct(cached))} of them were read again from its cache, which costs less than reading them anew.`,
    agents && `The agents it started for parts of the work used ${shortCount(agents)} more, counted apart.`,
    n.agentSessions && `${plural(n.agentSessions, 'session')} its agents worked in ${n.agentSessions === 1 ? 'is' : 'are'} not in this count.`
  ].filter(Boolean).join(' ');
}

/** How full the context was, and how often the app put a summary in the place of older messages. */
function contextText(w, { context: c }) {
  if (!c) return '';
  const parts = [];
  if (c.prompts) {
    const share = c.typicalShare === null ? '' : ` (${pct(c.typicalShare)} of its limit)`;
    const most = c.peak > c.typical ? `, and ${shortCount(c.peak)} at most` : '';
    parts.push(`${c.atEnd ? 'At the end of a reply' : 'When it began to answer a prompt'}, the model typically had ${shortCount(c.typical)} tokens in front of it${share}${most}.`);
  }
  if (c.compactions) {
    const where = c.sessionsCompacted > 1 ? ` in ${c.sessionsCompacted} sessions` : '';
    const asked = c.asked === c.compactions ? ' because you asked' : c.asked ? `, ${times(c.asked)} because you asked` : '';
    parts.push(`Older messages were replaced by a summary (compacted) ${times(c.compactions)}${where}${asked}${c.compactedAt ? `, typically at ${shortCount(c.compactedAt)}` : ''}.`);
  }
  return parts.join(' ');
}

/** Most telling first. One that has nothing to say gives no text. */
const SENTENCES = [
  { id: 'overall', title: 'Overall', say: overallText },
  { id: 'projects', title: 'Where it went', say: projectsText },
  { id: 'requests', title: 'How requests went', say: requestsText },
  { id: 'files', title: 'What stayed', say: filesText },
  { id: 'stuck', title: 'Where it got stuck', say: stuckText },
  { id: 'words', title: 'Say it up front', say: wordsText },
  { id: 'errors', title: 'Failed tool calls', say: errorsText },
  { id: 'languages', title: 'What it wrote', say: languagesText },
  { id: 'skills', title: 'Skills', say: skillsText },
  { id: 'tokens', title: 'Tokens', say: tokensText },
  { id: 'context', title: 'Context', say: contextText }
];

/**
 * The sentences, each `{ id, title, text }`. Empty when there is nothing to say (no session with prompts).
 * @param {object} w the result of wrappedForWindow
 */
export function wrappedStory(w) {
  const n = w?.numbers;
  if (!n?.sessionCount) return [];
  return SENTENCES.map(({ id, title, say }) => ({ id, title, text: say(w, n) })).filter((s) => s.text);
}

const FINDING_WORDS = {
  rewritten: { less: 'files written again less often', more: 'files written again more often', figure: pct, what: 'of the files were written again within a week' },
  failed: { less: 'fewer failed tool calls', more: 'more failed tool calls', figure: pct, what: 'of the tool calls failed' },
  time: { less: 'done sooner', more: 'took longer', figure: duration, what: 'was the typical working time' },
  tokens: { less: 'the model wrote less', more: 'the model wrote more', figure: shortCount, what: 'tokens was what the model typically wrote' }
};

/**
 * A finding of work-results.js in words. It says what went together, not why.
 * @returns {{title: string, text: string, figures: {with: string, without: string}}}
 */
export function findingText(f) {
  const words = FINDING_WORDS[f.outcome];
  const round = f.outcome === 'tokens' ? Math.round : (v) => v;
  const figures = { with: words.figure(round(f.with.value)), without: words.figure(round(f.without.value)) };
  return {
    title: `${f.with.label}: ${f.with.value < f.without.value ? words.less : words.more}`,
    text: `${capital(figures.with)} ${words.what}, against ${figures.without} otherwise.`,
    figures
  };
}

/** What the words in Wrapped mean, for the window. */
export const WRAPPED_GLOSSARY = Object.freeze([
  { term: 'Change', text: 'A reply that wrote files, with the prompts before it that led to it. Files a command changed count only where the app lists them, as newer versions of Claude Code do; elsewhere they are not seen.' },
  { term: 'Written again', text: 'A later prompt wrote the file again within seven days, in any session. It can mean something was not right, or that the work went on. A change younger than seven days is not counted yet.' },
  { term: 'Request', text: 'A prompt and the prompts after it that carry on with the same work: a correction, a prompt after you stopped a reply, or, within half an hour, a "go on" or work on the files the last reply worked on. A file nearly every request touches does not join requests. Called a step in the details.' },
  { term: 'Correction', text: 'An estimate from wording: a later prompt that says the reply was not right ("doesn\'t work", "wrong", "olmadı"), or uses "still", "again" or "yine" next to a failure ("still crashes", "yine hata veriyor").' },
  { term: 'Stop', text: 'You stopped a reply before it finished.' },
  { term: 'Still as it was last left', text: 'A file whose last save is the last write a session recorded on it. Each file counts once, as the last session that wrote it left it.' },
  { term: 'Rewritten in a later session', text: 'Another session recorded a write to the file after this one.' },
  { term: 'Rewritten by another app', text: 'Another coding app, whose session records you added to the scan, recorded a write to the file after this one.' },
  { term: 'Changed while a session ran', text: 'The file was saved again, with no write recorded, while a session was running: usually a command it ran (a formatter, a build), or you at the same time.' },
  { term: 'Changed when no session ran', text: 'The file was saved again while no session was running: by you or another program. Only the last save is known, so earlier changes are not seen.' },
  { term: 'Context', text: 'What the model has in front of it when it answers: your messages, its replies, the files it read, and the instructions and tools the app adds. As the app recorded it, in tokens; a share of the limit only where the app records the limit.' },
  { term: 'Compacted', text: 'The app replaced older messages with a summary to make room. What was only in those messages may be missing afterwards.' },
  { term: 'Active time', text: 'Time between records, not counting gaps of more than five minutes.' }
]);
