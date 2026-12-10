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

function duration(ms) {
  const minutes = Math.round(Number(ms || 0) / 60000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 6) / 10;
  return `${hours.toLocaleString('en-US')} ${hours === 1 ? 'hour' : 'hours'}`;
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

  // How much work it was
  out.push({
    id: 'overall',
    title: 'Overall',
    text: `You worked with ${app} in ${plural(n.sessionCount, 'session')}: ${plural(n.promptCount, 'prompt')} over about ${duration(n.activeMs)} of active time.`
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
          : `Your prompts went to ${plural(projects.length, 'project')}; ${name} had the most (${pct(share)}).`
    });
  }

  // How requests went: a step is a request and the prompts that carried on with it
  if (n.stepCount > 0) {
    const per = n.promptsPerStep || 0;
    const how =
      per <= 1.3
        ? 'Most requests went through on the first prompt.'
        : per <= 2.2
          ? 'A request usually took one follow-up prompt.'
          : `A request usually took about ${Math.round(per)} prompts: several rounds of back and forth.`;
    const corrected = n.stepsWithCorrections || 0;
    const fix = corrected
      ? ` In ${corrected} of ${plural(n.stepCount, 'request')} (${pct(corrected / n.stepCount)}) you seem to have had to correct it.`
      : ' None seems to have needed a correction.';
    out.push({ id: 'requests', title: 'How requests went', text: how + fix });
  }

  // What is left of what it wrote
  if (n.filesWritten > 0) {
    const kept = n.filesKept || 0;
    const parts = [kept === 0 ? 'none is still as it left it' : `${kept} ${kept === 1 ? 'is' : 'are'} still as it left ${kept === 1 ? 'it' : 'them'}`];
    if (n.filesChangedLater) parts.push(`${n.filesChangedLater} ${n.filesChangedLater === 1 ? 'was' : 'were'} changed later`);
    if (n.filesGone) parts.push(`${n.filesGone} ${n.filesGone === 1 ? 'is' : 'are'} gone`);
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    const share = kept / n.filesWritten;
    const meaning =
      share >= 0.7
        ? ' Most of its work stayed as written.'
        : share <= 0.3
          ? ' Most of it was changed or removed afterwards: usual for drafts and quick tries, worth a look if not.'
          : '';
    out.push({ id: 'files', title: 'What stayed', text: `Of the ${plural(n.filesWritten, 'file')} it wrote, ${list}.${meaning}` });
  }

  // The request that took the most going back and forth
  const hardest = (w.hardestSteps || [])[0];
  if (hardest && hardest.numbers && hardest.numbers.prompts > 1) {
    const h = hardest.numbers;
    const what = [plural(h.prompts, 'prompt'), h.corrections ? plural(h.corrections, 'correction') : '', h.interrupts ? plural(h.interrupts, 'stop') : '', h.toolErrors ? plural(h.toolErrors, 'failed tool call') : '']
      .filter(Boolean)
      .join(', ');
    const asked = hardest.firstPrompt ? `“${excerpt(hardest.firstPrompt).replace(/[.!?;:,]+$/, '')}”` : 'one request';
    out.push({ id: 'stuck', title: 'Where it got stuck', text: `The request that took the most rounds was ${asked}: ${what}. “Where it got stuck” below shows how it went.` });
  }

  // Words that came only after the first prompt, in more than one request
  const words = (w.addedWords || []).filter((x) => x.steps > 1).slice(0, 3).map((x) => x.word);
  if (words.length) {
    out.push({
      id: 'words',
      title: 'Say it up front',
      text: `You often added ${quoteList(words)} only after your first prompt. Saying ${words.length === 1 ? 'it' : 'them'} at the start may save a round.`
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
    out.push({
      id: 'languages',
      title: 'What it wrote',
      text:
        share >= 0.5
          ? `Most of what it wrote was ${top.language}: ${pct(share)} of ${plural(lines, 'line')}.`
          : `It wrote ${plural(lines, 'line')} in ${plural(langs.length, 'language')}, ${top.language} the most (${pct(share)}).`
    });
  }

  // The skill used most
  const skill = (w.skills || [])[0];
  if (skill && skill.calls > 0) {
    out.push({ id: 'skills', title: 'Skills', text: `Your most used skill was ${skill.name}: ${plural(skill.calls, 'use')} in ${plural(skill.sessions || 1, 'session')}.` });
  }

  // Tokens, with what reading from the cache means
  const t = n.tokens || {};
  const total = (t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0);
  if (total > 0) {
    const cached = (t.cacheRead || 0) / total;
    out.push({
      id: 'tokens',
      title: 'Tokens',
      text: `The model read and wrote about ${shortCount(total)} tokens (pieces of text).${cached >= 0.5 ? ` ${pct(cached)} of them were read again from its cache, which costs less than reading them anew.` : ''}`
    });
  }
  return out;
}

/** What the words in Wrapped mean, for the window. */
export const WRAPPED_GLOSSARY = Object.freeze([
  { term: 'Request', text: 'A prompt and the prompts after it that carry on with the same work (a correction, a "go on", or the same files). Called a step in the details.' },
  { term: 'Correction', text: 'A later prompt whose wording says the reply was not right, such as "still", "again" or "doesn\'t work".' },
  { term: 'Stop', text: 'You stopped a reply before it finished.' },
  { term: 'Still as it left it', text: 'A file it wrote that has not changed since. "Changed later" means it changed afterwards; "gone" means it is no longer there.' },
  { term: 'Active time', text: 'Time between records, not counting gaps of more than five minutes.' }
]);
