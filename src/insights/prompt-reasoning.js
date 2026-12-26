/**
 * How the AI worked its way from one prompt to what it did, for the Network view: what it had
 * looked at, what it wrote or thought then, and what it did next, in the order the app recorded
 * them. Read only for the one prompt the user opens, for display, and kept nowhere (AGENTS.md
 * rule 6). Pure: it works on the notes and calls prompt-flow.js gives with `notesOf`.
 *
 * It shows what stands in the record, whole and letter for letter (only what looks like a key is
 * left out, and said so in its place), and adds no reading of its own. A note follows what was
 * looked at before it; that it follows from it is for the person to judge. Written thinking is
 * what the AI put down, which need not be all that led to its answer, and the view says so. A
 * step without a note says so and is never filled in. Which words of the prompt come up again is
 * found by their letters alone, and is called an estimate. Which earlier thought one builds on is
 * recorded by no app: told is only what came before it, and where the same names stood.
 */
import path from 'node:path';
import { fold, isStopword } from './prompt-flow.js';

// Far more than an AI writes at once: a text is shown whole and as it stands in the record
export const MAX_NOTE_CHARS = 200_000;
export const MAX_PROMPT_CHARS = 3000;
export const MAX_ROWS = 300;
const RUNS = new Set(['test', 'build', 'check']);

