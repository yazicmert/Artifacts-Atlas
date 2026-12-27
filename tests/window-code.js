import fs from 'node:fs';
import path from 'node:path';

export const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'src', 'ui', 'public');

/** The window's own code as one text: start.js, app.js and its parts in window/. */
export function windowCode() {
  const parts = fs.readdirSync(path.join(PUBLIC_DIR, 'window')).sort().map((name) => path.join('window', name));
  return ['start.js', 'app.js', ...parts].map((file) => fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8')).join('\n');
}
