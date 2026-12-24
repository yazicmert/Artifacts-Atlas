/**
 * What an AI wrote while it worked, its notes between its steps and its thinking, as apps record
 * it, in one shape. For one thing only: the one prompt the user opens in the Network view
 * (AGENTS.md rule 6). Every reader leaves this text out unless it is asked with `withNotes`,
 * which nothing but that view does; the scan, Wrapped and the network itself never do.
 *
 * A note is `{ kind: 'said' | 'thought', text, before }`. `before` is how many tool calls of the
 * same message stand before it. A thought an app recorded without its text (encrypted, redacted
 * or left out) has the text '': it is told to have been there, never made up.
 */
const MAX_NOTE = 40000;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const textIn = (v) => (typeof v === 'string' ? v : isObject(v) && typeof v.value === 'string' ? v.value : '');
const CALL = /^(tool[-_]?(use|call)|function[-_]?call|tool)$/i;
const HIDDEN = /redacted|encrypted/i;
const THOUGHT = /^(thinking|think|reasoning|reasoning_text|thought)$/i;
const SAID = /^(text|output_text|markdown|markdowncontent)?$/i;

/** One note, cut at a length no note a person reads has. */
export const noteOf = (kind, text, before = 0) => ({ kind, text: typeof text === 'string' ? text.trim().slice(0, MAX_NOTE) : '', before });

/** The text of a thought: its own field, else its summary, else a subject with a description. */
function thoughtText(p) {
  for (const v of [p.thinking, p.think, p.text, p.reasoning, p.value]) if (textIn(v).trim()) return textIn(v);
  for (const list of [p.summary, p.content, p.rawContent]) {
    if (typeof list === 'string' && list.trim()) return list;
    if (Array.isArray(list)) {
      const parts = list.map((x) => (typeof x === 'string' ? x : textIn(x?.text))).filter((t) => t.trim());
      if (parts.length) return parts.join('\n\n');
    }
  }
  return [p.subject, p.description].filter((t) => typeof t === 'string' && t.trim()).join(': ');
}

/**
 * The notes in what an app keeps of a message: a text, or its parts in order. `as` says what a
 * plain text there is. Parts of any other kind (a tool's call or result, a picture) give nothing.
 */
export function notesIn(value, as = 'said') {
  const out = [];
  let calls = 0;
  const add = (kind, text, always = false) => {
    if (always || (typeof text === 'string' && text.trim())) out.push(noteOf(kind, text, calls));
  };
  for (const p of Array.isArray(value) ? value : [value]) {
    if (typeof p === 'string') add(as, p);
    if (!isObject(p)) continue;
    const type = String(p.type ?? p.kind ?? '');
    if (CALL.test(type) || isObject(p.functionCall)) calls += 1;
    else if (HIDDEN.test(type)) add('thought', '', true);
    else if (THOUGHT.test(type) || p.thought === true) add('thought', thoughtText(p), true);
    else if (SAID.test(type)) add(as, as === 'thought' ? thoughtText(p) : textIn(p.text) || textIn(p.value));
  }
  return out;
}

/** Notes as the blocks of a Claude-shaped message, each before the call it was written before. */
export function withNoteBlocks(blocks, notes) {
  if (!notes || !notes.length) return blocks;
  const block = (n) => (n.kind === 'thought' ? { type: 'thinking', thinking: n.text } : { type: 'text', text: n.text });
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
