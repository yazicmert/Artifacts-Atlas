/**
 * What the app's icon offers outside its window: the Dock menu on a Mac, the taskbar's jump list
 * and the notification area on Windows. It says what there is to show (app names, whether a scan
 * runs, a new version the last check found, which also puts a mark on the icon), and an item the
 * user chose comes back to the window as one of a few known actions; the window then does it the
 * way its own buttons do, with every question they ask. Nothing here scans, moves or deletes.
 *
 * On a Mac the app hosts the window and talks to it directly. On Windows the window belongs to a
 * browser, so ArtifactAtlas.exe reads the state from the backend's output and writes actions to
 * its input, one line each. Never a prompt, a session title, a project or a path.
 */
export const SHELL_STATE_PREFIX = 'ATLAS_SHELL:';
export const SHELL_ACTION_PREFIX = 'ATLAS_SHELL_ACTION:';
export const SHELL_ACTIONS = Object.freeze(['scan', 'scan-app', 'new-files', 'wrapped', 'quarantine', 'settings', 'update']);
export const MAX_RECENT_APPS = 3;
// An action waits this long for a window that is still opening
const WAIT_MS = 60_000;

/** An app's name as the menus have it, so a name that comes back is compared the same way. */
export const nameOf = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) : '');

/** One line from the launcher as `{ action, name }` (`twin`: which of several apps of that name), or null for anything that is not a known action. */
export function parseShellAction(line) {
  const text = String(line || '').trim();
  if (!text.startsWith(SHELL_ACTION_PREFIX) || text.length > 2000) return null;
  let raw;
  try {
    raw = JSON.parse(text.slice(SHELL_ACTION_PREFIX.length));
  } catch {
    return null;
  }
  if (!raw || !SHELL_ACTIONS.includes(raw.action)) return null;
  const ofApp = raw.action === 'scan-app' || raw.action === 'new-files';
  const name = ofApp ? nameOf(raw.name) : '';
  const twin = ofApp && Number.isInteger(raw.twin) && raw.twin > 0 && raw.twin <= 100 ? { twin: raw.twin } : {};
  return ofApp && !name ? null : { action: raw.action, name, ...twin };
}

/** The state as the menus get it: known fields only, whatever the window sent. */
export function shellState({ recent = [], scanning = null, update = null, menuBar = false, closing = false } = {}) {
  return {
    version: 1,
    // One item a name: two alike could not be told apart there
    recent: [...new Set((Array.isArray(recent) ? recent : []).map(nameOf).filter(Boolean))].slice(0, MAX_RECENT_APPS),
    scanning: nameOf(scanning) || null,
    update: typeof update === 'string' && /^\d+(\.\d+){1,3}$/.test(update) ? update : null,
    menuBar: menuBar === true,
    closing: closing === true
  };
}

/**
 * The Windows side: `publish` writes the state when it changed, `receive` hands an action to the
 * open window (`connect` keeps its event stream) or keeps the last one for a window that opens soon.
 */
export function createShellBridge({ write = null, now = Date.now } = {}) {
  const clients = new Set();
  let waiting = null;
  let lastLine = null;
  let lastAction = null;
  const send = (res, action) => res.write(`data: ${JSON.stringify(action)}\n\n`);
  return {
    enabled: Boolean(write),
    publish(state) {
      const line = SHELL_STATE_PREFIX + JSON.stringify(shellState(state));
      if (!write || line === lastLine) return;
      lastLine = line;
      write(line);
    },
    receive(line) {
      const action = parseShellAction(line);
      if (!action) return false;
      lastAction = action.action;
      // The newest window: an older one may be on its way out
      const client = [...clients].pop();
      if (client) send(client, action);
      else waiting = { action, at: now() };
      return true;
    },
    connect(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.write(': connected\n\n');
      clients.add(res);
      res.on('close', () => clients.delete(res));
      if (waiting && now() - waiting.at <= WAIT_MS) send(res, waiting.action);
      waiting = null;
    },
    get lastAction() {
      return lastAction;
    }
  };
}
