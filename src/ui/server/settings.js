import fs from 'node:fs';
import { AI_EXTENSIONS } from '../../discovery/editor-extensions.js';
import { PEER_APPS } from '../../discovery/peer-apps.js';
import { normalizeQuarantineWaits } from '../../cleanup/cleanup-engine.js';
import { normalizeCheckEvery } from '../../monitoring/background-check.js';
import { normalizeScanScope } from '../../platform/permissions.js';
import { normalizeWslHomes } from '../../platform/wsl.js';

/** The keys of a list, once each, that name something known. */
const knownKeys = (list, isKnown) => (Array.isArray(list) ? [...new Set(list)] : []).filter(isKnown);

export const isExtensionElsewhere = (key) => AI_EXTENSIONS.some((e) => e.key === key && e.elsewhere);
const isPeerApp = (key) => PEER_APPS.some((p) => p.key === key);

/**
 * AI extensions whose own folders outside the editor its scans read too, and those the user said
 * not now to (keys only; discovery/extension-homes.js).
 */
function normalizeExtensionHomes(raw) {
  const included = knownKeys(raw?.included, isExtensionElsewhere);
  return { included, declined: knownKeys(raw?.declined, isExtensionElsewhere).filter((key) => !included.includes(key)) };
}

/**
 * Other coding apps whose session records a scan reads too, to tell apart who wrote what in the
 * projects they share, and those the user said not now to (keys only; discovery/peer-apps.js).
 * `prompts`: those whose prompts the Network view may show too, asked apart.
 */
export function normalizePeerApps(raw) {
  const included = knownKeys(raw?.included, isPeerApp);
  return {
    included,
    declined: knownKeys(raw?.declined, isPeerApp).filter((key) => !included.includes(key)),
    prompts: knownKeys(raw?.prompts, isPeerApp).filter((key) => included.includes(key))
  };
}

const textOr = (value, otherwise) => (typeof value === 'string' ? value : otherwise);
const objectOr = (value, otherwise) => (value && typeof value === 'object' ? value : otherwise);

function pendingUpdateOf(raw) {
  if (typeof raw?.version !== 'string' || typeof raw.stagingDir !== 'string') return null;
  const { version, stagingDir, relocatedFrom, from } = raw;
  return {
    version,
    stagingDir,
    ...(typeof relocatedFrom === 'string' ? { relocatedFrom } : {}),
    ...(typeof from === 'string' ? { from } : {})
  };
}

function readFile(settingsPath) {
  try {
    return objectOr(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), {});
  } catch {
    // The first start, or a file that cannot be read: every default
    return {};
  }
}

/** The user's settings, field by field: what is missing or not understood means the default. */
export function loadSettings(settingsPath) {
  const raw = readFile(settingsPath);
  return {
    homeScanConsentAt: textOr(raw.homeScanConsentAt, null),
    mode: raw.mode === 'live' ? 'live' : 'demo',
    updateCheckEnabled: raw.updateCheckEnabled !== false,
    scanScope: normalizeScanScope(raw.scanScope),
    pendingUpdate: pendingUpdateOf(raw.pendingUpdate),
    scanPermissionsReviewedAt: textOr(raw.scanPermissionsReviewedAt, null),
    // Review-first groups the user chose to keep, by app: { appKey: [group keys] }
    keptReviewGroups: objectOr(raw.keptReviewGroups, {}),
    suggestAgain: objectOr(raw.suggestAgain, {}),
    // How long files wait in the Quarantine, chosen in Settings
    quarantineWaits: normalizeQuarantineWaits(raw.quarantineWaits),
    // The Mac app's menu bar summary is on: its numbers are written (see menu-summary.js)
    menuBar: raw.menuBar === true,
    // Follow changes in the scanned app's folders while the app is open (off until the user
    // turns it on), and whether the window has asked about it
    follow: { on: raw.follow?.on === true, asked: raw.follow?.asked === true },
    // How often the scanned apps are looked at while no window is open, in minutes; 0: never
    checkEveryMinutes: normalizeCheckEvery(raw.checkEveryMinutes),
    // Whether the summary shows which app is at work now (off until the user turns it on)
    live: raw.live === true,
    // The app name each of the kept groups' keys belongs to, for Settings
    keptReviewGroupNames: objectOr(raw.keptReviewGroupNames, {}),
    // What the last scheduled deletion did, told once on the next start
    lastScheduledDeletion: typeof raw.lastScheduledDeletion?.at === 'string' ? raw.lastScheduledDeletion : null,
    // Everything scheduled deletions did so far, kept for Settings (numbers only)
    scheduledDeletionTotals: typeof raw.scheduledDeletionTotals?.lastAt === 'string' ? raw.scheduledDeletionTotals : null,
    // Linux homes inside WSL the user added, read for Claude Code and Codex (wsl.js)
    wslHomes: normalizeWslHomes(raw.wslHomes),
    extensionHomes: normalizeExtensionHomes(raw.extensionHomes),
    peerApps: normalizePeerApps(raw.peerApps),
    // The same for scans of an editor: a yes given for a coding app's scans is not one for these
    editorPeerApps: normalizePeerApps(raw.editorPeerApps)
  };
}
