import { sharedProjects } from './peer-links.js';
import { formatArtifactTypeLabel } from '../classification/classification-engine.js';
import { madeWithTotals } from './graph-engine.js';
import { currentTotals } from './scan-totals.js';

/**
 * A report of one scan, as a page and as a CSV, written to the app's data folder when the
 * user asks. It holds numbers, paths and session titles. No prompt or reply text goes into it
 * (AGENTS.md rule 6): a session whose stored title was made up from its ID is named by that ID.
 */

const MADE_UP_TITLE = /^(Claude|Cursor|Codex) Session [\w-]{1,12}$/;
const RISK_LABELS = { LOW: 'Safe to remove', REVIEW: 'Review first', HIGH: 'High risk', PROTECTED: 'Protected' };

export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes) || 0;
  let i = 0;
  while (Math.abs(value) >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${i === 0 ? value : value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[i]}`;
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const csvCell = (v) => {
  const s = String(v ?? '');
  // A leading =, +, - or @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function sessionLabel(session) {
  if (session.title && !MADE_UP_TITLE.test(session.title)) return session.title;
  return `Session ${String(session.externalSessionId || session.id).slice(0, 8)}`;
}

/** The rows of the report, shared by the page and the CSV. */
export function reportData(state, { leftovers = null, copies = null } = {}) {
  const live = (state.artifacts || []).filter((a) => !a.quarantined);
  const scan = state.scan || {};
  const totals = currentTotals(state);
  const kinds = new Map();
  const risks = new Map();
  for (const a of live) {
    const k = kinds.get(a.artifactType) || { count: 0, bytes: 0 };
    k.count += 1;
    k.bytes += a.sizeBytes || 0;
    kinds.set(a.artifactType, k);
    const r = risks.get(a.cleanupClassification) || { count: 0, bytes: 0 };
    r.count += 1;
    r.bytes += a.sizeBytes || 0;
    risks.set(a.cleanupClassification, r);
  }
  const costs = state.promptCosts?.sessions || {};
  const sessions = (state.sessions || [])
    .map((s) => {
      const c = costs[s.id] || { parts: {}, costBytes: 0, costCount: 0 };
      const part = (k) => c.parts?.[k] || { count: 0, bytes: 0 };
      const measured = c.likelyMeasured || { count: 0, bytes: 0 };
      return {
        label: sessionLabel(s),
        startedAt: s.startedAt || '',
        output: part('output'),
        // Named as output by commands it ran (inferred), listed files plus measured folders
        likely: { count: part('likely').count + measured.count, bytes: part('likely').bytes + measured.bytes },
        scratch: part('scratch'),
        kept: part('kept'),
        record: part('record'),
        costBytes: c.costBytes || 0
      };
    })
    .sort((a, b) => b.costBytes - a.costBytes);
  return {
    application: state.application?.name || 'Application',
    scannedAt: scan.completedAt || scan.startedAt || '',
    listedBytes: totals.listedBytes,
    measuredBytes: totals.measuredBytes,
    fileCount: totals.fileCount,
    movedCount: totals.movedCount,
    madeWith: madeWithTotals(live, scan.bulkFolders || []),
    sharedProjects: sharedProjectRows(state),
    truncated: Boolean(scan.truncated),
    kinds: Array.from(kinds, ([type, v]) => ({ label: formatArtifactTypeLabel(type), ...v })).sort((a, b) => b.bytes - a.bytes),
    risks: ['LOW', 'REVIEW', 'HIGH', 'PROTECTED'].map((k) => ({ label: RISK_LABELS[k], ...(risks.get(k) || { count: 0, bytes: 0 }) })),
    sessions,
    worktrees: (leftovers?.worktrees || []).map((w) => ({ name: w.name, path: w.path, bytes: w.bytes, fileCount: w.fileCount, branch: w.git?.branch || '' })),
    buildProjects: (leftovers?.buildProjects || []).map((b) => ({ name: b.name, path: b.path, bytes: b.bytes, count: b.count, rebuild: b.rebuild || '' })),
    copies: copies ? { groupCount: copies.groupCount, duplicateBytes: copies.duplicateBytes } : null,
    growth: state.growth?.comparable ? { since: state.growth.previousScannedAt, deltaBytes: state.growth.deltaBytes } : null
  };
}

/** Projects this app shares with others the user added, each file once, by who wrote it. */
function sharedProjectRows(state) {
  const shared = sharedProjects(state);
  if (!shared) return [];
  const app = state.application?.name || 'This app';
  return shared.projects.flatMap((r) =>
    [[`only ${app}`, r.own], ...shared.apps.map((a) => [`only ${a.name}`, r.peers[a.key]]), ['several of them', r.several], ['no record', r.none]]
      .filter(([, p]) => p?.count > 0)
      .map(([who, p]) => ({ name: r.name, path: r.path, who, count: p.count, bytes: p.bytes }))
  );
}

export function reportCsv(data) {
  const rows = [['section', 'name', 'files', 'bytes', 'size', 'detail']];
  rows.push(['total', data.application, data.fileCount, data.listedBytes + data.measuredBytes, formatBytes(data.listedBytes + data.measuredBytes), data.scannedAt]);
  for (const m of madeWithRows(data)) rows.push(['made with the app', m.label, m.count, m.bytes, formatBytes(m.bytes), m.detail]);
  for (const k of data.kinds) rows.push(['kind', k.label, k.count, k.bytes, formatBytes(k.bytes), '']);
  for (const r of data.risks) rows.push(['risk', r.label, r.count, r.bytes, formatBytes(r.bytes), '']);
  for (const s of data.sessions) {
    rows.push(['session', s.label, s.output.count + s.scratch.count + s.kept.count + s.record.count, s.costBytes, formatBytes(s.costBytes), `left behind beyond its output (at least); started ${s.startedAt}`]);
    if (s.likely.count > 0) {
      rows.push(['session likely', s.label, s.likely.count, s.likely.bytes, formatBytes(s.likely.bytes), 'named as output by commands it ran (inferred, at least)']);
    }
  }
  for (const r of data.sharedProjects || []) rows.push(['shared project', r.name, r.count, r.bytes, formatBytes(r.bytes), `${r.who}: ${r.path}`]);
  for (const w of data.worktrees) rows.push(['worktree', w.name, w.fileCount, w.bytes, formatBytes(w.bytes), w.path]);
  for (const b of data.buildProjects) rows.push(['build output', b.name, b.count, b.bytes, formatBytes(b.bytes), b.rebuild ? `${b.path} (${b.rebuild})` : b.path]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/** Made with the app (recorded, likely) next to the app's own folders and project files. */
function madeWithRows(data) {
  const m = data.madeWith;
  if (!m) return [];
  return [
    { label: 'Recorded', count: m.recorded.count, bytes: m.recorded.bytes, detail: 'named by a write tool call of a session' },
    {
      label: 'Likely',
      count: m.likely.count + m.likely.measuredFileCount,
      bytes: m.likely.bytes + m.likely.measuredBytes,
      detail: 'named as output by a command a session ran (inferred)'
    },
    { label: "The app's own folders", count: m.appData.count, bytes: m.appData.bytes, detail: 'kept by the app' },
    {
      label: 'Your project folders',
      count: m.projects.count + m.projects.measuredFileCount,
      bytes: m.projects.bytes + m.projects.measuredBytes,
      detail: 'not counted as made by the app'
    }
  ];
}

export function reportHtml(data, { appVersion = '' } = {}) {
  const total = data.listedBytes + data.measuredBytes;
  const date = data.scannedAt ? new Date(data.scannedAt).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' }) : '';
  const table = (head, rows) =>
    rows.length === 0
      ? ''
      : `<table><thead><tr>${head.map((h, i) => `<th${i > 0 ? ' class="num"' : ''}>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c, i) => `<td${i > 0 ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`;
  const section = (title, body, note = '') => (body ? `<section><h2>${escapeHtml(title)}</h2>${note ? `<p class="note">${escapeHtml(note)}</p>` : ''}${body}</section>` : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(data.application)} report</title>
<style>
:root { --bg: #fcfcfb; --ink: #1b1b1a; --ink-2: #5c5c58; --line: #e4e4e0; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #161615; --ink: #ededeb; --ink-2: #a3a39e; --line: #2c2c2a; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 56px 24px 80px; }
.kicker { color: var(--ink-2); font-size: 13px; margin: 0 0 6px; }
h1 { font-size: 30px; letter-spacing: -0.02em; margin: 0; }
.total { font-size: 44px; font-weight: 600; letter-spacing: -0.03em; margin: 28px 0 0; font-variant-numeric: tabular-nums; }
.meta { color: var(--ink-2); margin: 2px 0 0; }
section { margin-top: 44px; }
h2 { font-size: 13px; font-weight: 600; color: var(--ink-2); margin: 0 0 10px; }
.note { color: var(--ink-2); font-size: 13px; margin: -4px 0 12px; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 9px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; font-weight: 500; color: var(--ink-2); }
td.num, th.num { text-align: right; padding-left: 16px; white-space: nowrap; }
.path { display: block; color: var(--ink-2); font: 12px ui-monospace, "SF Mono", Menlo, Consolas, monospace; overflow-wrap: anywhere; }
footer { margin-top: 56px; color: var(--ink-2); font-size: 12px; }
</style>
</head>
<body>
<main>
<p class="kicker">Artifact Atlas report</p>
<h1>${escapeHtml(data.application)}</h1>
<p class="total">${formatBytes(total)}</p>
<p class="meta">${data.fileCount.toLocaleString('en-US')} files listed${data.measuredBytes ? `, ${formatBytes(data.measuredBytes)} more measured` : ''} · scanned ${escapeHtml(date)}${data.movedCount ? `, without ${data.movedCount.toLocaleString('en-US')} ${data.movedCount === 1 ? 'file' : 'files'} moved to the Quarantine since` : ''}${data.growth ? ` · ${data.growth.deltaBytes >= 0 ? '+' : '−'}${formatBytes(Math.abs(data.growth.deltaBytes))} since the scan of ${escapeHtml(new Date(data.growth.since).toLocaleDateString('en-US', { dateStyle: 'medium' }))}` : ''}</p>
${section(
  'Made with the app',
  table(['Where it came from', 'Files', 'Size'], madeWithRows(data).filter((m) => m.count > 0).map((m) => [`${escapeHtml(m.label)}<span class="path">${escapeHtml(m.detail)}</span>`, m.count.toLocaleString('en-US'), formatBytes(m.bytes)])),
  'Recorded and likely are lower bounds: a command counts only when it names what it makes. Files past a file limit are not in this table.'
)}
${section('By cleanup risk', table(['Risk', 'Files', 'Size'], data.risks.filter((r) => r.count > 0).map((r) => [escapeHtml(r.label), r.count.toLocaleString('en-US'), formatBytes(r.bytes)])))}
${section('By kind', table(['Kind', 'Files', 'Size'], data.kinds.map((k) => [escapeHtml(k.label), k.count.toLocaleString('en-US'), formatBytes(k.bytes)])))}
${section(
  'What each session left behind',
  table(['Session', 'Its output', 'Likely made', 'Left behind'], data.sessions.slice(0, 50).map((s) => [`${escapeHtml(s.label)}${s.startedAt ? `<span class="path">${escapeHtml(new Date(s.startedAt).toLocaleDateString('en-US', { dateStyle: 'medium' }))}</span>` : ''}`, formatBytes(s.output.bytes), formatBytes(s.likely.bytes), formatBytes(s.costBytes)])),
  'At least: "likely made" counts only what a command a session ran names as its output (installs, builds, folders, redirected output); other files its commands made are not counted. Sessions are named by the title the app keeps for them, or by their ID; neither prompts nor commands are included.'
)}
${section(
  'Projects shared with other AI apps',
  table(['Project', 'Written by', 'Files', 'Size'], (data.sharedProjects || []).map((r) => [`${escapeHtml(r.name)}<span class="path">${escapeHtml(r.path)}</span>`, escapeHtml(r.who), r.count.toLocaleString('en-US'), formatBytes(r.bytes)])),
  'By the session records of these apps, each file counted once. A file several of them wrote is not split.'
)}
${section('Worktrees', table(['Worktree', 'Files', 'Size'], data.worktrees.map((w) => [`${escapeHtml(w.name)}<span class="path">${escapeHtml(w.path)}</span>`, w.fileCount.toLocaleString('en-US'), formatBytes(w.bytes)])))}
${section('Build outputs by project', table(['Project', 'Files', 'Size'], data.buildProjects.map((b) => [`${escapeHtml(b.name)}<span class="path">${escapeHtml(b.path)}${b.rebuild ? ` · ${escapeHtml(b.rebuild)}` : ''}</span>`, b.count.toLocaleString('en-US'), formatBytes(b.bytes)])))}
${data.copies && data.copies.groupCount > 0 ? section('Identical files', `<p>${data.copies.groupCount.toLocaleString('en-US')} groups of files with identical content; ${formatBytes(data.copies.duplicateBytes)} is held by copies beyond one of each.</p>`) : ''}
${data.truncated ? '<p class="note">This scan reached its file limit: files past it are in the total but not in the tables.</p>' : ''}
<footer>Made by Artifact Atlas${appVersion ? ` ${escapeHtml(appVersion)}` : ''} on this computer. Nothing in it was sent anywhere.</footer>
</main>
</body>
</html>
`;
}
