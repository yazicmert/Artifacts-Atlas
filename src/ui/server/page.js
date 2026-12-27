import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCookies, sendJson } from './http.js';

// The window's own files (src/ui/public) and the page that holds the session's token

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');

const PLAIN_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export const isPlainVersion = (version) => PLAIN_VERSION.test(version || '');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.icns': 'application/octet-stream'
};

/** What the interface's address shows to anyone who did not get it from the app. */
const LOCKED_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Artifact Atlas</title>
  <style>
    :root { color-scheme: light dark; }
    body { font: 15px/1.5 system-ui, sans-serif; max-width: 34em; margin: 18vh auto 0; padding: 0 24px; }
    h1 { font-size: 20px; }
  </style>
</head>
<body>
  <h1>Open Artifact Atlas from the app</h1>
  <p>This page opens only in the app's own window, so other programs on this computer cannot use it.</p>
  <p>Started from the command line? Use the whole address it printed. It is a new one at every start.</p>
</body>
</html>
`;

const headersFor = (type) => ({ 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });

/** What the window starts with, for the page itself; '' when it cannot be told now, so the window asks. */
function startData(windowStart) {
  try {
    return `<script type="application/json" id="atlas-start">${JSON.stringify(windowStart()).replaceAll('<', '\\u003c')}</script>`;
  } catch {
    return '';
  }
}

/** The page, with the token as a cookie and in a meta tag, and the list of apps, so it can be drawn before the rest is loaded (start.js). */
function sendPage(res, { sessionToken, justUpdated, windowStart }) {
  const head = `  <meta name="atlas-api-token" content="${sessionToken}" />\n  ${startData(windowStart)}\n</head>`;
  let html = fs.readFileSync(INDEX_PATH, 'utf8').replace('</head>', () => head);
  if (justUpdated && isPlainVersion(justUpdated.version)) {
    // Marked in the page itself, so the app does not show for a moment before the files
    html = html.replace('<html lang="en">', `<html lang="en" class="is-opening" data-updated-to="${justUpdated.version}" data-updated-from="${justUpdated.from || ''}">`);
  }
  res.writeHead(200, {
    ...headersFor(MIME_TYPES['.html']),
    'Referrer-Policy': 'no-referrer',
    'Set-Cookie': `atlas_token=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`
  });
  res.end(html);
}

/** Serves a file of the window; the page itself only to who has the token. */
export function serveFile(req, res, url, { sessionToken, isValidToken, takeJustUpdated, windowStart }) {
  const asked = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.(\/|\\|$))+/, '');
  const filePath = path.join(PUBLIC_DIR, asked);
  // Found by the file it is, however the address spells it (a Mac's disk ignores case)
  if (path.resolve(filePath).toLowerCase() === INDEX_PATH.toLowerCase()) {
    // The address the app opens its window with, or the cookie when that window loads again
    if (![url.searchParams.get('token'), parseCookies(req.headers.cookie).atlas_token].some(isValidToken)) {
      res.writeHead(401, headersFor(MIME_TYPES['.html']));
      res.end(LOCKED_PAGE);
      return;
    }
    if (fs.existsSync(filePath)) {
      sendPage(res, { sessionToken, justUpdated: takeJustUpdated(), windowStart });
      return;
    }
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, headersFor(MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream'));
    fs.createReadStream(filePath).pipe(res);
    return;
  }
  sendJson(res, 404, { ok: false, error: 'Not found' });
}
