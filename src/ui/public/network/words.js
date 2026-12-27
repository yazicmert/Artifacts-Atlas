/** Words the Network view uses everywhere: counts, lists, times, names and lines. Pure. */

export const num = (n) => n.toLocaleString('en-US');
export const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${num(n)} times`);
export const percent = (n, of) => (n === of ? '100%' : n / of > 0.99 ? 'over 99%' : n && n / of < 0.01 ? 'under 1%' : `${Math.round((n / of) * 100)}%`);
export const joined = (parts, by = ' · ') => parts.filter(Boolean).join(by);
export const andList = (words) => (words.length > 2 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(' and '));
export const capital = (text) => text[0].toUpperCase() + text.slice(1);

export const day = (t) => (t === null ? '' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
export const days = (from, to) => (day(from) === day(to) ? day(from) : `${day(from)} – ${day(to)}`);
export const timeOf = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const clock = (t) => (t === null ? '' : new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }));

/** How long after, in words. */
export function laterText(ms) {
  const min = Math.round(ms / 60000);
  const [n, unit] = min < 60 ? [min, 'minute'] : min < 60 * 36 ? [Math.round(min / 60), 'hour'] : [Math.round(min / 1440), 'day'];
  return n < 1 ? 'right after' : `${n} ${unit}${n === 1 ? '' : 's'} later`;
}

/** A length of time by itself, in words. */
export const spanText = (ms) => (ms < 30000 ? 'under a minute' : laterText(ms).replace(/ later$/, ''));

export const took = (ms) => {
  const min = Math.round(ms / 60000);
  return ms < 60000 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

export const wait = ({ soonest, latest }) => {
  const [a, b] = [soonest, latest].map(spanText);
  return a === b ? (soonest < 30000 ? 'right after' : `after ${a}`) : `after ${a} to ${b}`;
};

export const splitName = (name) => {
  const at = name.lastIndexOf('/');
  return { base: name.slice(at + 1), folder: at > 0 ? name.slice(0, at) : '' };
};

/** Lines in words: "line 4", "lines 40–62 and 80", "lines 1–12, 30–31 and 4 more parts". */
export function rangeText(ranges) {
  const shown = ranges.length > 3 ? ranges.slice(0, 2) : ranges;
  const words = shown.map(([a, b]) => (a === b ? num(a) : `${num(a)}–${num(b)}`));
  if (ranges.length > shown.length) words.push(`${ranges.length - shown.length} more parts`);
  return `${ranges.length === 1 && ranges[0][0] === ranges[0][1] ? 'line' : 'lines'} ${andList(words)}`;
}
