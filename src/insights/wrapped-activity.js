/**
 * Wrapped for conversations whose records cannot be read: an app that keeps each conversation
 * encoded (Antigravity's `.pb` / `.db`, `container: "opaque"`), so there are no prompts to read.
 * What is shown comes only from what the scan already has: each conversation's dates (its
 * file's dates) and the files linked to it. Nothing is opened or read for it. Numbers, dates,
 * file names and kinds only; never a prompt.
 */

import { isMadeUpTitle } from '../models/entities.js';
import { inodeOf } from '../graph/files.js';

const DAY_MS = 86400000;
/** At most this many file names and conversations are listed. */
export const ACTIVITY_MAX_NAMES = 8;
export const ACTIVITY_MAX_CONVERSATIONS = 5;
export const ACTIVITY_MAX_PLACES = 10;

function dayKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Where a file sits, as a pattern: its folder from the app's own folder (`.gemini/…`,
 * `.antigravity…`) on, IDs and hashes as `<id>`, numbered names as `<n>`, and `*.<ending>` for the
 * file, so a folder's many files are one place. Names only, never what a file says.
 */
export function placePattern(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  const file = parts.pop() || '';
  let from = parts.findIndex((d) => /^\.(?:gemini|antigravity)/i.test(d));
  if (from < 0) from = Math.max(0, parts.length - 3);
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(file);
  return parts
    .slice(from)
    .map((d) => d.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/[0-9a-f]{16,}/gi, '<id>').replace(/^\d{6,}$/, '<n>'))
    .concat(ext ? `*.${ext[1].toLowerCase()}` : '*')
    .join('/');
}

