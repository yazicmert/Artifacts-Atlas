import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../src/ui/public/icons.js';
import { extensionIconOfApp, keepMenuIcon, MENU_ICONS_DIR } from '../src/discovery/menu-icons.js';
import { buildMenuSummary, removeMenuSummary, writeMenuSummary } from '../src/graph/menu-summary.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('cline')]);
const QUARANTINE = { heldBytes: 0, heldCount: 0, readyBytes: 0, scheduledBytes: 0, nextDueAt: null };
const app = (name) => ({ name, bundlePath: '/secret/place', summaries: [{ scannedAt: '2026-01-02T00:00:00.000Z', scope: 'a', listedBytes: 5, measuredBytes: 0 }] });

test('MI1. The menu shows the icon an installed extension carries, by a name that says nothing, and leaves none behind', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-icons-')));
  try {
    const home = path.join(dir, 'home');
    const data = path.join(dir, 'data');
    const folder = path.join(home, '.vscode', 'extensions', 'saoudrizwan.claude-dev-3.1.0');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ icon: 'icon.png' }));
    fs.writeFileSync(path.join(folder, 'icon.png'), PNG);
    assert.deepEqual(extensionIconOfApp({ name: 'Cline' }, home), PNG);
    assert.equal(extensionIconOfApp({ name: 'Codex' }, home), null, 'not installed');
    assert.equal(extensionIconOfApp({ name: 'Some Notes App' }, home), null);

    const picture = (a) => ({ icon: keepMenuIcon(data, extensionIconOfApp(a, home)), logo: globalThis.AtlasIcons.logoForApp(a) });
    const summary = buildMenuSummary([app('Cline'), app('Claude Code'), app('Codex')], QUARANTINE, { picture });
    writeMenuSummary(data, summary);
    const [cline, claude, codex] = summary.apps;
    assert.match(cline.icon, /^[0-9a-f]{24}\.png$/);
    assert.deepEqual(fs.readFileSync(path.join(data, MENU_ICONS_DIR, cline.icon)), PNG);
    assert.deepEqual([claude.icon, claude.logo, codex.logo], [null, 'claudecode', null], 'no logo of OpenAI is shipped');
    assert.doesNotMatch(fs.readFileSync(path.join(data, 'menu-summary.json'), 'utf8'), /secret|[\\/]/);

    writeMenuSummary(data, buildMenuSummary([app('Claude Code')], QUARANTINE, { picture }));
    assert.deepEqual(fs.readdirSync(path.join(data, MENU_ICONS_DIR)), [], 'an app no longer listed leaves no icon');
    picture({ name: 'Cline' });
    removeMenuSummary(data);
    assert.deepEqual(fs.readdirSync(path.join(data, MENU_ICONS_DIR)), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MI2. Every logo the menu may name is a file the app ships', () => {
  const source = fs.readFileSync(new URL('../src/ui/public/icons.js', import.meta.url), 'utf8');
  const names = [...source.split('APP_LOGOS = [')[1].split('];')[0].matchAll(/, '([a-z0-9]+)'\]/g)].map((m) => m[1]);
  assert.ok(names.length > 8);
  for (const name of names) {
    const svg = fs.readFileSync(new URL(`../src/ui/public/logos/${name}.svg`, import.meta.url), 'utf8');
    // The Windows menu draws them itself: one or more plain paths on a 24 unit grid
    assert.match(svg, /viewBox="0 0 24 24"/, name);
    assert.match(svg, /<path [^>]*\bd="[^"]+"/, name);
  }
});
