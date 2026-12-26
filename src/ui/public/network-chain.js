/**
 * The chain of a prompt in the Network view: file by file, whose lines it changed, and which
 * later prompts changed its lines, or what stood in their place by then. Words and order only;
 * who changed whose lines is worked out in src/insights/line-origins.js (lineChain) from line
 * numbers. It follows lines, not files: that two prompts changed the same file joins most prompts
 * of a project with most others and says little.
 *
 * It says what is recorded and what is not, and judges nothing: lines are changed again because
 * they were wrong, or because the plan went on.
 */
const num = (n) => n.toLocaleString('en-US');
const linesWord = (n) => `${num(n)} ${n === 1 ? 'line' : 'lines'}`;

/**
 * @returns {Array<{file: number, link: object, state: 'placed'|'partly'|'unplaced'|'unknown', before: Array<object>, after: Array<object>, unsure: boolean, lost: boolean, lostBy: number|null, elsewhere: number}>}
 *   the files a prompt changed; those with the most later prompts first, those whose lines are
 *   not recorded last. `unknown`: who else changed the file, or when, is not known
 */
export function promptChain(net, index) {
  const rank = { placed: 0, partly: 0, unplaced: 1, unknown: 1 };
  return net.prompts[index].files
    .filter((l) => l.changed)
    .map((link) => {
      const chain = net.files[link.file].chain;
      const of = chain?.of.find((o) => o.prompt === index);
      if (!of) return { file: link.file, link, state: 'unknown', before: [], after: [], unsure: true, lost: false, lostBy: null, elsewhere: 0 };
      return {
        file: link.file,
        index,
        link,
        state: !of.placed ? 'unplaced' : of.unplaced ? 'partly' : 'placed',
        // Only those whose own lines it took out; who was there before them is their chain
        before: chain.links.filter((l) => l.to === index && l.own).map((l) => ({ prompt: l.from, own: l.own, lines: l.lines })).sort((a, b) => a.prompt - b.prompt),
        after: chain.links.filter((l) => l.from === index).map((l) => ({ prompt: l.to, own: l.own, lines: l.lines })),
        unsure: of.unsure,
        lost: of.lost,
        lostBy: of.lostBy,
        elsewhere: of.elsewhere
      };
    })
    .sort((a, b) => rank[a.state] - rank[b.state] || b.after.length - a.after.length || b.before.length - a.before.length || (b.link.lines || 0) - (a.link.lines || 0) || a.file - b.file);
}

/** How many later prompts changed lines of a prompt, or what stood in their place. */
export const laterPrompts = (net, index) => new Set(promptChain(net, index).flatMap((c) => c.after.map((a) => a.prompt))).size;

/** What an earlier prompt has to do with this one, in words. */
export const beforeNote = (b) => `this prompt changed ${linesWord(b.own)} of it`;

/** What a later prompt did to the lines of this one, in words. */
export function afterNote(a) {
  if (!a.own) return 'changed what stood in their place';
  return `changed ${num(a.own)} of these lines${a.lines > a.own ? ', and what stood in the place of others' : ''}`;
}

/**
 * What is left of a prompt's lines in a file after its last recorded change, in words; empty when
 * there is nothing to say. `own` are its lines there ([[from, to], …]), null when not known.
 */
export function chainEnd(net, c, own, rangeText) {
  const file = net.files[c.file];
  const out = [];
  if (c.state === 'partly') out.push('Which lines it changed is recorded only in part.');
  if (file.gone) out.push('The file is not there any more.');
  else if (own) out.push(`After the last recorded change, ${rangeText(own)} ${own.length === 1 && own[0][0] === own[0][1] ? 'was' : 'were'} still as it left ${own.length === 1 && own[0][0] === own[0][1] ? 'it' : 'them'}.`);
  else if (!c.lost && c.after.length && c.state === 'placed') out.push('None of its lines were left as it wrote them.');
  if (c.lost) out.push('From there its lines cannot be followed: a later change is not recorded, or not with its lines.');
  if (c.state !== 'unknown' && file.atOnce?.prompts.includes(c.index)) out.push('Another chat worked on this file at the same time, so this may be off.');
  if (c.elsewhere) out.push(`${num(c.elsewhere)} more ${c.elsewhere === 1 ? 'prompt' : 'prompts'} that changed these lines ${c.elsewhere === 1 ? 'is' : 'are'} not listed here.`);
  return out.join(' ');
}
