/**
 * What It Knew in the Network view: how an app came to know the project, prompt by prompt
 * (src/insights/project-knowledge.js). Each chat fills up with the files it opens and the next one
 * begins empty; above it stands how many files of the project were opened at all. Counts and names
 * only, in shades of the ink. It says what was opened, never what a model understood.
 */
const num = (n) => n.toLocaleString('en-US');
/** With fewer prompts than this a chart says nothing the sentence does not. */
export const MIN_COLUMNS = 3;
const some = (n, one, many = `${one}s`) => (n === 1 ? `1 ${one}` : `${num(n)} ${many}`);
const andList = (w) => (w.length > 2 ? `${w.slice(0, -1).join(', ')} and ${w.at(-1)}` : w.join(' and '));

export const CHAT_ROWS = 8;
export const MAX_COLUMNS = 160;

/** What the chat of a prompt had open before it, and how it came by its files; empty when nothing is known. */
export function knewText(p) {
  const k = p.knew;
  if (!k) return '';
  const opened = [k.fresh ? `${num(k.fresh)} for the first time` : '', k.back ? `${num(k.back)} again that an earlier chat had opened` : '', k.again ? `${num(k.again)} again after a summary` : ''].filter(Boolean);
  if (!k.had && !opened.length && !k.known) return '';
  return `Before this prompt, its chat had opened ${k.had ? some(k.had, 'file') : 'no file'} of the project.${opened.length ? ` For it, the app opened ${andList(opened)}.` : ''}`;
}

/** One app's way into the project, in a sentence or two. */
export function knowledgeText(a, app, { days = null } = {}) {
  const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${num(n)} times`);
  const later = [a.back ? `${times(a.back)} by a later chat` : '', a.again ? `${times(a.again)} after older messages were replaced by a summary` : ''].filter(Boolean);
  return `In ${some(a.chats.length, 'chat')}, ${app} opened ${some(a.files, 'file')} of this project${days ? ` in the last ${days} days` : ''}.${later.length ? ` Files opened before were opened again ${andList(later)}.` : a.chats.length > 1 ? ' No later chat opened any of them again.' : ''}`;
}

/** The prompts as columns, at most MAX_COLUMNS: neighbours of the same chat are put together. */
export function knowledgeColumns(points) {
  const by = Math.max(1, Math.ceil(points.length / MAX_COLUMNS));
  const out = [];
  let left = 0;
  for (const p of points) {
    const last = out.at(-1);
    if (last && left > 0 && last.chat === p.chat && !p.summary) {
      last.points.push(p);
      left -= 1;
    } else {
      out.push({ chat: p.chat, points: [p] });
      left = by - 1;
    }
  }
  return out.map(({ chat, points: own }) => {
    const sum = (k) => own.reduce((n, p) => n + p[k], 0);
    const { open, ever } = own.at(-1);
    // With a summary in between, more was opened than is open now
    const fresh = Math.min(sum('fresh'), open);
    const again = Math.min(sum('back') + sum('again'), open - fresh);
    return { chat, open, ever, fresh, again, summary: own.some((p) => p.summary), prompts: own.map((p) => p.prompt), opened: { fresh: sum('fresh'), back: sum('back'), again: sum('again'), known: sum('known') } };
  });
}

/** What a column says when the pointer is on it. */
export function columnText(c, chats) {
  const o = c.opened;
  const parts = [o.fresh ? `${num(o.fresh)} for the first time` : '', o.back ? `${num(o.back)} again in a new chat` : '', o.again ? `${num(o.again)} again after a summary` : '', o.known ? `${num(o.known)} it had open` : ''].filter(Boolean);
  return `Chat ${c.chat + 1} of ${chats}${c.prompts.length > 1 ? `, ${some(c.prompts.length, 'prompt')}` : ''}: opened ${andList(parts) || 'none'}. ${some(c.open, 'file')} open in this chat by then, ${num(c.ever)} opened in all.`;
}

const W = 760;
const H = 190;
/** The chart: a column a prompt, a gap where another chat goes on, and the line of all files above. */
export function knowledgeChart(a, nth, wroteAt) {
  const cols = knowledgeColumns(a.points);
  const gaps = cols.slice(1).filter((c, i) => c.chat !== cols[i].chat).length;
  const gap = gaps ? Math.min(8, (W * 0.25) / gaps) : 0;
  const step = Math.min(46, (W - gaps * gap) / cols.length);
  const top = Math.max(...cols.map((c) => c.ever));
  const y = (n) => 14 + (H - 15) * (1 - n / top);
  let x = 0;
  const line = [];
  const bars = cols.map((c, i) => {
    if (i && cols[i - 1].chat !== c.chat) x += gap;
    const at = x;
    x += step;
    const w = Math.max(0.6, step - (step > 4 ? 1.5 : 0));
    const rest = c.open - c.fresh - c.again;
    const part = (cls, from, n) => (n ? `<rect class="${cls}" x="${at.toFixed(2)}" y="${y(from + n).toFixed(2)}" width="${w.toFixed(2)}" height="${(y(from) - y(from + n)).toFixed(2)}"/>` : '');
    line.push(line.length ? `H${at.toFixed(2)}V${y(c.ever).toFixed(2)}H${x.toFixed(2)}` : `M${at.toFixed(2)} ${y(c.ever).toFixed(2)}H${x.toFixed(2)}`);
    const dot = c.prompts.some((p) => p !== null && wroteAt.has(p)) ? `<circle class="is-wrote" cx="${(at + w / 2).toFixed(2)}" cy="7" r="3.5"/>` : '';
    return `<g data-column="${nth}:${i}">${part('is-open', 0, rest)}${part('is-again', rest, c.again)}${part('is-fresh', rest + c.again, c.fresh)}${dot}<rect class="is-hit" x="${at.toFixed(2)}" y="0" width="${step.toFixed(2)}" height="${H}"/></g>`;
  });
  return { cols, svg: `<svg class="net-knew-chart" viewBox="0 0 ${Math.max(x, 60).toFixed(0)} ${H}" style="max-width:${Math.max(x, 60).toFixed(0)}px" aria-hidden="true"><path class="is-base" d="M0 ${H - 0.5}H${x.toFixed(2)}"/>${bars.join('')}<path class="is-ever" d="${line.join('')}"/></svg>` };
}
