import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createAtlasServer } from '../src/ui/server.js';
import { cardPng, shareCard } from '../src/insights/share-card.js';
import { cardAlt, cardSize, cardText, rowsFor } from '../src/ui/public/share-card.js';

const GB = 1024 ** 3;
const file = (id, artifactType, sizeBytes, more = {}) => ({ canonicalPath: `/Users/ada/secret-project/${id}`, physicalInodeKey: id, artifactType, sizeBytes, ...more });
const state = (more = {}, scan = {}) => ({
  application: { name: 'Claude Code' },
  scan: { status: 'COMPLETED', completedAt: '2026-06-10T10:00:00Z', totalPhysicalBytes: 0, measuredPhysicalBytes: 0, ...scan },
  sessions: [{ id: 'a', externalSessionId: 'one', title: 'A private title' }, { id: 'b', externalSessionId: 'one' }, { id: 'c', externalSessionId: 'two' }],
  artifacts: [file('1', 'SESSION_HISTORY', 100), file('1', 'SESSION_HISTORY', 100), file('2', 'LOG', 50), file('3', 'MODEL_DATA', 9000), file('4', 'SOURCE_CODE', 7000, { workspaceId: 'w' }), file('5', 'LOG', 30, { quarantined: true })],
  ...more
});

test('the picture counts what the app keeps: no projects, no models, a file with two names once', () => {
  const card = shareCard(state());
  assert.deepEqual([card.bytes, card.files, card.sessions, card.quarantined, card.atLeast], [150, 2, 2, true, false]);
  const said = JSON.stringify([card, cardText(card), cardAlt(card)]);
  for (const secret of ['secret-project', 'private title', '/Users']) assert.ok(!said.includes(secret), secret);
});

test('a size that is not whole gives no picture, and unread folders say at least', () => {
  assert.equal(shareCard(state({}, { status: 'CANCELLED' })).reason, 'NOT_WHOLE');
  assert.equal(shareCard(state({}, { truncated: true })).reason, 'NOT_WHOLE');
  assert.equal(shareCard(state({ artifacts: [] })).reason, 'NOTHING');
  assert.equal(shareCard(null).reason, 'NO_SCAN');
  assert.match(cardText(shareCard(state({}, { slowFolders: ['/x'] }))).kept, /^at least/);
  assert.match(cardText(shareCard(state({}, { permissionLimitations: [{ path: '/x' }] }))).kept, /^at least/);
});

test('only the boxes grow, in five steps, and the sample says it is one', () => {
  assert.deepEqual([0.9, 1, 5, 15, 49.9, 50, 900].map((n) => rowsFor(n * GB)), [1, 2, 3, 4, 4, 5, 5]);
  assert.deepEqual([500 * 1024, 16.2 * GB, 1023.99 * 1024 ** 2, 240 * GB].map(cardSize), ['500 KB', '16.2 GB', '1.0 GB', '240 GB']);
  const sample = cardText(shareCard(state(), { sample: true }));
  assert.ok(sample.title.includes('sample') && sample.by.includes('sample') && !sample.title.includes('my computer'));
  assert.equal(cardText(shareCard(state()), { counts: false }).counts, '');
});

const crc = (buf) => { const b = Buffer.alloc(4); b.writeUInt32BE(zlib.crc32(buf)); return b; };
function png(width, height) {
  const part = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const n = Buffer.alloc(4); n.writeUInt32BE(data.length); return Buffer.concat([n, body, crc(body)]); };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([1, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), part('IHDR', head), part('IDAT', zlib.deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height))), part('IEND', Buffer.alloc(0))]).toString('base64');
}

test('only a PNG of the card is written, to the folder of Atlas, and only when asked', async () => {
  assert.ok(cardPng(png(1080, 1350)));
  for (const other of [png(10, 10), 'aGVsbG8=', '../../x', '', null, { a: 1 }, 'A'.repeat(5_000_000)]) assert.equal(cardPng(other), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-card-'));
  const { server, shutdown, sessionToken } = createAtlasServer({ sandboxRoot: root, dataDir: root, scheduledDeletions: false, simulateSystemOpen: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'Content-Type': 'application/json', 'X-Atlas-Token': sessionToken };
  const post = (at, body) => fetch(base + at, { method: 'POST', headers, body: JSON.stringify(body) });
  const pictures = path.join(root, 'pictures');
  try {
    const boot = await (await fetch(`${base}/api/bootstrap`, { headers })).json();
    await (await post('/api/scan/start', { bundlePath: boot.availableBundles.find((b) => b.name === 'Claude Code').bundlePath })).json();
    const { wrapped } = await (await fetch(`${base}/api/wrapped`, { headers })).json();
    assert.equal(wrapped.card.app, 'Claude Code');
    assert.equal(wrapped.card.sample, true);
    assert.ok(!fs.existsSync(pictures), 'looking writes nothing');
    assert.equal((await post('/api/share-card', { png: 'aGVsbG8=' })).status, 400);
    assert.equal((await fetch(`${base}/api/share-card`, { method: 'POST', body: '{}' })).status, 401);
    assert.ok(!fs.existsSync(pictures));
    const saved = await (await post('/api/share-card', { png: png(1080, 1350), path: '/etc/x' })).json();
    assert.equal(path.dirname(saved.path), pictures);
    assert.equal(fs.readdirSync(pictures).length, 1);
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
