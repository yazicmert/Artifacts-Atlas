/**
 * What is known of a file or a folder besides its label, in plain words: what it is and how that
 * is known (known-places.js), whether its session and project are still there (belongs-to.js),
 * whether the app deletes it by itself, and how its folder behaved over the last scans
 * (folder-history.js). It explains; nothing here speaks for removing a file or changes what is
 * suggested.
 */
import { placeById } from '../classification/known-places.js';

const DAY_MS = 86400000;
const n = (v) => Number(v).toLocaleString('en-US');
const plural = (v, one, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const size = (bytes) => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.abs(bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

/** What a place is: `{ what, lose, basis, source }`, or null when it is not recognised. */
export function describePlace(id) {
  const rule = id ? placeById(id) : null;
  return rule ? { what: rule.what, lose: rule.lose, basis: rule.basis, source: rule.source } : null;
}

/** That the app deletes files there by itself, or null. `ageDays` of one file, when asked for one. */
export function sweepText(id, ageDays = null) {
  const rule = id ? placeById(id) : null;
  const sweep = rule?.sweep;
  if (!sweep) return null;
  const one = ageDays !== null;
  if (sweep.text) return sweep.text;
  const text = sweep.days === null
    ? `${sweep.by} deletes ${one ? 'this' : 'these'} by itself the next time it cleans up.`
    : `${sweep.by} deletes ${one ? 'this' : 'these'} by itself after ${sweep.days} days${sweep.where ? `, ${sweep.where}` : ''}, unless you set another time.`;
  const still = one && sweep.days !== null && ageDays > sweep.days ? ` This one last changed ${plural(ageDays, 'day')} ago and is still here.` : '';
  return `${text}${rule.sweepNote ? ` ${rule.sweepNote}` : ''}${still}`;
}

/** How a folder behaved over the last scans, or null. */
export function trendText(trend) {
  if (!trend) return null;
  const parts = [];
  if (trend.deltaBytes) parts.push(`This folder ${trend.deltaBytes > 0 ? 'grew' : 'shrank'} by ${size(trend.deltaBytes)} since ${day(trend.since)}.`);
  if (trend.clearedWithinDays) {
    parts.push(`Files do not stay in this folder: in ${plural(trend.scans, 'scan')} since ${day(trend.since)} none was older than ${plural(trend.clearedWithinDays, 'day')}, and Artifact Atlas moved none.`);
  }
  return parts.join(' ') || null;
}

/** For the details pane: `{ place, facts: [text] }` of one file. */
export function fileFacts(artifact, { belongs, trends, keyOf, now = Date.now() }) {
  const id = artifact.knownPlace?.id;
  const facts = [];
  const session = belongs.session(artifact);
  if (session?.state === 'gone') facts.push('The session it belongs to has no record on this disk any more.');
  else if (session && artifact.knownPlace?.sessionId && !placeById(id)?.record) facts.push('The session it belongs to still has its record on this disk.');
  const project = belongs.project(artifact);
  if (project?.state === 'gone') facts.push(`The project it was made for, “${project.name}”, is not where it was. It may have been moved, renamed or deleted.`);
  const changed = Date.parse(artifact.modifiedAt || '');
  const sweep = sweepText(id, Number.isFinite(changed) ? Math.max(0, Math.floor((now - changed) / DAY_MS)) : 0);
  if (sweep) facts.push(sweep);
  const trend = trendText(trends.of(keyOf(artifact.canonicalPath)));
  if (trend) facts.push(trend);
  return { place: describePlace(id), facts };
}

/** For a folder decided as a whole: its files by session and project, and the same facts. */
export function groupFacts(group, { trends }) {
  const facts = [];
  const { count, sessionsGone, projectsGone } = group;
  if (sessionsGone) facts.push(sessionsGone === count ? 'Their sessions have no record on this disk any more.' : `${n(sessionsGone)} of ${plural(count, 'file')} ${sessionsGone === 1 ? 'belongs to a session' : 'belong to sessions'} with no record on this disk any more.`);
  if (projectsGone) facts.push(projectsGone === count ? 'The projects they were made for are not where they were.' : `${n(projectsGone)} of ${plural(count, 'file')} ${projectsGone === 1 ? 'was made for a project that is not where it was' : 'were made for projects that are not where they were'}.`);
  const sweep = sweepText(group.place);
  if (sweep) facts.push(sweep);
  const trend = trendText(trends.of(group.key));
  if (trend) facts.push(trend);
  return facts;
}
