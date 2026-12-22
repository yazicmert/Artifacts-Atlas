/**
 * The pictures of the menu bar (Mac) and notification area (Windows) summary: the icon of the
 * user's own copy of each app, copied as a PNG into Atlas's data folder so the menu shows it
 * without looking at the app itself. An app without a readable icon that is also an editor
 * extension (Cline, Codex, …) shows the icon its installed extension carries. Static reads only
 * (app-icon.js, windows-icon.js, extension-icon.js); a file's name is made from its content, so
 * it says nothing about the user.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { KNOWN_APP_PROFILES, findKnownAppProfile } from './app-footprint.js';
import { AI_EXTENSIONS } from './editor-extensions.js';
import { readExtensionIconPng } from './extension-icon.js';

export const MENU_ICONS_DIR = 'menu-icons';
const ICON_FILE = /^[0-9a-f]{24}\.png$/;

/** The icon of the extension that is this app inside an editor, from any editor in this home. */
export function extensionIconOfApp({ name, bundleId }, homeDir) {
  const profile = findKnownAppProfile({ name: name || '', bundleId: bundleId || '' });
  const extension = AI_EXTENSIONS.find((e) => e.name.toLowerCase() === String(name || '').toLowerCase() || (profile && e.key === profile.id));
  if (!extension) return null;
  const dirs = KNOWN_APP_PROFILES.filter((p) => p.editor || p.id === 'cursor').flatMap((p) =>
    p.extraLocations.filter((rel) => /^\.[^/]+$/.test(rel)).map((rel) => path.join(homeDir, rel, 'extensions'))
  );
  return readExtensionIconPng(dirs, extension);
}

/** Keeps a picture and returns its file name, or null when there is none. */
export function keepMenuIcon(dir, png) {
  if (!png?.length) return null;
  const name = `${crypto.createHash('sha256').update(png).digest('hex').slice(0, 24)}.png`;
  const file = path.join(dir, MENU_ICONS_DIR, name);
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, png, { mode: 0o600 });
      fs.renameSync(temporary, file);
    }
    return name;
  } catch {
    return null;
  }
}

/** Removes the pictures no listed app shows any more. */
export function pruneMenuIcons(dir, names = []) {
  const folder = path.join(dir, MENU_ICONS_DIR);
  let entries = [];
  try {
    entries = fs.readdirSync(folder);
  } catch {
    return;
  }
  for (const name of entries) {
    if (ICON_FILE.test(name) && !names.includes(name)) fs.rmSync(path.join(folder, name), { force: true });
  }
}
