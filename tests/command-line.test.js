import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

test('scan: a target that is not there, or is a file, is said in one line and never looks like a finished scan', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cli-')));
  const run = (...args) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8', timeout: 60000 });
  try {
    const file = path.join(dir, 'project', 'a.txt');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'hi');

    const good = run('scan', path.dirname(file));
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /Discovered Artifacts: 1\n/);

    for (const target of [path.join(dir, 'missing'), file, path.join(dir, 'Missing.app')]) {
      const bad = run('scan', target);
      assert.equal(bad.status, 1, target);
      assert.equal(bad.stdout, '');
      assert.equal(bad.stderr.trim(), `Not a folder or an app: ${target}`);
    }
    assert.match(run('scan', '--details').stderr, /^Usage: /, 'a flag is no target');
    const unknown = run('constructor');
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /^Unknown command 'constructor'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