function baseName(p) {
  const parts = String(p || '').split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

/**
 * @param {Array<{id:string, externalSessionId?:string, title?:string|null, startedAt?:string, endedAt?:string}>} sessions
 *   the conversations whose records cannot be read, in the period and project picked
 * @param {Array<{sessionIds?:string[], sizeBytes?:number, physicalInodeKey?:string, canonicalPath?:string, artifactType?:string, quarantined?:boolean}>} artifacts
 * @param {{from?:number|null, to?:number|null}} options
 */
export function recordlessActivity(sessions, artifacts, { from = null, to = null } = {}) {
  const picked = [];
  for (const s of sessions || []) {
    const start = Date.parse(s.startedAt || s.endedAt || '');
    const end = Date.parse(s.endedAt || s.startedAt || '');
    if (!Number.isFinite(start)) continue;
    if (from !== null && Number.isFinite(end) && end < from) continue;
    if (to !== null && start > to) continue;
    picked.push({ s, start, end: Number.isFinite(end) && end >= start ? end : start });
  }
  if (!picked.length) return null;
  picked.sort((a, b) => a.start - b.start);

  // When: days, weekdays (Monday first) and hours, by when each conversation started
  const weekdays = new Array(7).fill(0);
  const hours = new Array(24).fill(0);
  const days = new Map();
  for (const { start } of picked) {
    const d = new Date(start);
    weekdays[(d.getDay() + 6) % 7] += 1;
    hours[d.getHours()] += 1;
    const key = dayKey(start);
    days.set(key, { t: dayStart(start), n: (days.get(key)?.n || 0) + 1 });
  }
  const dayList = [...days.values()].sort((a, b) => a.t - b.t);
  let streak = { days: 0, from: null, to: null };
  let run = 0;
  let runFrom = null;
  for (let i = 0; i < dayList.length; i += 1) {
    const prev = dayList[i - 1];
    // A day after the one before, by the calendar (a summer-time change makes a day 23 or 25 hours)
    const next = prev && Math.round((dayList[i].t - prev.t) / DAY_MS) === 1;
    run = next ? run + 1 : 1;
    if (!next) runFrom = dayList[i].t;
    if (run > streak.days) streak = { days: run, from: runFrom, to: dayList[i].t };
  }
  const busiest = dayList.reduce((best, d) => (!best || d.n > best.n ? d : best), null);

  // How long a conversation's file was being written: first to last save (its file's dates)
  const spans = picked.map((p) => p.end - p.start).filter((ms) => ms > 0).sort((a, b) => a - b);
  const median = spans.length ? spans[Math.floor(spans.length / 2)] : null;

  // The files linked to each conversation, each physical file counted once
  const ids = new Set(picked.map((p) => p.s.id));
  const perSession = new Map();
  const kinds = new Map();
  const names = new Map();
  const places = new Map();
  const seen = new Set();
  let fileCount = 0;
  let fileBytes = 0;
  for (const art of artifacts || []) {
    if (art.quarantined) continue;
    const sids = (art.sessionIds || []).filter((sid) => ids.has(sid));
    if (!sids.length) continue;
    const key = inodeOf(art);
    const first = !seen.has(key);
    seen.add(key);
    const bytes = first ? Number(art.sizeBytes) || 0 : 0;
    if (first) {
      fileCount += 1;
      fileBytes += bytes;
      const kind = art.artifactType || 'UNKNOWN';
      const k = kinds.get(kind) || { kind, files: 0, bytes: 0 };
      k.files += 1;
      k.bytes += bytes;
      kinds.set(kind, k);
      const where = placePattern(art.canonicalPath);
      const pl = places.get(where) || { place: where, files: 0, bytes: 0, sessions: new Set() };
      pl.files += 1;
      pl.bytes += bytes;
      for (const sid of sids) pl.sessions.add(sid);
      places.set(where, pl);
    }
    const name = baseName(art.canonicalPath);
    if (name) {
      const n = names.get(name) || { name, sessions: new Set(), files: 0 };
      for (const sid of sids) n.sessions.add(sid);
      n.files += 1;
      names.set(name, n);
    }
    for (const sid of sids) {
      const e = perSession.get(sid) || { files: 0, bytes: 0 };
      e.files += 1;
      e.bytes += Number(art.sizeBytes) || 0;
      perSession.set(sid, e);
    }
  }

  const label = (s) => {
    const id = String(s.externalSessionId || s.id || '');
    return s.title && !isMadeUpTitle(s) ? s.title : `Conversation ${id.slice(0, 8)}`;
  };
  const conversations = picked
    .map(({ s, start, end }) => ({ label: label(s), startedAt: start, spanMs: end - start, ...(perSession.get(s.id) || { files: 0, bytes: 0 }) }))
    .filter((c) => c.files > 0)
    .sort((a, b) => b.bytes - a.bytes || b.files - a.files)
    .slice(0, ACTIVITY_MAX_CONVERSATIONS);

  return {
    sessionCount: picked.length,
    oldest: picked[0].start,
    newest: picked[picked.length - 1].start,
    activeDays: dayList.length,
    longestStreak: streak,
    busiestDay: busiest ? { day: busiest.t, sessions: busiest.n } : null,
    weekdays,
    hours,
    spans: { measured: spans.length, medianMs: median, longestMs: spans.length ? spans[spans.length - 1] : null },
    files: {
      count: fileCount,
      bytes: fileBytes,
      withFiles: [...perSession.keys()].length,
      kinds: [...kinds.values()].sort((a, b) => b.bytes - a.bytes || b.files - a.files),
      // Names more than one conversation has: what the app keeps for each (never what is in them)
      names: [...names.values()]
        .map((n) => ({ name: n.name, sessions: n.sessions.size, files: n.files }))
        .filter((n) => n.sessions > 1)
        .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name))
        .slice(0, ACTIVITY_MAX_NAMES),
      // Where they are, by pattern: the largest places first
      places: [...places.values()]
        .map((pl) => ({ place: pl.place, files: pl.files, bytes: pl.bytes, sessions: pl.sessions.size }))
        .sort((a, b) => b.bytes - a.bytes || b.files - a.files)
        .slice(0, ACTIVITY_MAX_PLACES)
    },
    conversations
  };
}
