import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionModel, isMadeUpTitle } from '../src/models/entities.js';
import { reportCsv, reportData, sessionLabel } from '../src/graph/report.js';
import { mergeShapes, shapeOf } from '../src/discovery/diagnostics.js';
import { combinedDefinitions, validateDefinition } from '../src/adapters/app-definitions.js';

test('A title made from a session\'s ID is told from one a person or the app gave, for every app', () => {
  const externalSessionId = '3f2a1b4c-0000-4000-8000-000000000000';
  for (const title of ['Session 3f2a1b4c', 'Claude Session 3f2a1b4c', 'Codex Rollout 3f2a1b4c', 'Cursor Composer 3f2a1b4c', 'Cursor Agent 3f2a1b4c']) {
    assert.equal(isMadeUpTitle({ title, externalSessionId }), true, title);
    assert.equal(sessionLabel({ title, externalSessionId }), 'Session 3f2a1b4c', title);
  }
  for (const title of ['Session cleanup', 'Session handling', 'Cursor Agent rules', 'Claude Session deadbeef']) {
    assert.equal(isMadeUpTitle({ title, externalSessionId }), false, title);
    assert.equal(sessionLabel({ title, externalSessionId }), title);
  }
  assert.equal(isMadeUpTitle(createSessionModel({ externalSessionId, applicationId: 'a' })), true, 'the title a session gets without one');
});

test('Report: a title with a bare line break stays one row of the CSV', () => {
  const session = createSessionModel({ externalSessionId: 'abc', applicationId: 'a', title: 'one\rtwo' });
  const row = reportCsv(reportData({ sessions: [session], artifacts: [] })).split('\n').find((r) => r.startsWith('session'));
  assert.ok(row.startsWith('session,"one\rtwo",'), JSON.stringify(row));
});

test('Diagnostics: a field with the name of a built-in is a field like any', () => {
  assert.equal(JSON.stringify(shapeOf(JSON.parse('{"constructor":1,"toString":"x"}'))), '{"constructor":"number","toString":"string"}');
  assert.equal(JSON.stringify(mergeShapes([{ a: 'string' }, { constructor: 'string' }])), '{"a":"string","constructor":"string"}');
  const odd = shapeOf(JSON.parse('{"__proto__":{"a":1},"b":2}'));
  assert.equal(Object.getPrototypeOf(odd), Object.prototype);
  assert.equal(odd.b, 'number');
});

test('Diagnostics: the shape of many lines says each kind once, however often they take turns', () => {
  const lines = (values) => values.reduce((shape, v) => mergeShapes([shape, shapeOf(v)]), shapeOf(values[0]));
  const turns = (...values) => Array.from({ length: 90 }, (_, i) => values[i % values.length]);
  assert.deepEqual(lines(turns({ c: 'x' }, { c: null }, { c: 3 })), { c: 'string | null | number' });
  assert.deepEqual(lines(turns({ c: 'x' }, { c: [{ t: 'x' }] })), { c: { '<one of>': ['string', [{ t: 'string' }]] } });
  assert.deepEqual(lines(turns({ c: 'x' }, { c: { k: 1 } }, { c: null })), { c: { '<one of>': ['string', 'null', { k: 'number' }] } });
});

test('Definitions: a file saved with a byte order mark is read, and a pattern that could hang is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-bom-'));
  const definition = (fileName) => ({
    schema: 1,
    id: 'my-app',
    name: 'My App',
    names: ['My App'],
    records: [{ folder: 'my-app', fileName, container: 'opaque', session: { id: ['$fileStem'] } }]
  });
  try {
    // As Windows Notepad and PowerShell can save it
    fs.writeFileSync(path.join(dir, 'my-app.json'), `\uFEFF${JSON.stringify(definition('^a\\.json$'))}`);
    assert.deepEqual(combinedDefinitions(dir).rejected, []);
    for (const pattern of ['^(a+)+$', '^((a+))+$', '^((a|b+)c?)*$', '^(a|aa)+$', '^(?:(?:a{1,9})){2,}$']) {
      assert.throws(() => validateDefinition(definition(pattern)), /must not repeat/, pattern);
    }
    for (const pattern of ['^(kilo|opencode)(-[A-Za-z0-9._-]+)?\\.db$', '^[(]a+[)]+$', '^\\(a+\\)+$', '^x(?:-[0-9a-f]{4}){3}$']) validateDefinition(definition(pattern));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
