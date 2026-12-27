import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PUBLIC_DIR } from './window-code.js';

// The window has no build step: a wrong name in one import would leave the whole page dead
test('every part of the window finds what it asks the others for, and starts nothing by itself', async (t) => {
  const started = [];
  const element = { dataset: {}, classList: { add() {}, remove() {}, toggle() {} } };
  const listen = (type) => started.push(type);
  const page = {
    window: { addEventListener: listen, matchMedia: () => ({ addEventListener: listen, matches: false }), location: { search: '' } },
    document: { documentElement: element, addEventListener: listen, getElementById: () => assert.fail('the page is not there yet'), querySelector: () => null }
  };
  const before = Object.fromEntries(Object.keys(page).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(page)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const hooks = registerHooks({
    resolve: (asked, context, next) => next(/^\/[\w-]+(\/[\w-]+)?\.js$/.test(asked) ? pathToFileURL(path.join(PUBLIC_DIR, asked)).href : asked, context)
  });
  t.after(() => {
    hooks.deregister();
    for (const [name, was] of Object.entries(before)) was ? Object.defineProperty(globalThis, name, was) : delete globalThis[name];
  });
  await import(pathToFileURL(path.join(PUBLIC_DIR, 'app.js')).href);
  assert.ok(started.includes('DOMContentLoaded'));
});

test('no part of the window imports a name it does not use', () => {
  const files = ['start.js', 'app.js', 'prompt-network.js', ...['window', 'network'].flatMap((folder) => fs.readdirSync(path.join(PUBLIC_DIR, folder)).map((name) => `${folder}/${name}`))];
  for (const file of files) {
    const code = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
    const rest = code.replace(/^import \{[^}]*\} from '[^']+';$/gm, '');
    for (const [, names] of code.matchAll(/^import \{([^}]*)\} from '[^']+';$/gm)) {
      for (const name of names.split(',').map((n) => n.trim()).filter(Boolean)) assert.match(rest, new RegExp(`(?<![\\w$.])${name}(?![\\w$])`), `${file}: ${name}`);
    }
  }
});
