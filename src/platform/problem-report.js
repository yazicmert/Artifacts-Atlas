import fs from 'node:fs';
import os from 'node:os';

/**
 * A report the user writes in Settings → Help (AGENTS.md rule 8). The app sends nothing: this
 * makes the address of GitHub's new-issue page with the user's text filled in, which the user's
 * own browser opens and where the user submits it. The host and path are fixed here, the text is
 * never kept, logged or shortened, and a text too long for an address is refused.
 */
export const NEW_ISSUE_URL = 'https://github.com/yazicmert/Artifacts-Atlas/issues/new';

export const TITLE_MAX = 200;
// GitHub takes 65,536 characters in an issue
export const BODY_MAX = 60_000;

// GitHub refuses an address over about 8,000 characters. Someone who is not signed in is sent to
// the sign-in page first, which carries the address encoded once more and drops it above about
// 7,600: the text would be lost there.
export const URL_MAX = 6000;
export const SIGN_IN_URL_MAX = 7000;
// Windows hands an address on through its shell, which takes about 2,080 characters
export const WINDOWS_URL_MAX = 2000;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL_BUT_LINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

export class ReportError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}

/**
 * The address of the new-issue page for a title and a text. `titleOnly` leaves the text out, for
 * one that is too long: the user copies it and pastes it into the page.
 */
export function newIssueUrl({ title, body, titleOnly = false } = {}, { platform = process.platform } = {}) {
  if (typeof title !== 'string' || !title.trim() || title.length > TITLE_MAX || CONTROL.test(title) || !title.isWellFormed()) throw new ReportError('REPORT_TITLE_INVALID');
  const params = new URLSearchParams({ title: title.trim() });
  if (titleOnly !== true) {
    if (typeof body !== 'string' || !body.trim() || body.length > BODY_MAX || CONTROL_BUT_LINES.test(body) || !body.isWellFormed()) throw new ReportError('REPORT_TEXT_INVALID');
    params.set('body', body);
  }
  const url = `${NEW_ISSUE_URL}?${params}`;
  if (url.length > (platform === 'win32' ? WINDOWS_URL_MAX : URL_MAX) || encodeURIComponent(url).length > SIGN_IN_URL_MAX) throw new ReportError('REPORT_TOO_LONG_FOR_LINK', 413);
  return url;
}

function macVersion() {
  try {
    const plist = fs.readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8');
    return /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(plist)?.[1] || null;
  } catch {
    return null;
  }
}

/**
 * What the report says by itself: the version, the system and whether the sample is shown.
 * Numbers and fixed words only; never a path, a user or computer name, or an app that was scanned.
 */
export function reportFacts({ appVersion, live, platform = process.platform, release = os.release(), arch = process.arch, readMacVersion = macVersion }) {
  const digits = (value) => /^\d+(?:\.\d+){0,3}/.exec(String(value || ''))?.[0] || '';
  const number = digits(release);
  let system = `Linux ${number}`;
  if (platform === 'darwin') system = `macOS ${digits(readMacVersion())}`;
  if (platform === 'win32') system = `Windows ${Number(number.split('.')[2]) >= 22000 ? 11 : 10} (${number})`;
  return {
    version: digits(appVersion) || 'unknown',
    system: `${system.trim()}, ${/^[a-z0-9_]{1,12}$/.test(arch) ? arch : 'unknown processor'}`,
    data: live ? 'the real files' : 'the sample data'
  };
}
