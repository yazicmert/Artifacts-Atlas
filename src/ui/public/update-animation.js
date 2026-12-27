/**
 * What shows while Artifact Atlas updates itself: files lie scattered over the window and sort
 * themselves, as far as the download really is. There is one for every version, so 0.61 has 61
 * and 1.00 has 100. They close in on one open place in the middle, which stays open while the app
 * restarts; the new copy starts with the same picture, puts its own file there, and all of them
 * become the app's mark, which opens as the window.
 *
 * It only shows what the update does and never holds it up. Marks in ink, no color: color is
 * kept for cleanup risk. The green dot belongs to the mark.
 *
 * Where the files lie is in update/layout.js, how they move in update/motion.js, how they are
 * drawn in update/sheets.js and update/scene.js.
 */
import { filesFor } from './update/layout.js';
import { DONE, driftPose, flightTime, part } from './update/motion.js';
import { scene } from './update/scene.js';

/** How many files are sorted at this point of the update. The last one is put by the new version. */
export function filesSorted(n, { phase, received = 0, total = 0 } = {}) {
  if (phase === 'verifying' || phase === 'restarting') return n - 1;
  if (phase !== 'downloading' || !(total > 0)) return 0;
  return Math.floor((n - 1) * Math.min(1, Math.max(0, received / total)));
}

/** What is happening, in words. `quietFor`: how long nothing has arrived, in milliseconds. */
export function updateStatus({ phase, received = 0, total = 0 } = {}, quietFor = 0) {
  if (phase === 'verifying') return 'Checking the download…';
  if (phase === 'restarting') return 'Restarting…';
  const share = total > 0 ? ` ${Math.floor(Math.min(1, received / total) * 100)}%` : '';
  const size = total >= 1e6 ? ` of ${Math.round(total / 1e6)} MB` : '';
  return quietFor > QUIET_MS ? `Waiting for the connection…${share}${size}` : `Downloading…${share}${size}`;
}
const QUIET_MS = 8000;

/** What it says once the new version runs. */
export const updateDone = (from) => (filesFor(from) ? `Updated from ${from}` : 'Updated');

/**
 * The time from one file to the next when `left` are to be put, in milliseconds. A quick download is
 * caught up with in about a second and a half, file by file; once the app restarts little time is left.
 */
export const paceOf = (left, restarting) => Math.min(140, (restarting ? 380 : 1400) / Math.max(1, left));

const stillPlease = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function build(version, from, { hide = false } = {}) {
  const root = document.createElement('div');
  root.className = hide ? 'update-view is-coming' : 'update-view';
  root.innerHTML = `
    <canvas aria-hidden="true"></canvas>
    <div class="update-foot">
      <strong class="update-title"></strong>
      <div class="update-status" role="status"></div>
      ${hide ? '<button type="button" class="ghost-btn update-hide">Hide</button>' : ''}
    </div>`;
  root.querySelector('.update-title').textContent = `Artifact Atlas ${version}`;
  document.body.appendChild(root);
  return { root, status: root.querySelector('.update-status'), files: scene(root, version, from) };
}

/** Everything behind it rests while it shows. Returns how to wake it. */
function restBehind(root) {
  const resting = [...document.body.children].filter((el) => el !== root && el.id !== 'toast-container' && !el.inert);
  for (const el of resting) el.inert = true;
  return () => resting.forEach((el) => (el.inert = false));
}

/** Sends the files to their places one after another and paints them. `install` is the backend's status. */
function sorting(files) {
  const still = stillPlease();
  const begun = performance.now();
  // One for each file that set off, in the order they are put: a window that changes its size keeps it
  const flights = [];
  let target = 0;
  let pace = 0;
  let next = begun + 450;
  let restarting = false;
  let waitingAt = 0;
  let waiting = 0;
  let last = begun;
  let painted = null;

  const send = (now) => {
    const { files: all, order } = files.field();
    const file = all[order[flights.length]];
    flights.push({ at: now, time: still ? 0 : flightTime(file) * (restarting ? 0.7 : 1), start: driftPose(file, now - begun) });
    next = Math.max(next, now - 100) + pace;
  };
  files.run((now, again) => {
    while (flights.length < target && now >= next) send(now);
    // All that can be sorted is: a wave shows that it goes on. It ends before the app does, so
    // the last picture is the one the new version starts with
    if (!waitingAt && flights.length === files.n - 1 && now > next + 1100) waitingAt = now;
    waiting = part(waiting + ((waitingAt && !restarting ? 1 : -1) * (now - last)) / 600, 0, 1);
    last = now;
    // With less motion there is something to paint only when a file was put
    if (still && painted === flights.length && !again) return;
    painted = flights.length;
    files.paintSorting({ now, begun, flights, still, waitingAt: waitingAt || now, waiting: still ? 0 : waiting });
  });
  return (install) => {
    const before = target;
    // Never takes a file out of its place again
    target = Math.max(target, filesSorted(files.n, install));
    if (target === before && (restarting || install.phase !== 'restarting')) return;
    restarting = install.phase === 'restarting';
    pace = paceOf(target - flights.length, restarting);
    if (restarting) next = Math.min(next, performance.now());
  };
}

/** While an update is downloaded and checked. `update` takes the backend's install status. */
export function startUpdateView(version, from) {
  if (!filesFor(version)) return null;
  const { root, status, files } = build(version, from, { hide: true });
  const wake = restBehind(root);
  const sort = sorting(files);
  let open = true;
  let arrived = { received: 0, at: performance.now() };
  const close = () => {
    if (!open) return;
    open = false;
    wake();
    root.classList.add('is-gone');
    setTimeout(() => {
      files.stop();
      root.remove();
    }, 250);
  };
  root.querySelector('.update-hide').addEventListener('click', close);
  root.querySelector('.update-hide').focus({ preventScroll: true });
  return {
    update(install) {
      if (!open) return;
      sort(install);
      if (install.received !== arrived.received) arrived = { received: install.received, at: performance.now() };
      const text = updateStatus(install, performance.now() - arrived.at);
      if (status.textContent !== text) status.textContent = text;
    },
    isOpen: () => open,
    close
  };
}

/** A picture that took long to come does not make the ones after it skip: the page is still starting. */
const LONGEST_STEP = 60;

/** The first start of a new version: its own file, then the app. A click or a key goes on at once. */
export async function finishUpdateView(version, from) {
  if (!filesFor(version) || stillPlease()) return;
  const { root, status, files } = build(version, from);
  const wake = restBehind(root);
  let t = 0;
  let last = null;
  let onOpen;
  const opened = new Promise((resolve) => (onOpen = resolve));
  const end = () => {
    files.stop();
    root.remove();
  };
  files.run((now) => {
    t += last === null ? 0 : Math.min(LONGEST_STEP, now - last);
    last = now;
    files.paintDone(t);
    if (t >= DONE.landed && !status.textContent) status.textContent = updateDone(from);
    if (t >= DONE.open[0]) onOpen();
    if (t >= DONE.open[1]) end();
  });
  // The app is behind the picture from here on
  document.documentElement.classList.remove('is-opening');
  const skip = () => {
    if (t >= DONE.open[0]) return;
    root.classList.add('is-gone');
    setTimeout(end, 250);
    onOpen();
  };
  root.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip);
  await opened;
  window.removeEventListener('keydown', skip);
  wake();
  root.classList.add('is-opening-up');
}