const HIDDEN = '[hidden: looks like a key]';
const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,})/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bxox[abeoprs]-[0-9A-Za-z-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g,
  /\b(?:hf_[A-Za-z0-9]{20,}|whsec_[A-Za-z0-9+/=]{16,}|ya29\.[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})/g,
  // The password of an address, and what follows Bearer or Basic
  /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+(?=@)/gi,
  /(?<=\b(?:Bearer|Basic)\s{1,8})(?=[A-Za-z0-9._~+/-]*\d)[A-Za-z0-9._~+/-]{16,}=*/g
];
const NAMED_KEY = /(?<![A-Za-z0-9])((?:password|passwd|secret|token|api[-_]?key|access[-_]?key)["'`]?\s{0,8}[:=]\s{0,8}["'`]?)([^\s"'`,;)]{8,})/gi;
/** A text with what looks like a key, a token or a password left out. */
export function withoutKeys(text) {
  let out = String(text || '');
  for (const re of KEYS) out = out.replace(re, HIDDEN);
  return out.replace(NAMED_KEY, (whole, name, value) => (/\d/.test(value) || value.length >= 20 ? `${name}${HIDDEN}` : whole));
}

const WORD = /[\p{L}\p{N}]+/gu;
// Scripts that put no spaces between words
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
/** The words of a text: [from, to, folded]. */
function wordsOf(text) {
  const out = [];
  for (const m of text.matchAll(WORD)) {
    if (!UNSPACED.test(m[0])) out.push([m.index, m.index + m[0].length, fold(m[0])]);
    else for (const s of segmenter.segment(m[0])) if (s.isWordLike) out.push([m.index + s.index, m.index + s.index + s.segment.length, fold(s.segment)]);
  }
  return out;
}
const says = (w) => w.length >= (UNSPACED.test(w) ? 2 : 3) && !/^\d+$/.test(w) && !isStopword(w);

// Endings of words (folded): an English one stands alone, Turkish ones also one after the other
const ENGLISH_ENDING = /^(?:s|es|ed|d|ing|ings|er|ers|ly|able|ion|ions|ation|ations|ment|ments)$/;
const TURKISH_ENDING = /^(?:l[ae]r|[dt][ae]n?|[nysm]?[iu]n?|[ys]?[ae]|[mn][iu]z|l[iu]k?|s[iu]z|c[iu]|m[ae]k?|[iu]?yor|[dt][iu]|m[iu]s|[ae]c[ae][kg]|y?l[ae]|n?d?[ae]?k[iu]|m|k|r|n)$/;
/** Whether a text is such an ending. Told letter by letter: one pattern for it could take forever. */
function isEnding(text) {
  if (!text || text.length > 24) return false;
  if (ENGLISH_ENDING.test(text)) return true;
  const reached = [true];
  for (let to = 1; to <= text.length; to += 1) {
    reached[to] = false;
    for (let from = Math.max(0, to - 4); from < to && !reached[to]; from += 1) reached[to] = reached[from] && TURKISH_ENDING.test(text.slice(from, to));
  }
  return reached[text.length];
}
// A short word has little to know it by: only its commonest endings count
const SHORT_ENDING = /^(?:s|es|ed|ing|[aeiu]|[dt][ae]n?|[ny][iuae]|s[iu]|l[ae]r.{0,4})$/;
const SOFT = { k: 'g', p: 'b', t: 'd', c: 'c' };
/** Whether two folded words are one word with other endings. An estimate, from the letters alone. */
export function sameWord(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let p = 0;
  while (p < short.length && short[p] === long[p]) p += 1;
  const [x, y] = [short.slice(p), long.slice(p)];
  if (UNSPACED.test(a) || p < 3) return false;
  if (!x) return short.length < 5 ? SHORT_ENDING.test(y) : isEnding(y);
  // remove, removing; story, stories; kitap, kitabı
  if (x === 'e' && p >= 4 && /^(?:ing|ings|ion|ions|ation|ations|able)$/.test(y)) return true;
  if (x === 'y' && p >= 3 && /^(?:ies|ied)$/.test(y)) return true;
  if (p >= 3 && SOFT[x] && y[0] === SOFT[x] && isEnding(y.slice(1))) return true;
  return p >= 5 && isEnding(x) && isEnding(y);
}

/** The words that were asked, and each word of another text as the asked one it is, or null. */
function matcherOf(text) {
  const byStart = new Map();
  const seen = new Map();
  let count = 0;
  const known = (w) => {
    if (seen.has(w)) return seen.get(w);
    const found = says(w) ? (byStart.get(w.slice(0, 3)) || []).find((k) => sameWord(k, w)) ?? null : null;
    seen.set(w, found);
    return found;
  };
  for (const [, , w] of wordsOf(text)) {
    if (!says(w) || known(w)) continue;
    const start = w.slice(0, 3);
    byStart.set(start, [...(byStart.get(start) || []), w]);
    count += 1;
    seen.clear();
  }
  return { count, known, marks: (t) => wordsOf(t).map(([from, to, w]) => [from, to, known(w)]).filter(([, , k]) => k) };
}

const PIECE = /[\p{L}\p{N}_$./-]+/gu;
/** The names in a text that only a file or a part of code has: tax.js, cartTotal, cart_total. */
function namesIn(text) {
  const out = [];
  for (const [piece] of text.matchAll(PIECE)) {
    const w = piece.replace(/^[./-]{1,3}/, '').replace(/[./-]{1,3}$/, '').split('/').at(-1);
    if (w.length < 4 || w.length > 80) continue;
    const dot = w.lastIndexOf('.');
    if ((dot > 0 && /^[a-z][a-z0-9]{0,5}$/i.test(w.slice(dot + 1)) && /[a-z_]/i.test(w.slice(0, dot))) || /[a-z][A-Z]/.test(w) || /[a-z]_[a-z]/i.test(w)) out.push(w);
  }
  return out;
}
const MAX_EARLIER = 2;
/**
 * For each row with a text, the earlier ones that name the same file or part of code, letter for
 * letter: [{ row, names }], those with the rarest names first. That a step names what an earlier
 * one did is a fact of the record; that it builds on it is not, and is not said. Words in common
 * are no sign of it: held against a real record of this project, steps shared them as often with
 * the steps of other prompts (32% against 30%), names three times as often (37% against 12%).
 * Steps from before a summary are not named: the AI had the summary in their place.
 */
export function earlierSteps(rows) {
  const told = rows.map((r) => new Set((r.notes || []).flatMap((n) => namesIn(n.text))));
  const held = rows.map((r, k) => new Set([...told[k], ...[...(r.context?.files || []), ...(r.files || [])].map((f) => f.name)]));
  const often = new Map();
  for (const names of held) for (const w of names) often.set(w, (often.get(w) || 0) + 1);
  let from = 0;
  return rows.map((r, k) => {
    if (r.context?.summaries) from = k;
    if (!told[k].size) return [];
    const out = [];
    for (let j = from; j < k; j += 1) {
      const names = [...told[k]].filter((w) => held[j].has(w)).sort((a, b) => often.get(a) - often.get(b));
      if (names.length) out.push({ row: j, names: names.slice(0, 3), weight: names.reduce((sum, w) => sum + 1 / often.get(w), 0) });
    }
    return out.sort((a, b) => b.weight - a.weight || b.row - a.row).slice(0, MAX_EARLIER).map(({ row, names }) => ({ row, names }));
  });
}

const cutTo = (text, max) => (text.length <= max ? { text } : { text: text.slice(0, max).replace(/\s+\S*$/, ''), more: text.length - max });

/**
 * The rows of one prompt. `nameOf` gives a file as the window may show it: { name, key }, its
 * name only, and its key when the network has it. `changed` are all files the network has as
 * changed by the prompt: one that no step holds is told apart, without a place among them.
 *
 * A row is `{ kind: 'drew', context, notes, answer? }`, what it had in front of it since the row
 * before and what it wrote then, or `{ kind: 'did', context, files, agent? }`, the files it (or a
 * subagent) changed. `named` are the prompt's words that come up in the names of its files, and
 * `hidden` how many thoughts are recorded there without their text. `earlier` are steps before
 * it that name the same files or parts of code (earlierSteps). `skills` are the uses of
 * this prompt ({ name, order }): their names only, where they were started.
 */
export function promptReasoning({ text = '', time = null, notes = [], calls = [], skills = [], changed = [], interrupted = false }, nameOf = (p) => ({ name: path.basename(p), key: null })) {
  const prompt = cutTo(withoutKeys(text), MAX_PROMPT_CHARS);
  const asked = matcherOf(prompt.text);
  const rows = [];
  let hidden = 0;
  let unplaced = 0;
  let context = null;
  let cutAny = 0;

  const empty = () => ({ files: [], runs: [], commands: 0, searches: 0, web: 0, agents: 0, other: 0 });
  const holds = (list, f) => list.some((x) => (f.key ? x.key === f.key : x.name === f.name && !x.key));
  const addFile = (list, p) => {
    const f = nameOf(p);
    if (!holds(list, f)) list.push(f);
  };
  const since = (at) => (at !== null && time !== null && at >= time ? at - time : null);
  const count = (what) => {
    context ||= empty();
    context[what] = (context[what] || 0) + 1;
  };
  /** The row at hand holds the thoughts recorded without their text before it. */
  const take = (row) => {
    if (row.context?.agentFiles) row.context.agentFiles = Number(row.context.agentFiles.length ?? row.context.agentFiles);
    if (unplaced) row.hidden = (row.hidden || 0) + unplaced;
    unplaced = 0;
    context = null;
    return row;
  };
  const did = (files, at, agent = false) => {
    const last = rows.at(-1);
    // Changes one after the other, with nothing looked at in between, are one step
    const row = last?.kind === 'did' && !context && Boolean(last.agent) === agent ? last : { kind: 'did', after: since(at), context, files: [], ...(agent ? { agent } : {}) };
    if (row !== last) rows.push(row);
    take(row);
    for (const p of files) addFile(row.files, p);
  };

  const items = [...notes.map((n) => ({ note: n, order: n.order })), ...skills.map((s) => ({ skill: s, order: s.order ?? 0 })), ...calls.map((c) => ({ call: c, order: c.order ?? 0 }))].sort((a, b) => a.order - b.order);
  // What a subagent changed stands where it was done by the clock: it can work while the AI goes on
  for (const c of calls) {
    const own = (c.agent || []).filter((x) => x.changed?.length && !(x.failed && x.kind === 'change'));
    if (!own.length) continue;
    const at = Math.max(...own.map((x) => x.time ?? -Infinity));
    let k = items.findIndex((x) => x.call === c);
    if (Number.isFinite(at)) while (k + 1 < items.length && ((items[k + 1].note || items[k + 1].call || items[k + 1].skill)?.time ?? Infinity) <= at) k += 1;
    items.splice(k + 1, 0, { agent: own.flatMap((x) => x.changed), time: Number.isFinite(at) ? at : null });
  }
  for (const { note, call, agent, skill, time: at } of items) {
    if (skill) {
      context ||= empty();
      context.skills = [...new Set([...(context.skills || []), skill.name])];
      continue;
    }
    if (agent) {
      did(agent, at, true);
      continue;
    }
    if (note) {
      if (note.kind === 'summary') {
        count('summaries');
        continue;
      }
      if (!note.text) {
        hidden += 1;
        unplaced += 1;
        continue;
      }
      const { text: shown, more = 0 } = cutTo(withoutKeys(note.text), MAX_NOTE_CHARS);
      cutAny += more;
      const last = rows.at(-1);
      const told = { kind: note.kind, text: shown, ...(note.summary ? { summary: true } : {}), marks: asked.marks(shown), ...(more ? { more } : {}) };
      if (!context && last && last.kind === 'drew' && last.notes.length) take(last).notes.push(told);
      else {
        const row = { kind: 'drew', after: since(note.time), context, notes: [told] };
        rows.push(take(row));
      }
      continue;
    }
    const ran = call.labels || [];
    // A command can read files, change some and test them. What a failed call named was not read
    if (call.read?.length && !call.failed) {
      context ||= empty();
      for (const p of call.read) addFile(context.files, p);
    }
    const made = call.changed?.length > 0 && !(call.failed && call.kind === 'change');
    if (made) {
      did(call.changed, call.time);
      if (!ran.length) continue;
    }
    if (call.kind === 'change') {
      // A change that ended with an error changed nothing: it is something the AI saw
      count(call.failed ? 'failedChanges' : 'other');
    } else if (ran.length) {
      context ||= empty();
      ran.forEach((kind, i) => {
        const untold = Boolean(call.untold?.includes(kind)) || (call.endUntold && !call.failed) || (call.failed && (i < ran.length - 1 || Boolean(call.unclear?.includes(kind))));
        if (RUNS.has(kind)) context.runs.push({ kind, failed: Boolean(call.failed) && !untold, ...(untold ? { untold: true } : {}) });
      });
    } else if (call.kind === 'look' && call.failed) count('failedLooks');
    else if (call.kind === 'command' && call.failed) count('failedCommands');
    else if (call.read?.length || (call.skill && !call.failed)) continue;
    else count({ look: 'searches', web: 'web', agent: 'agents', command: 'commands' }[call.kind] || 'other');
    // What a subagent looked at the AI did not see itself: only how many files it was
    if (call.agent) context.agentFiles = [...new Set([...(context.agentFiles || []), ...call.agent.filter((x) => !x.failed).flatMap((x) => x.read || [])])];
  }
  if (context) rows.push(take({ kind: 'drew', after: null, context, notes: [] }));
  else if (unplaced) {
    if (!rows.length) rows.push({ kind: 'drew', after: null, context: null, notes: [] });
    take(rows.at(-1));
  }
  // What it wrote after its last step is its answer
  const last = rows.at(-1);
  if (last?.kind === 'drew' && last.notes.length && last.notes.at(-1).kind === 'said' && !interrupted) last.answer = true;
  // A word of the prompt can also come up as the name of a file
  for (const r of rows) {
    const names = [...(r.context?.files || []), ...(r.files || [])].map((f) => f.name.replace(/([a-z])([A-Z])/g, '$1 $2')).join(' ');
    const named = [...new Set(asked.marks(names).map(([, , w]) => w))];
    if (named.length) r.named = named;
  }
  // Of very many, those in between are left out, but not the files they changed
  const kept = rows.length > MAX_ROWS ? [...rows.slice(0, MAX_ROWS - 1), { ...rows.at(-1), passed: rows.slice(MAX_ROWS - 1, -1).flatMap((r) => r.files || []) }] : rows;
  earlierSteps(kept).forEach((earlier, k) => {
    if (earlier.length) kept[k] = { ...kept[k], earlier };
  });
  const found = new Set(kept.flatMap((r) => [...(r.notes || []).flatMap((n) => n.marks.map(([, , w]) => w)), ...(r.named || [])]));
  const placed = rows.flatMap((r) => r.files || []);
  const also = [];
  for (const p of changed) if (!holds(placed, nameOf(p))) addFile(also, p);
  return {
    prompt: {
      text: prompt.text,
      ...(prompt.more ? { more: prompt.more } : {}),
      marks: asked.marks(prompt.text).filter(([, , w]) => found.has(w)),
      // Where each word begins and ends, for the picture of it
      words: wordsOf(prompt.text).map(([from, to]) => [from, to])
    },
    words: { asked: asked.count, found: found.size },
    rows: kept,
    ...(also.length ? { also } : {}),
    ...(interrupted ? { stopped: true } : {}),
    ...(rows.length > kept.length ? { left: rows.length - kept.length } : {}),
    notes: { said: notes.filter((n) => n.kind === 'said').length, thought: notes.filter((n) => n.kind === 'thought' && n.text).length, hidden },
    ...(cutAny ? { cut: cutAny } : {})
  };
}
