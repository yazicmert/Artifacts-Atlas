/**
 * How the files of the update view move: where each one is at a time. Pure, so the last picture of
 * the old version and the first of the new one can be held against each other in a test.
 *
 * A pose is where a sheet is, how it is turned, its size (1: a sorted file) and its height above
 * the others (0: it lies there).
 */
import { mix } from './layout.js';

export const part = (t, from, to) => Math.min(1, Math.max(0, (t - from) / (to - from)));
/** Starts and ends without a jerk. */
export const smooth = (x) => x * x * x * (x * (x * 6 - 15) + 10);
/** Arrives slowly. */
export const soft = (x) => 1 - (1 - x) ** 3;

export const restPose = (file) => ({ x: file.x, y: file.y, turn: 0, scale: 1, height: 0 });

/** Before it is put a file drifts a little, the nearer ones more. `ms` since the view opened. */
export function driftPose({ from }, ms) {
  const s = ms / 1000;
  const reach = 9 * from.depth;
  return {
    x: from.x + Math.sin(s * 0.55 + from.drift) * reach,
    y: from.y + Math.cos(s * 0.45 + from.drift) * reach,
    turn: from.turn + Math.sin(s * 0.4 + from.drift) * 0.06,
    scale: from.depth,
    height: 0
  };
}

/** A longer way takes longer, so all files seem to move at one pace. */
export const flightTime = (file) => 640 + Math.min(420, Math.hypot(file.x - file.from.x, file.y - file.from.y) * 1.1);

/** On its way from where it drifted to its place: it comes up, straightens and is put down. `t` 0 to 1. */
export function flightPose(file, start, t) {
  const k = smooth(t ** 0.85);
  const up = Math.sin(Math.PI * k);
  const rise = Math.min(34, 10 + Math.hypot(file.x - start.x, file.y - start.y) * 0.12);
  return {
    x: mix(start.x, file.x, k),
    y: mix(start.y, file.y, k) - up * rise,
    turn: mix(start.turn, 0, soft(t)),
    scale: mix(start.scale, 1, k) * (1 + up * 0.14),
    height: up
  };
}

/** While the last place waits, a wave goes out from it now and then. `strength` 0: all lie still. */
const WAVE = 2600;
export function waitingPose(file, far, ms, strength) {
  const pose = restPose(file);
  if (!strength) return pose;
  const away = (file.away / far + 0.35 - ((ms % WAVE) / WAVE) * 2.1) / 0.16;
  pose.height = Math.exp(-away * away) * 0.3 * strength;
  pose.y -= pose.height * 18;
  return pose;
}
/** The open place breathes with that wave. */
export const waitingBreath = (ms, strength) => mix(REST_BREATH, 0.5 + 0.35 * Math.cos((ms / WAVE) * 2 * Math.PI), strength);
export const REST_BREATH = 0.3;

/** The new version's part, in milliseconds from its first picture. */
export const DONE = { drop: [160, 900], landed: 760, gather: [1380, 2060], mark: [1720, 2260], open: [2440, 3080] };

/** The new version's own file comes in from above and is put into the open place. */
export function dropPose({ cx, cy, scale }, t) {
  const x = part(t, ...DONE.drop);
  const k = soft(x);
  return { x: cx, y: mix(-60 * scale, cy, k), turn: mix(-0.16, 0, k), scale: mix(1.7, 1, smooth(x)), height: 1 - smooth(x) };
}

/** The other files: they give way as the new one lands, and then all go under it. */
export function donePose(file, { cx, cy, far }, t) {
  const pose = restPose(file);
  const since = t - DONE.landed - (file.away / far) * 260;
  if (since <= 0 || !file.away) return pose;
  const [from, to] = DONE.gather;
  const late = (file.away / far) * 200;
  const k = part(t, from + late, to - 200 + late) ** 2.6;
  const push = Math.sin(part(since, 0, 340) * Math.PI) * 7 * (1 - file.away / far) ** 1.5;
  // On the way in they turn around the middle a little
  const angle = Math.atan2(file.y - cy, file.x - cx) + k * 0.55;
  const away = (file.away + push) * (1 - k);
  return { x: cx + Math.cos(angle) * away, y: cy + Math.sin(angle) * away, turn: k * 0.5, scale: mix(1, 0.62, k), height: 0 };
}
