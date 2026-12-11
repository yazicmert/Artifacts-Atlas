/**
 * Linux homes inside WSL (Windows Subsystem for Linux), read from Windows through the share
 * Windows gives each distribution: `\\wsl.localhost\<distribution>\home\<user>` (or the older
 * `\\wsl$\…`). Windows cannot list the distributions there, and reading one starts it when it
 * is stopped, so a home is read only when the user added it in Settings; nothing in the
 * distribution is run, and wsl.exe is never started.
 *
 * Session records written inside WSL name Linux paths (`/home/me/app/x.js`, `/mnt/c/Users/…`).
 * They are turned into the Windows paths that reach the same files, so a record links files
 * the same way it does on a Mac. Pure string work: no file is touched here.
 */

const WSL_ROOT = /^\\\\(wsl\.localhost|wsl\$)\\([^\\/:*?"<>|]+)(?=\\|$)/i;
const WSL_HOME = /^\\\\(?:wsl\.localhost|wsl\$)\\[^\\/:*?"<>|]+\\(?:home\\[^\\/:*?"<>|]+|root)\\?$/i;

/** Most WSL homes the user can add. */
export const MAX_WSL_HOMES = 8;

/** `\\wsl.localhost\<distribution>` for a path inside a distribution, as written; else null. */
export function wslRootOf(p) {
  if (typeof p !== 'string') return null;
  const m = WSL_ROOT.exec(p);
  return m ? m[0] : null;
}

/** The distribution's name for a path inside one, else null. */
export function wslDistroOf(p) {
  if (typeof p !== 'string') return null;
  const m = WSL_ROOT.exec(p);
  return m ? m[2] : null;
}

/**
 * A home the user may add: `\\wsl.localhost\<distribution>\home\<user>` or `…\root`, given as
 * typed or picked. `\\wsl$` is written as `\\wsl.localhost`, and a trailing backslash dropped.
 * Anything else (a folder above or inside a home, a drive path, `..`) is refused: null.
 */
export function normalizeWslHome(value) {
  if (typeof value !== 'string') return null;
  let s = value.trim().replace(/\//g, '\\');
  if (!WSL_HOME.test(s)) return null;
  s = s.replace(/\\+$/, '');
  if (s.split('\\').some((part) => part === '.' || part === '..')) return null;
  return s.replace(/^\\\\wsl\$\\/i, '\\\\wsl.localhost\\').replace(/^\\\\wsl\.localhost\\/i, '\\\\wsl.localhost\\');
}

/** The list kept in settings: valid, distinct (without regard to case), at most MAX_WSL_HOMES. */
export function normalizeWslHomes(list) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(list) ? list : []) {
    const home = normalizeWslHome(value);
    if (!home || seen.has(home.toLowerCase())) continue;
    seen.add(home.toLowerCase());
    out.push(home);
    if (out.length >= MAX_WSL_HOMES) break;
  }
  return out;
}

/**
 * A Linux path from a record made inside the distribution at `root`, as the Windows path that
 * reaches the same file: `/mnt/c/x` → `C:\x`, `/home/me/x` → `\\wsl.localhost\<d>\home\me\x`,
 * `file:///home/me/x` likewise. A relative path, `~`, a Windows path or anything that is not a
 * string is returned as it is.
 */
export function linuxToWindowsPath(p, root) {
  if (typeof p !== 'string' || !root) return p;
  let s = p;
  if (s.startsWith('file:///')) {
    try {
      s = decodeURIComponent(s.slice(7));
    } catch {
      return p;
    }
  }
  if (!s.startsWith('/') || s.startsWith('//')) return p;
  const parts = s.split('/').filter((part) => part && part !== '.');
  const drive = /^\/mnt\/([a-zA-Z])(?:\/|$)/.exec(s);
  if (drive) return `${drive[1].toUpperCase()}:\\${parts.slice(2).join('\\')}`;
  return parts.length ? `${root}\\${parts.join('\\')}` : `${root}\\`;
}

/** For a record file inside a distribution, a function that maps its Linux paths; else null. */
export function linuxPathMapper(recordFile) {
  const root = wslRootOf(recordFile);
  return root ? (p) => linuxToWindowsPath(p, root) : null;
}

/**
 * A path inside a distribution as Linux sees it (`\\wsl.localhost\d\etc\x` → `/etc/x`), for the
 * protected-place checks. Null for any other path.
 */
export function linuxPathOf(p) {
  const root = wslRootOf(p);
  if (!root) return null;
  const rest = p.slice(root.length).split('\\').filter(Boolean);
  return `/${rest.join('/')}`;
}
