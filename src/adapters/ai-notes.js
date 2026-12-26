/**
 * What an AI wrote while it worked, its notes between its steps and its thinking, as apps record
 * it, in one shape. For one thing only: the one prompt the user opens in the Network view
 * (AGENTS.md rule 6). Every reader leaves this text out unless it is asked with `withNotes`,
 * which nothing but that view does; the scan, Wrapped and the network itself never do.
 *
 * A note is `{ kind: 'said' | 'thought', text, before }`. `before` is how many tool calls of the
 * same message stand before it. A thought an app recorded without its text (encrypted, redacted
 * or left out) has the text '': it is told to have been there, never made up. `summary: true`
 * says that the record holds it as a summary of a thought. The text is the record's, letter for
 * letter: only the empty space around it is dropped.
 */

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const textIn = (v) => (typeof v === 'string' ? v : isObject(v) && typeof v.value === 'string' ? v.value : '');
const CALL = /^(tool[-_]?(use|call)|function[-_]?call|tool)$/i;
const HIDDEN = /redacted|encrypted/i;
const THOUGHT = /^(thinking|think|reasoning|reasoning_text|thought)$/i;
const SAID = /^(text|output_text|markdown|markdowncontent)?$/i;

/** One note. */
export const noteOf = (kind, text, before = 0, summary = false) => ({ kind, text: typeof text === 'string' ? text.trim() : '', before, ...(summary ? { summary: true } : {}) });

const textsIn = (v) => (Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'string' ? x : textIn(x?.text))).filter((t) => t.trim());

/**
 * The texts of a thought as [text, summary]: the thought itself, from its own field or its parts,
 * and what stands in a field for its summary, each part by itself. A subject with a description is
 * how Gemini's tools keep a thought. Without any of them its text is not in the record: [''].
 */
function thoughtTexts(p) {
  const own = [p.thinking, p.think, p.text, p.reasoning, p.value].map(textIn).find((t) => t.trim());
  const itself = own ? [own] : [p.rawContent, p.content].map(textsIn).find((t) => t.length) || [];
  const all = itself.map((t) => [t, p.summary === true]);
  for (const t of p.summary === true ? [] : textsIn(p.summary)) if (!itself.includes(t)) all.push([t, true]);
  if (all.length) return all;
  return [[[p.subject, p.description].filter((t) => typeof t === 'string' && t.trim()).join('\n'), false]];
}

/**
 * The notes in what an app keeps of a message: a text, or its parts in order. `as` says what a
 * plain text there is. Parts of any other kind (a tool's call or result, a picture) give nothing.
 */
export function notesIn(value, as = 'said') {
  const out = [];
  let calls = 0;
  const add = (kind, text, always = false, summary = false) => {
    if (always || (typeof text === 'string' && text.trim())) out.push(noteOf(kind, text, calls, summary));
  };
  const addThought = (p, always) => thoughtTexts(p).forEach(([text, summary]) => add('thought', text, always, summary));
  for (const p of Array.isArray(value) ? value : [value]) {
    if (typeof p === 'string') add(as, p);
    if (!isObject(p)) continue;
    const type = String(p.type ?? p.kind ?? '');
    if (CALL.test(type) || isObject(p.functionCall)) calls += 1;
    else if (HIDDEN.test(type)) add('thought', '', true);
    else if (THOUGHT.test(type) || p.thought === true) addThought(p, true);
    else if (SAID.test(type)) {
      if (as === 'thought') addThought(p);
      else add(as, textIn(p.text) || textIn(p.value));
    }
  }
  return out;
}

/** Notes as the blocks of a Claude-shaped message, each before the call it was written before. */
export function withNoteBlocks(blocks, notes) {
  if (!notes || !notes.length) return blocks;
  const block = (n) => (n.kind === 'thought' ? { type: 'thinking', thinking: n.text, ...(n.summary ? { summary: true } : {}) } : { type: 'text', text: n.text });
  const out = [];
  let k = 0;
  const upTo = (n) => {
    while (k < notes.length && notes[k].before <= n) out.push(block(notes[k++]));
  };
  blocks.forEach((b, i) => {
    upTo(i);
    out.push(b);
  });
  upTo(Infinity);
  return out;
}
