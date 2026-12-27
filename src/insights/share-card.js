/**
 * The numbers of the picture a user can save and share from Wrapped (src/ui/public/share-card.js
 * draws it). Of the last scan as a whole, not of a period: what the app keeps now, without the
 * user's project folders and without AI models, and how many files and sessions that is. The app's
 * name, a date and numbers only: never a prompt, a project, a session's title, a file's name or a
 * path. Pure; nothing is read for it.
 */
import { sizePartOf, sizeParts } from '../graph/scan-history.js';
import { inodeOf } from '../graph/files.js';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
export const MAX_CARD_BYTES = 700 * 1024;

const COUNTED = new Set(['sessions', 'temp', 'other']);

/** What the picture says, or why there is none: { reason: 'NO_SCAN' | 'NOT_WHOLE' | 'NOTHING' }. */
export function shareCard(state, { sample = false } = {}) {
  const scan = state?.scan;
  if (!scan || !state.application?.name) return { reason: 'NO_SCAN' };
  const parts = scan.status === 'CANCELLED' ? null : sizeParts(state);
  if (!parts) return { reason: 'NOT_WHOLE' };
  const bytes = [...COUNTED].reduce((sum, id) => sum + (parts[id] || 0), 0);
  if (!bytes) return { reason: 'NOTHING' };
  const files = new Set();
  let quarantined = false;
  for (const a of state.artifacts || []) {
    if (a.quarantined) quarantined = true;
    else if (COUNTED.has(sizePartOf(a))) files.add(inodeOf(a));
  }
  return {
    app: state.application.name,
    scannedAt: scan.completedAt || scan.startedAt || null,
    bytes,
    files: files.size,
    sessions: new Set((state.sessions || []).map((s) => s.externalSessionId || s.id)).size,
    // Folders of AI extensions the user added are counted with the editor's own
    withExtensions: Boolean(scan.scope?.extensionHomes?.length),
    // Something was not read, so there may be more
    atLeast: Boolean(scan.slowFolders?.length || scan.permissionLimitations?.length),
    quarantined,
    sample: Boolean(sample)
  };
}

/** The bytes of the picture the window drew, or null for anything but a PNG of the card's size. */
export function cardPng(base64) {
  if (typeof base64 !== 'string' || base64.length > MAX_CARD_BYTES * 1.4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const png = Buffer.from(base64, 'base64');
  if (png.length < 45 || png.length > MAX_CARD_BYTES) return null;
  if (png.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n' || png.toString('latin1', 12, 16) !== 'IHDR') return null;
  return png.readUInt32BE(16) === CARD_WIDTH && png.readUInt32BE(20) === CARD_HEIGHT ? png : null;
}
