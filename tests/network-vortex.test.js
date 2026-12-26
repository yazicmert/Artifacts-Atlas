import test from 'node:test';
import assert from 'node:assert/strict';
import { heightAt, MAX_DOTS, sizeAt, stayFor, vortexHtml } from '../src/ui/public/network-vortex.js';

/* The vortex shows the record: a ring for each step, in order, and one step in front at a time. */
test('the ring it is at lies always at the same place, passed ones above and larger, coming ones below and smaller', () => {
  const look = { at: 300, low: 600 };
  assert.deepEqual([sizeAt(0), heightAt(0, look)], [1, 300]);
  const way = Array.from({ length: 20 }, (_, i) => i - 3);
  assert.ok(way.slice(1).every((d, i) => sizeAt(d) < sizeAt(way[i]) && heightAt(d, look) > heightAt(way[i], look)));
  assert.ok(way.every((d) => heightAt(d, look) < look.low));
});

test('it can be stepped through by a dot for each step, or by a slider where there are many', () => {
  assert.match(vortexHtml(5), /data-flow-track/);
  assert.ok(!vortexHtml(MAX_DOTS).includes('type="range"'));
  assert.match(vortexHtml(300), /type="range" min="1" max="300"/);
  // One step has nothing to play
  assert.match(vortexHtml(1), /<span hidden><button[^>]*data-flow="play"/);
  assert.ok(!vortexHtml(2).includes('hidden>'));
});

test('a step stays as long as there is to read', () => {
  assert.ok(stayFor(200) > stayFor(50));
  assert.deepEqual([stayFor(0), stayFor(100000)], [2600, 14000]);
});
