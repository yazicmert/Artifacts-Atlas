/**
 * Wrapped over time: the scan's sessions by week or month and by project, from the dates the
 * scan already has (no record is read for it), each where it began. The window draws it as the way into a period:
 * picking a bar shows Wrapped for that week or month, so recent work does not hide older work.
 * Numbers, project names and dates only.
 */

const DAY_MS = 86400000;
/** Up to this many days from the oldest session to now, the bars are weeks; beyond it, months. */
export const TIMELINE_WEEKS_UP_TO_DAYS = 120;
/** At most this many bars; older sessions are counted apart. */
export const TIMELINE_MAX_BUCKETS = 36;
/** Projects with their own color; the rest share "Other". */
export const TIMELINE_NAMED_PROJECTS = 5;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  return d;
}

function monthStart(t) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function nextBucket(d, unit) {
  return unit === 'week' ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7) : new Date(d.getFullYear(), d.getMonth() + 1, 1);
}

function bucketLabels(d, unit) {
  if (unit === 'month') {
    return { label: MONTHS[d.getMonth()], long: `${MONTHS[d.getMonth()]} ${d.getFullYear()}` };
  }
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6);
  const day = (x) => `${x.getDate()} ${MONTHS[x.getMonth()]}`;
  return { label: day(d), long: `${day(d)} – ${day(end)} ${end.getFullYear()}` };
}

/**
 * @param {Array<{startedAt?:string, endedAt?:string, workspaceId?:string}>} sessions
 * @param {Map<string,{id:string,name:string}>} workspaces by id
 * @param {{now?:number}} options
 */
export function sessionTimeline(sessions, workspaces, { now = Date.now() } = {}) {
  const dated = [];
  for (const s of sessions || []) {
    const t = Date.parse(s.startedAt || s.endedAt || '');
    if (!Number.isFinite(t) || t > now + DAY_MS) continue;
    const ws = s.workspaceId ? workspaces.get(s.workspaceId) : null;
    const end = Date.parse(s.endedAt || '');
    dated.push({ t, end: end > t ? Math.min(end, now) : t, key: ws ? ws.id : '', name: ws ? ws.name : null });
  }
  if (!dated.length) return null;
  dated.sort((a, b) => a.t - b.t);
  const oldest = dated[0].t;
  // A session can go on for weeks after it began
  const newest = dated.reduce((last, s) => Math.max(last, s.end), 0);
  const unit = now - oldest <= TIMELINE_WEEKS_UP_TO_DAYS * DAY_MS ? 'week' : 'month';
  const startOf = unit === 'week' ? weekStart : monthStart;

  // Every bar from the first to now, empty ones too, so a gap shows as a gap
  const buckets = [];
  for (let d = startOf(oldest); d.getTime() <= now; d = nextBucket(d, unit)) {
    const to = nextBucket(d, unit).getTime() - 1;
    buckets.push({ from: d.getTime(), to, ...bucketLabels(d, unit), total: 0, goingOn: 0, byProject: {} });
  }
  const shown = buckets.slice(-TIMELINE_MAX_BUCKETS);
  const firstShown = shown[0].from;

  // A color for each of the projects with the most sessions, in that order, for the whole
  // timeline: a project keeps its color whatever period is picked
  const projects = new Map();
  for (const s of dated) {
    const p = projects.get(s.key) || { id: s.key || null, name: s.name, sessions: 0 };
    p.sessions += 1;
    projects.set(s.key, p);
  }
  const ranked = [...projects.values()].sort((a, b) => b.sessions - a.sessions || String(a.name).localeCompare(String(b.name)));
  ranked.forEach((p, i) => (p.slot = i < TIMELINE_NAMED_PROJECTS ? String(i + 1) : 'other'));
  const slotOf = new Map(ranked.map((p) => [p.id || '', p.slot]));

  let earlier = 0;
  for (const s of dated) {
    // Begun before a bar and used again in it or after it: work of that week too
    for (const x of shown) if (s.t < x.from && s.end >= x.from) x.goingOn += 1;
    if (s.t < firstShown) {
      earlier += 1;
      continue;
    }
    const b = shown.find((x) => s.t >= x.from && s.t <= x.to) || shown[shown.length - 1];
    const slot = slotOf.get(s.key);
    b.total += 1;
    b.byProject[slot] = (b.byProject[slot] || 0) + 1;
  }
  return {
    unit,
    buckets: shown,
    projects: ranked,
    oldest,
    newest,
    earlierSessions: earlier
  };
}
