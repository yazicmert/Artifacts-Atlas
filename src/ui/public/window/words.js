/** The words and numbers of the window: sizes, dates, labels, and text made safe for the page. */
import { uiState } from '/window/state.js';

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const RISK_LABELS = {
  LOW: 'Safe to remove',
  REVIEW: 'Review first',
  HIGH: 'High risk',
  PROTECTED: 'Protected'
};
const ORIGIN_LABELS = {
  VERIFIED: 'Recorded by a session',
  INFERRED: 'Likely from this app',
  UNKNOWN: 'Unknown origin'
};
export const NODE_TYPE_LABELS = {
  AI_APPLICATION: 'App',
  WORKSPACE: 'Project folder',
  SESSION: 'Session',
  OPERATION: 'Tool call',
  ARTIFACT: 'File',
  ARTIFACT_GROUP: 'Group',
  FOLDER: 'Folder',
  UNKNOWN_ORIGIN: 'Unknown origin'
};
export const RISK_DOT_CLASS = {
  LOW: 'dot-safe',
  REVIEW: 'dot-review',
  HIGH: 'dot-high',
  PROTECTED: 'dot-protected'
};

export function sentenceCase(value) {
  const text = String(value || '').replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function riskBadge(risk) {
  if (!RISK_LABELS[risk]) return '';
  return `<span class="badge badge-${risk}">${RISK_LABELS[risk]}</span>`;
}

const ORIGIN_SHORT_LABELS = { VERIFIED: 'Recorded', INFERRED: 'Likely', UNKNOWN: 'Unknown' };

export function originShortBadge(confidence) {
  if (!ORIGIN_SHORT_LABELS[confidence]) return '';
  return `<span class="badge">${ORIGIN_SHORT_LABELS[confidence]}</span>`;
}

/** Explanations from the engine use inline code marks; show them as plain text. */
export function plain(text) {
  return escapeHtml(String(text || '').replace(/`/g, ''));
}

export function originBadge(confidence) {
  if (!ORIGIN_LABELS[confidence]) return '';
  return `<span class="badge">${ORIGIN_LABELS[confidence]}</span>`;
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/* Platform wording: the same window runs inside the macOS app and the Windows app. */
export function isWindows() {
  return uiState.bootstrap?.platform === 'win32';
}

export function deviceName() {
  return isWindows() ? 'this PC' : 'this Mac';
}

export function fileManagerName() {
  return isWindows() ? 'File Explorer' : 'Finder';
}

/** Last segment of a path written with either separator. */
export function baseName(filePath) {
  return String(filePath || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

export function appNameFromPath(appPath) {
  // The picker knows the application's name; a typed path only has its file name
  const listed = [...(uiState.bootstrap?.availableBundles || []), uiState.menuApp].find((b) => b?.bundlePath === appPath);
  return listed ? listed.name : baseName(appPath).replace(/\.(app|lnk|exe)$/i, '');
}

// A path with the home folder written as ~, for notices
export function shortPath(filePath) {
  const home = uiState.bootstrap?.homeDir || '';
  const value = String(filePath || '');
  return home && value.startsWith(home) ? `~${value.slice(home.length)}` : value;
}

/* Names in a sentence: "A, B and C" */
export const nameList = (names, type = 'conjunction') => new Intl.ListFormat('en-GB', { type }).format(names);

export function signedBytes(bytes) {
  if (!bytes) return 'No change';
  return `${bytes > 0 ? '+' : '−'}${formatBytes(Math.abs(bytes))}`;
}

export function formatArtifactTypeLabelClient(type) {
  return (
    {
      REGENERABLE_CACHE: 'Regenerable caches',
      TEMP_FILE: 'Temporary files',
      LOG: 'Diagnostic logs',
      BUILD_OUTPUT: 'Build outputs',
      DERIVED_DATA: 'Derived data',
      SESSION_HISTORY: 'Session histories',
      USER_CONTENT: 'Source & user content',
      MODEL_DATA: 'Model weights & datasets',
      CHECKPOINT: 'State checkpoints',
      UNKNOWN: 'Unclassified'
    }[type] || type
  );
}

export function formatDuration(ms) {
  const minutes = Math.round(Number(ms || 0) / 60000);
  if (minutes < 1 && ms > 0) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min`;
}

export function formatCount(n) {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  return v.toLocaleString('en-US');
}

export function formatShare(x) {
  return x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`;
}

/* The top of Wrapped: what period it shows, four figures, the timeline that leads to any
   earlier week or month, and the numbers in plain sentences (wrapped-story.js), each next to a
   chart of what it says. Bars that lead somewhere are buttons: a week or month, a project. */
export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(t) {
  const d = new Date(t);
  return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

/* Wrapped for an app that keeps its conversations encoded (Antigravity): what the
   conversations' dates and the files linked to them say. On its own when no conversation has a
   transcript a prompt can be read from, else after the rest. Numbers,
   dates, file names and kinds only (wrapped-activity.js). */
export const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// A span that can run for months: days past two days
export function formatSpan(ms) {
  const days = Number(ms || 0) / 86400000;
  return days >= 2 ? `${Math.round(days)} days` : formatDuration(ms);
}
