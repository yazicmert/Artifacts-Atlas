import test from 'node:test';
import assert from 'node:assert/strict';
import { firstAngle, markBox, placeMarks, shortLabel } from '../src/ui/public/map-layout.js';

const marks = (n) => [
  { id: 'app', radius: 30, minRadius: 14, pinned: true, labelWidth: 220, labelHeight: 41 },
  ...Array.from({ length: n }, (_, i) => ({ id: `m${i}`, radius: 15 + ((i * 7) % 19), minRadius: 11, labelWidth: 90 + ((i * 37) % 75), labelHeight: 40 }))
];

test('M1. On the map no label lies on another mark or label, and all are inside the window', () => {
  // A small window with the usual kinds, and larger ones with many folders
  for (const [n, width, height] of [[1, 600, 420], [11, 628, 423], [11, 1068, 790], [30, 1068, 790], [40, 1400, 900]]) {
    const list = marks(n);
    const { zoom, positions, overlaps } = placeMarks(list, { width, height });
    const boxes = list.map((m) => {
      const box = markBox(m, zoom);
      const at = positions.get(m.id);
      return { l: at.x * zoom - box.half, r: at.x * zoom + box.half, t: at.y * zoom - box.top, b: at.y * zoom + box.bottom };
    });
    let touching = 0;
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => (touching += a.l < b.r - 0.02 && b.l < a.r - 0.02 && a.t < b.b - 0.02 && b.t < a.b - 0.02 ? 1 : 0)));
    assert.deepEqual([touching, overlaps], [0, 0], `${n} marks in ${width}×${height}`);
    for (const b of boxes) assert.ok(b.l >= -width / 2 - 1 && b.r <= width / 2 + 1 && b.t >= -height / 2 - 1 && b.b <= height / 2 + 1, `${n} marks stay inside`);
    assert.deepEqual(positions.get('app'), { x: 0, y: 0 }, 'the app stays in the middle');
  }
});

test('M2. Too many marks for the window still get a place; an unknown size gives none', () => {
  const r = placeMarks(marks(60), { width: 500, height: 300 });
  assert.equal(r.positions.size, 61);
  assert.ok([...r.positions.values()].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.equal(placeMarks(marks(3), { width: 0, height: 0 }), null);
  assert.equal(placeMarks([], { width: 10, height: 10 }), null);
});

test('M3. A long name is shortened in the middle and keeps its ending', () => {
  assert.equal(shortLabel('Build Outputs'), 'Build Outputs');
  const s = shortLabel('rollout-2026-01-01T10-00-00-0199aaaa-bbbb.jsonl');
  assert.equal(s.length, 34);
  assert.ok(s.startsWith('rollout-2026') && s.endsWith('.jsonl') && s.includes('…'));
});

test('a few marks never stand straight above or below the middle, where a line runs through a label', () => {
  for (let n = 1; n <= 8; n++) {
    const from = firstAngle(n);
    for (let i = 0; i < n; i++) assert.ok(Math.abs(Math.cos(from + (i / n) * Math.PI * 2)) > 0.15, `${n} marks, mark ${i + 1}`);
  }
  const two = placeMarks([{ id: 'app', radius: 32, labelWidth: 90, labelHeight: 40, pinned: true }, ...['a', 'b'].map((id) => ({ id, radius: 18, labelWidth: 80, labelHeight: 40 }))], { width: 900, height: 600 });
  assert.ok(Math.abs(two.positions.get('a').y) < 1 && Math.abs(two.positions.get('b').y) < 1 && two.positions.get('a').x < 0);
});
