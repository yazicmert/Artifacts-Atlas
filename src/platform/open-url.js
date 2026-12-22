import { execFile } from 'node:child_process';

// Only an https address made of the characters an encoded address has: no quote, space or caret
const SAFE_HTTPS_URL = /^https:\/\/[\w.-]+(?:\/[\w./%~*+:@!-]*)?(?:\?[\w./%~*+:@!=&-]*)?$/;

/**
 * Opens a page in the user's own browser. The address always comes from this app (an allowlist,
 * or src/platform/problem-report.js), never from the window. No shell is started: macOS's `open`
 * gets the address as one argument; File Explorer splits its command line at `=` and `,` unless
 * the address stands in quotes, so it is quoted, which the pattern above makes safe.
 * Answers whether the page was handed over; the window opens it itself when not.
 */
export async function openInBrowser(url, { platform = process.platform, simulate = false, execFileImpl = execFile } = {}) {
  if (simulate || !SAFE_HTTPS_URL.test(String(url))) return false;
  if (platform === 'win32') {
    // explorer.exe reports a non-zero exit code even when it worked, so only a program that
    // could not be started counts as a failure
    return new Promise((resolve) => execFileImpl('explorer.exe', [`"${url}"`], { windowsVerbatimArguments: true }, (err) => resolve(err?.code !== 'ENOENT')));
  }
  if (platform === 'darwin') {
    return new Promise((resolve) => execFileImpl('/usr/bin/open', [url], (err) => resolve(!err)));
  }
  return false;
}
