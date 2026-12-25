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

const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;

const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`);

function duration(ms) {
  const minutes = Math.round(Number(ms || 0) / 60000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `about ${plural(minutes, 'minute')}`;
  const hours = Math.round(minutes / 6) / 10;
  return `about ${hours.toLocaleString('en-US')} ${hours === 1 ? 'hour' : 'hours'}`;
}

function shortCount(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} billion`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million`;
  if (n >= 1e4) return `${Math.round(n / 1e3)} thousand`;
  return n.toLocaleString('en-US');
}

function excerpt(text, max = 80) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const quoteList = (items) => {
  const q = items.map((w) => `“${w}”`);
  return q.length <= 1 ? q.join('') : `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}`;
};

/** How many prompts requests took, by the typical one: a few long ones would pull an average up. */
function promptsPerRequest(sizes, n) {
  const total = (sizes || []).reduce((s, b) => s + b.requests, 0);
  if (!total) return `Requests took ${(n.promptsPerStep || 0).toFixed(1)} prompts on average.`;
  const single = sizes[0].requests;
  if (single === total) return total === 1 ? 'The one request took a single prompt.' : 'Every request took a single prompt.';
  if (single * 2 > total) return `Most requests took a single prompt (${pct(single / total)}).`;
  let seen = 0;
  const typical = sizes.find((b) => (seen += b.requests) * 2 >= total);
  return typical.label === '1' ? 'Half of the requests took a single prompt, the others more.' : `A request typically took ${typical.label === '6+' ? 'six prompts or more' : `${typical.label} prompts`}.`;
}

/**
 * The sentences, most telling first. Each: { id, title, text }. Empty when there is nothing
 * to say (no session with prompts).
 * @param {object} w the result of wrappedForWindow
 */
export function wrappedStory(w) {
  const n = w && w.numbers;
  if (!n || !n.sessionCount) return [];
  const app = (w.application && w.application.name) || 'the app';
  const out = [];
  // Changes made by commands alone, which the figures of files and lines leave out
  const byCommand = w.results?.totals?.byCommand || 0;

  // How much work it was
  out.push({
    id: 'overall',
    title: 'Overall',
    text: `You worked with ${app} in ${plural(n.sessionCount, 'session')}: ${plural(n.promptCount, 'prompt')} over ${duration(n.activeMs)} of active time.`
  });

  // Where the prompts went: one project carrying most of them colors everything below
  const projects = (w.projects || []).filter((p) => p.prompts > 0);
  if (projects.length > 1 && n.promptCount > 0) {
    const top = projects[0];
    const share = top.prompts / n.promptCount;
    const name = top.name || 'work outside a project';
    out.push({
      id: 'projects',
      title: 'Where it went',
      text:
        share >= 0.6
          ? `${pct(share)} of your prompts were for ${name}, so what follows is mostly about it. Pick another project, or an earlier week or month on the timeline, to see the rest.`
          : `Your prompts went to ${plural(Math.max(w.projectCount || 0, projects.length), 'project')}; ${name} had the most (${pct(share)}).`
    });
  }

  // How requests went: a step is a request and the prompts that carried on with it
  if (n.stepCount > 0) {
    const how = promptsPerRequest(w.requestSizes, n);
    const corrected = n.stepsWithCorrections || 0;
    const fix = corrected
      ? ` In ${corrected.toLocaleString('en-US')} of ${plural(n.stepCount, 'request')} (${pct(corrected / n.stepCount)}) you seem to have had to correct it, going by your wording.`
      : ' None seems to have needed a correction.';
    out.push({ id: 'requests', title: 'How requests went', text: how + fix });
  }

  // What is left of what it wrote: each file once, as the last session that wrote it left it.
  // Only a file's last save time is known; it is compared with when each session wrote and ran
  if (n.filesWritten > 0) {
    const kept = n.filesKept || 0;
    const count = (k, one, many) => `${k.toLocaleString('en-US')} ${k === 1 ? one : many}`;
    const inSession = (n.filesChangedInSession || 0) + (n.filesChangedInOtherSession || 0);
    const outside = n.filesChangedOutside || 0;
    const otherChange = Math.max(0, (n.filesChangedLater || 0) - inSession - outside);
    const parts = [kept === 0 ? 'none is still as it was last left' : `${count(kept, 'is', 'are')} still as ${kept === 1 ? 'it was' : 'they were'} last left`];
    if (n.filesRewrittenLater) parts.push(`${count(n.filesRewrittenLater, 'was', 'were')} rewritten in a later session`);
    if (n.filesRewrittenByOtherApp) parts.push(`${count(n.filesRewrittenByOtherApp, 'was', 'were')} rewritten later by another app you added to the scan`);
    if (inSession) parts.push(`${count(inSession, 'was', 'were')} changed while a session ran (by a command it ran, or by you)`);
    if (outside) parts.push(`${count(outside, 'was', 'were')} changed by you or another program while no session ran`);
    if (otherChange) parts.push(`${count(otherChange, 'was', 'were')} changed later`);
    if (n.filesGone) parts.push(`${count(n.filesGone, 'is', 'are')} gone`);
    if (n.filesUnknown) parts.push(`what became of ${count(n.filesUnknown, 'is', 'is')} not known`);
    if (n.filesFolderGone) parts.push(`${count(n.filesFolderGone, 'was', 'were')} in project folders that are no longer where they were (moved, renamed or deleted), so what became of ${n.filesFolderGone === 1 ? 'it' : 'them'} is not known`);
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    const many = n.filesInManySessions ? ` ${plural(n.filesInManySessions, 'file')} ${n.filesInManySessions === 1 ? 'was' : 'were'} worked on in more than one session.` : '';
    out.push({ id: 'files', title: 'What stayed', text: `${n.filesWritten === 1 ? 'Of the one file' : `Of the ${plural(n.filesWritten, 'file')}`} it wrote, ${list}.${many}${byCommand ? ' Files only its commands changed are not among them.' : ''}` });
  }

  // The request that took the most going back and forth
  const hardest = (w.hardestSteps || [])[0];
  if (hardest && hardest.numbers && (hardest.numbers.prompts > 1 || hardest.numbers.corrections || hardest.numbers.interrupts)) {
    const h = hardest.numbers;
    const what = [plural(h.prompts, 'prompt'), h.corrections ? plural(h.corrections, 'correction') : '', h.interrupts ? plural(h.interrupts, 'stop') : '', h.toolErrors ? plural(h.toolErrors, 'failed tool call') : '']
      .filter(Boolean)
      .join(', ');
    const asked = hardest.firstPrompt ? `“${excerpt(hardest.firstPrompt).replace(/[.!?;:,]+$/, '')}”` : 'one request';
    out.push({ id: 'stuck', title: 'Where it got stuck', text: `The request with the most going back and forth was ${asked}: ${what}. “Where it got stuck” below shows how it went.` });
  }

  // Words that came only after the first prompt, in more than one request
  const words = (w.addedWords || []).filter((x) => x.steps > 1).slice(0, 3).map((x) => x.word);
  if (words.length) {
    out.push({
      id: 'words',
      title: 'Say it up front',
      text: `In more than one request you added ${quoteList(words)} only after your first prompt. Saying ${words.length === 1 ? 'it' : 'them'} at the start may save a round.`
    });
  }

  // Failed tool calls, when they were a real share
  if (n.toolCalls >= 10 && n.toolErrors / n.toolCalls >= 0.1) {
    out.push({
      id: 'errors',
      title: 'Failed tool calls',
      text: `${n.toolErrors} of its ${plural(n.toolCalls, 'tool call')} (${pct(n.toolErrors / n.toolCalls)}) failed: it often had to try again.`
    });
  }

  // What it wrote, by language
  const langs = w.languages || [];
  const lines = langs.reduce((s, l) => s + l.lines, 0);
  if (lines > 0) {
    const top = langs[0];
    const share = top.lines / lines;
    const commands = ' Lines its commands wrote are not counted.';
    out.push({
      id: 'languages',
      title: 'What it wrote',
      text:
        share >= 0.5
          ? `Most of what it wrote was ${top.language}: ${pct(share)} of ${plural(lines, 'line')}.${byCommand ? commands : ''}`
          : `It wrote ${plural(lines, 'line')} in ${plural(langs.length, 'language')}, ${top.language} the most (${pct(share)}).${byCommand ? commands : ''}`
    });
  }

  // The skill used most
  const skill = (w.skills || [])[0];
  if (skill && skill.calls > 0) {
    out.push({ id: 'skills', title: 'Skills', text: `Your most used skill was ${skill.name}: ${plural(skill.calls, 'use')} in ${plural(skill.sessions || 1, 'session')}.` });
  }

  // Tokens, with what reading from the cache means
  const t = n.tokens || {};
  const helpers = Object.values(n.subagentTokens || {}).reduce((a, b) => a + b, 0);
  const total = (t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0);
  if (total > 0) {
    const cached = (t.cacheRead || 0) / total;
    out.push({
      id: 'tokens',
      title: 'Tokens',
      text: `The model read and wrote about ${shortCount(total)} tokens (pieces of text).${cached >= 0.5 ? ` ${pct(cached)} of them were read again from its cache, which costs less than reading them anew.` : ''}${
        helpers ? ` The agents it started for parts of the work used ${shortCount(helpers)} more, counted apart.` : ''
      }${n.agentSessions ? ` ${plural(n.agentSessions, 'session')} its agents worked in ${n.agentSessions === 1 ? 'is' : 'are'} not in this count.` : ''}`
    });
  }

  // How full the context was, and how often the app put a summary in the place of older messages
  const c = n.context;
  if (c && (c.prompts || c.compactions)) {
    const parts = [];
    if (c.prompts) {
      const share = c.typicalShare !== null ? ` (${pct(c.typicalShare)} of its limit)` : '';
      parts.push(`${c.atEnd ? 'At the end of a reply' : 'When it began to answer a prompt'}, the model typically had ${shortCount(c.typical)} tokens in front of it${share}${c.peak > c.typical ? `, and ${shortCount(c.peak)} at most` : ''}.`);
    }
    if (c.compactions) {
      const asked = c.asked === c.compactions ? ' because you asked' : c.asked ? `, ${times(c.asked)} because you asked` : '';
      parts.push(`Older messages were replaced by a summary (compacted) ${times(c.compactions)}${c.sessionsCompacted > 1 ? ` in ${c.sessionsCompacted} sessions` : ''}${asked}${c.compactedAt ? `, typically at ${shortCount(c.compactedAt)}` : ''}.`);
    }
    out.push({ id: 'context', title: 'Context', text: parts.join(' ') });
  }
  return out;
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
    text: `${figures.with} ${words.what}, against ${figures.without} otherwise.`,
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
