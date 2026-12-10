/**
 * `new Date(ms).toISOString()` for file times, faster: a walk formats three times per file, and
 * files of one folder usually share a day, so the date part is reused and only the time of day
 * is built. Gives exactly what toISOString gives (a test compares them); times before 1970 or
 * after 9999 use toISOString itself.
 */
const MS_PER_DAY = 86400000;
const MAX_FAST_MS = 253402300799999; // 9999-12-31T23:59:59.999Z

let cachedDay = NaN;
let cachedDayText = '';

function two(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

export function isoFromMs(msValue) {
  const ms = Math.trunc(Number(msValue));
  if (!(ms >= 0 && ms <= MAX_FAST_MS)) return new Date(msValue).toISOString();
  const day = Math.floor(ms / MS_PER_DAY);
  if (day !== cachedDay) {
    cachedDay = day;
    cachedDayText = new Date(day * MS_PER_DAY).toISOString().slice(0, 11);
  }
  let rest = ms - day * MS_PER_DAY;
  const h = Math.floor(rest / 3600000);
  rest -= h * 3600000;
  const m = Math.floor(rest / 60000);
  rest -= m * 60000;
  const s = Math.floor(rest / 1000);
  const milli = rest - s * 1000;
  return `${cachedDayText}${two(h)}:${two(m)}:${two(s)}.${milli < 10 ? `00${milli}` : milli < 100 ? `0${milli}` : milli}Z`;
}
