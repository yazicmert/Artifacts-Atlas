/** The start screen's list of applications: drawn before the rest of the window is loaded (start.js). */
import { fillAppIcon } from '/window/marks.js';
import { deviceName, escapeHtml, pluralize } from '/window/words.js';

const LISTED = 12;

// Scanning is part of what is loaded after the list: an app chosen before that waits for it
let scan = null;
let waiting = null;
const pick = (bundlePath) => (scan ? scan(bundlePath) : (waiting = bundlePath));

/** What a click on a row does, once the window can do it. */
export function onStartPick(action) {
  scan = action;
  if (waiting) scan(waiting);
  waiting = null;
}

// The start screen keeps rows quiet: the name, and a tag only where it says something
function dockTag(b) {
  if (b.isDemoFixture) return '<span class="bundle-pill-meta">Sample</span>';
  if (b.aiExtensions?.length && b.profileId !== 'cursor') return `<span class="bundle-pill-tag">${pluralize(b.aiExtensions.length, 'AI extension')}</span>`;
  if (b.readsPrompts) return '<span class="bundle-pill-tag">Sessions and prompts</span>';
  return '';
}

/**
 * The line below the start screen's list: command-line tools and apps that are gone have
 * nothing to list there, but what they left can be scanned from Choose App.
 */
function dataOnlyLine(bundles) {
  const names = bundles.filter((b) => b.dataOnly && b.isKnownAIApp).map((b) => b.name);
  if (!names.length) return null;
  const more = names.length - 3;
  const said = more > 0 ? `${names.slice(0, 3).join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `Also found: data of ${said}.`;
}

function startRow(b) {
  const row = document.createElement('div');
  row.className = 'bundle-pill';
  row.draggable = true;
  row.setAttribute('role', 'listitem');
  row.dataset.bundlePath = b.bundlePath;
  row.innerHTML = `
      <span class="app-icon" aria-hidden="true"></span>
      <span class="bundle-pill-name">${escapeHtml(b.name)}</span>
      ${dockTag(b)}
    `;
  fillAppIcon(row.querySelector('.app-icon'), b);
  row.addEventListener('click', () => pick(b.bundlePath));
  row.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', b.bundlePath);
    e.dataTransfer.setData('application/x-artifact-atlas-bundle', b.bundlePath);
  });
  return row;
}

/** Whose files are shown, and the AI apps installed on this computer; the others are in Choose App. */
export function drawStartList({ mode, availableBundles: bundles = [] }) {
  const isLive = mode === 'live';
  document.getElementById('demo-env-badge').classList.toggle('hidden', isLive);
  document.getElementById('live-env-badge').classList.toggle('hidden', !isLive);
  document.getElementById('bundle-dock-caption').textContent = isLive ? `AI apps on ${deviceName()}` : 'Sample apps';

  const realScan = bundles.some((b) => !b.isDemoFixture);
  const listed = realScan ? bundles.filter((b) => b.isKnownAIApp && !b.dataOnly).slice(0, LISTED) : bundles;
  const list = document.getElementById('draggable-bundles-list');
  list.replaceChildren(...listed.map(startRow));
  if (bundles.length > 0 && listed.length === 0) {
    list.innerHTML =
      '<div class="empty-note">No known AI apps are installed. Drop any app here, or use Choose App.</div>';
  }

  const also = document.getElementById('bundle-dock-also');
  const line = dataOnlyLine(bundles);
  also.classList.toggle('hidden', !line);
  also.querySelector('span').textContent = line || '';
}
