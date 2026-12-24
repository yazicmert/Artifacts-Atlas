/**
 * How the AI worked its way from one prompt to what it did, for the Network view: what it had
 * looked at, what it wrote or thought then, and what it did next, in the order the app recorded
 * them. Read only for the one prompt the user opens, for display, and kept nowhere (AGENTS.md
 * rule 6). Pure: it works on the notes and calls prompt-flow.js gives with `notesOf`.
 *
 * It shows what stands in the record and adds no reading of its own. A note follows what was
 * looked at before it; that it follows from it is for the person to judge. Written thinking is
 * what the AI put down, which need not be all that led to its answer, and the view says so. A
 * step without a note says so and is never filled in. Which words of the prompt come up again is
 * found by their beginnings alone, and is called an estimate.
 */
import path from 'node:path';
import { fold, isStopword } from './prompt-flow.js';

export const MAX_NOTE_CHARS = 4000;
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
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g
];
const NAMED_KEY = /\b((?:[A-Za-z0-9]+[-_])*(?:password|passwd|secret|token|api[-_]?key|access[-_]?key)["'`]?\s*[:=]\s*["'`]?)([^\s"'`,;)]{8,})/gi;
/** A text with what looks like a key, a token or a password left out. */
export function withoutKeys(text) {
  let out = String(text || '');
  for (const re of KEYS) out = out.replace(re, HIDDEN);
  return out.replace(NAMED_KEY, (whole, name, value) => (/\d/.test(value) || value.length >= 20 ? `${name}${HIDDEN}` : whole));
}

const WORD = /[\p{L}\p{N}]+/gu;
/** How a word begins, enough to know it again with another ending; null for one that says little. */
function beginning(word) {
  const w = fold(word);
  return w.length < 3 || /^\d+$/.test(w) || isStopword(w) ? null : w.slice(0, 5);
}
const beginningsOf = (text) => new Set([...String(text).matchAll(WORD)].map((m) => beginning(m[0])).filter(Boolean));
/** The words of a text that begin like one of `known`: [from, to, beginning]. */
function marksIn(text, known) {
  const out = [];
  for (const m of text.matchAll(WORD)) {
    const b = beginning(m[0]);
    if (b && known.has(b)) out.push([m.index, m.index + m[0].length, b]);
  }
  return out;
}

/** Its words without the marks of Markdown, which are not drawn here. */
const plain = (text) =>
  text
    .replace(/^```.*$/gm, '')
    .replace(/^#{1,6} +/gm, '')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const cutTo = (text, max) => (text.length <= max ? { text } : { text: text.slice(0, max).replace(/\s+\S*$/, ''), more: text.length - max });

/**
 * The rows of one prompt. `nameOf` gives a file as the window may show it: { name, key }, its
 * name only, and its key when the network has it.
 *
 * A row is `{ kind: 'drew', context, notes, answer? }`, what it had in front of it since the row
 * before and what it wrote then, or `{ kind: 'did', context, files }`, the files it changed. `named`
 * are the prompt's words that come up in the names of its files.
 */
export function promptReasoning({ text = '', time = null, notes = [], calls = [], interrupted = false }, nameOf = (p) => ({ name: path.basename(p), key: null })) {
  const prompt = cutTo(withoutKeys(text), MAX_PROMPT_CHARS);
  const asked = beginningsOf(prompt.text);
  const found = new Set();
  const rows = [];
  let hidden = 0;
  let context = null;
  let cutAny = 0;

  const empty = () => ({ files: [], runs: [], commands: 0, searches: 0, web: 0, agents: 0, other: 0 });
  const addFile = (list, p) => {
    const f = nameOf(p);
    if (!list.some((x) => (f.key ? x.key === f.key : x.name === f.name && !x.key))) list.push(f);
  };
  const since = (at) => (at !== null && time !== null && at >= time ? at - time : null);
  const items = [...notes.map((n) => ({ note: n, order: n.order })), ...calls.map((c) => ({ call: c, order: c.order ?? 0 }))].sort((a, b) => a.order - b.order);
  for (const { note, call } of items) {
    if (note) {
      if (!note.text) {
        hidden += 1;
        continue;
      }
      const { text: shown, more = 0 } = cutTo(plain(withoutKeys(note.text)), MAX_NOTE_CHARS);
      cutAny += more;
      const marks = marksIn(shown, asked);
      for (const [, , b] of marks) found.add(b);
      const last = rows.at(-1);
      const told = { kind: note.kind, text: shown, marks, ...(more ? { more } : {}) };
      if (!context && last && last.kind === 'drew' && last.notes.length) last.notes.push(told);
      else rows.push({ kind: 'drew', after: since(note.time), context, notes: [told] });
      context = null;
      continue;
    }
    const ran = call.labels || [];
    if (call.changed?.length && !(call.failed && call.kind === 'change')) {
      const last = rows.at(-1);
      // Changes one after the other, with nothing looked at in between, are one step
      const row = last?.kind === 'did' && !context ? last : { kind: 'did', after: since(call.time), context, files: [] };
      if (row !== last) rows.push(row);
      context = null;
      for (const p of call.changed) addFile(row.files, p);
      if (!ran.length) continue;
    }
    context ||= empty();
    if (call.kind === 'change') {
      // A change that ended with an error changed nothing: it is something the AI saw
      context.failedChanges = (context.failedChanges || 0) + (call.failed ? 1 : 0);
      if (!call.failed) context.other += 1;
    } else if (ran.length) {
      ran.forEach((kind, i) => {
        const untold = Boolean(call.untold?.includes(kind)) || (call.endUntold && !call.failed) || (call.failed && (i < ran.length - 1 || Boolean(call.unclear?.includes(kind))));
        if (RUNS.has(kind)) context.runs.push({ kind, failed: Boolean(call.failed) && !untold, ...(untold ? { untold: true } : {}) });
      });
    } else if (call.read?.length) for (const p of call.read) addFile(context.files, p);
    else if (call.kind === 'look') context.searches += 1;
    else if (call.kind === 'web') context.web += 1;
    else if (call.kind === 'agent') context.agents += 1;
    else if (call.kind === 'command') context.commands += 1;
    else context.other += 1;
  }
  if (context) rows.push({ kind: 'drew', after: null, context, notes: [] });
  // What it wrote after its last step is its answer
  const last = rows.at(-1);
  if (last?.kind === 'drew' && last.notes.length && last.notes.at(-1).kind === 'said' && !interrupted) last.answer = true;
  // A word of the prompt can also come up as the name of a file
  for (const r of rows) {
    const names = [...(r.context?.files || []), ...(r.files || [])].map((f) => f.name.replace(/([a-z])([A-Z])/g, '$1 $2')).join(' ');
    const named = [...beginningsOf(names)].filter((b) => asked.has(b));
    for (const b of named) found.add(b);
    if (named.length) r.named = named;
  }
  const kept = rows.length > MAX_ROWS ? [...rows.slice(0, MAX_ROWS - 1), rows.at(-1)] : rows;
  return {
    prompt: { text: prompt.text, ...(prompt.more ? { more: prompt.more } : {}), marks: marksIn(prompt.text, found) },
    words: { asked: asked.size, found: found.size },
    rows: kept,
    ...(rows.length > kept.length ? { left: rows.length - kept.length } : {}),
    notes: { said: notes.filter((n) => n.kind === 'said').length, thought: notes.filter((n) => n.kind === 'thought' && n.text).length, hidden },
    ...(cutAny ? { cut: cutAny } : {})
  };
}
