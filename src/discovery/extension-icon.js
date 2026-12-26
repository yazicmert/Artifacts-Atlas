/**
 * An editor extension's own icon, read from the copy the user has installed, so the window can
 * show it next to its name (as app-icon.js does for applications). Its package.json names a PNG
 * file inside its folder. Static read only: the extension is never run, links are not followed
 * and nothing outside its folder is read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseExtensionFolder } from '../classification/editor-paths.js';
import { lstatOrNull } from '../platform/lstat-or-null.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_ICON_BYTES = 2 * 1024 * 1024;

function regularFile(p, maxBytes) {
  const st = lstatOrNull(p);
  return Boolean(st && st.isFile() && st.size > 0 && st.size <= maxBytes);
}

function iconIn(folder) {
  const manifest = path.join(folder, 'package.json');
  if (!regularFile(manifest, MAX_MANIFEST_BYTES)) return null;
  const { icon } = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
  if (typeof icon !== 'string' || !/\.png$/i.test(icon) || path.isAbsolute(icon)) return null;
  const file = path.resolve(folder, icon);
  if (!file.startsWith(path.resolve(folder) + path.sep) || !regularFile(file, MAX_ICON_BYTES)) return null;
  // Inside the extension's folder even after its parent folders are resolved
  if (!fs.realpathSync(file).startsWith(fs.realpathSync(folder) + path.sep)) return null;
  const data = fs.readFileSync(file);
  return data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ? data : null;
}

/** The icon of an extension ({ ids }) in one of these `extensions` folders, newest version first, or null. */
export function readExtensionIconPng(extensionsDirs, extension) {
  const found = [];
  for (const dir of extensionsDirs || []) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const parsed = e.isDirectory() ? parseExtensionFolder(e.name) : null;
      if (parsed && extension.ids.includes(parsed.id)) found.push({ folder: path.join(dir, e.name), version: parsed.version });
    }
  }
  found.sort((a, b) => String(b.version).localeCompare(String(a.version), 'en', { numeric: true }));
  for (const { folder } of found) {
    try {
      const png = iconIn(folder);
      if (png) return png;
    } catch {
      // A damaged copy: the next version, or none
    }
  }
  return null;
}
