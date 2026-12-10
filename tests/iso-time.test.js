import test from 'node:test';
import assert from 'node:assert/strict';
import { isoFromMs } from '../src/scanner/iso-time.js';

test('file times: the fast formatter gives exactly what toISOString gives', () => {
  const edges = [0, 0.4, 999.999, 86399999, 86400000, 951782400000, 1700000000123.456, 253402300799999, 253402300800000, -1, -1.5, -86400001, 1e15];
  for (const ms of edges) assert.equal(isoFromMs(ms), new Date(ms).toISOString(), String(ms));
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 50000; i++) {
    const ms = next() * 4.2e12 + next();
    assert.equal(isoFromMs(ms), new Date(ms).toISOString());
    // The same day again, so the reused date part is checked too
    assert.equal(isoFromMs(ms + 1234), new Date(ms + 1234).toISOString());
  }
});

test('file times: the scan writes what a stat\'s own dates say, which round the milliseconds', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-iso-'));
  try {
    for (let i = 0; i < 200; i++) {
      const file = path.join(dir, `f${i}`);
      fs.writeFileSync(file, 'x');
      // Times with a fraction of a millisecond, above and below one half
      const t = 1700000000 + i * 3.6 + (i % 2 ? 0.0006789 : 0.0004321);
      fs.utimesSync(file, t, t);
      const st = fs.lstatSync(file);
      assert.equal(isoFromMs(Math.round(st.mtimeMs)), st.mtime.toISOString());
      assert.equal(isoFromMs(Math.round(st.atimeMs)), st.atime.toISOString());
      assert.equal(isoFromMs(Math.round(st.birthtimeMs)), st.birthtime.toISOString());
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
