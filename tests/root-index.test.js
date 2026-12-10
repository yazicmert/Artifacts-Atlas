import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlatformServices } from '../src/platform/platform-services.js';

// With many roots (a scan lists every recorded file as a root), the root checks look up a
// path's ancestors in an index instead of comparing it with each root. The answers must be
// the same as the one-by-one comparison, in every order of the roots.
test('root checks: the indexed lookup answers like the one-by-one comparison', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-roots-')));
  try {
    const dirs = ['a', 'a/sub', 'a/sub/deep', 'ab', 'b', 'real', 'real/inner', 'c/d/e'];
    for (const d of dirs) fs.mkdirSync(path.join(base, d), { recursive: true });
    const files = ['a/f.txt', 'a/sub/deep/g.txt', 'ab/h.txt', 'real/inner/i.txt', 'c/d/e/j.txt'];
    for (const f of files) fs.writeFileSync(path.join(base, f), 'x');
    let links = [];
    try {
      fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link'), 'dir');
      fs.symlinkSync(path.join(base, 'real', 'inner'), path.join(base, 'a', 'via'), 'dir');
      links = ['link', 'link/inner', 'link/inner/i.txt', 'a/via', 'a/via/i.txt'];
    } catch {
      // Windows without the right to make links: the rest still runs
    }

    const roots = [
      path.join(base, 'a'),
      path.join(base, 'a', 'sub'),
      path.join(base, 'ab', 'h.txt'),
      path.join(base, 'link'),
      path.join(base, 'c', 'd'),
      path.join(base, 'missing'),
      path.join(base, 'a') + path.sep,
      path.join(base, 'real', 'inner', 'i.txt'),
      path.join(base, 'a', 'sub', 'deep', 'g.txt'),
      path.join(base, 'c', 'd', 'e', 'j.txt'),
      path.parse(base).root
    ];
    const candidates = [
      base,
      path.parse(base).root,
      path.dirname(base),
      ...dirs.map((d) => path.join(base, d)),
      ...files.map((f) => path.join(base, f)),
      ...links.map((l) => path.join(base, l)),
      path.join(base, 'a', 'nope.txt'),
      path.join(base, 'abc'),
      path.join(base, 'missing', 'x'),
      path.join(base, 'a', '..', 'b')
    ];

    const fast = new PlatformServices({ homeDir: base, platform: process.platform === 'win32' ? 'win32' : 'darwin' });
    const slow = new PlatformServices({ homeDir: base, platform: process.platform === 'win32' ? 'win32' : 'darwin' });
    slow.rootIndexMinRoots = Infinity;
    assert.ok(roots.length > fast.rootIndexMinRoots, 'enough roots for the index');

    const orders = [roots, [...roots].reverse(), [...roots.slice(5), ...roots.slice(0, 5)]];
    let checked = 0;
    for (const order of orders) {
      for (const c of candidates) {
        assert.equal(fast.isWithinAuthorizedRoots(c, order), slow.isWithinAuthorizedRoots(c, order), `within: ${c}`);
        assert.equal(fast.hasSymlinkedAncestor(c, order), slow.hasSymlinkedAncestor(c, order), `link above: ${c}`);
        checked += 1;
      }
    }
    assert.ok(checked > 60);
    if (links.length) {
      assert.equal(fast.hasSymlinkedAncestor(path.join(base, 'a', 'via', 'i.txt'), roots), true, 'a link between the root and the file is found');
    }
    assert.equal(fast.isWithinAuthorizedRoots(path.join(base, 'abc'), roots), false, 'a root is not a prefix of a longer name');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
