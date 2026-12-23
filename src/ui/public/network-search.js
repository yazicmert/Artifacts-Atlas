/**
 * Finding a file, a prompt or a skill in the Network view, over what the window already shows: the
 * names of the files and skills and the start of each prompt. Nothing is asked of the backend and nothing is kept.
 */
export const RESULT_ROWS = 12;

// Letters a person types without their marks: "gorunum" finds "Görünüm", "istanbul" "İstanbul"
const PLAIN = { ı: 'i', ß: 'ss', ø: 'o', ł: 'l', đ: 'd', æ: 'ae', œ: 'oe' };

/** A text without case and accents, and for each of its letters the place it has in the original. */
export function foldText(text) {
  let out = '';
  const at = [];
  let i = 0;
  for (const letter of String(text)) {
    const plain = letter.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    const as = PLAIN[plain] ?? plain;
    out += as;
    // One place for each unit of the text, as indexOf counts them (an emoji has two)
    for (let k = 0; k < as.length; k += 1) at.push(i);
    i += letter.length;
  }
  return { text: out, at: [...at, i] };
}

export const wordsOf = (query) => [...new Set(foldText(query).text.split(/\s+/).filter(Boolean))];

/** The parts of a text the words are in, as [from, to] in the text, in order and without overlap. */
export function matchRanges(text, words) {
  const { text: plain, at } = foldText(text);
  const found = [];
  for (const w of words) for (let k = plain.indexOf(w); k >= 0; k = plain.indexOf(w, k + w.length)) found.push([k, k + w.length]);
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const [from, to] of found) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out.map(([from, to]) => {
    // The end is after the whole letter, also where one letter became two
    let end = to;
    while (end < at.length - 1 && at[end] === at[end - 1]) end += 1;
    return [at[from], at[end]];
  });
}

/**
 * The files, prompts and skills every word of the query is in. Files by name: those whose own name begins
 * with a word, then those that have one in it, then those only their folder fits, then the ones most prompts changed. Prompts newest first.
 * Work shown without its prompts has no text to look in.
 * @returns {{files: number[], prompts: number[], skills: number[]}}
 */
export function searchNetwork(net, query) {
  const words = wordsOf(query);
  if (!words.length) return { files: [], prompts: [], skills: [] };
  const holds = (text) => words.every((w) => text.includes(w));
  const files = [];
  net.files.forEach((f, i) => {
    const name = foldText(f.name).text;
    if (!holds(name)) return;
    const own = name.slice(name.lastIndexOf('/') + 1);
    files.push({ i, rank: words.some((w) => own.startsWith(w)) ? 0 : words.some((w) => own.includes(w)) ? 1 : 2 });
  });
  files.sort((a, b) => a.rank - b.rank || net.files[b.i].changedBy - net.files[a.i].changedBy || a.i - b.i);
  const prompts = net.prompts.map((p, i) => i).filter((i) => !net.prompts[i].unread && holds(foldText(net.prompts[i].text || '').text)).reverse();
  const skills = (net.skills || []).map((s, i) => i).filter((i) => net.skills[i].uses && holds(foldText(net.skills[i].name).text));
  return { files: files.map((f) => f.i), prompts, skills };
}
