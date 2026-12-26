/** Questions to the app's backend, with the key the page was opened with (AGENTS.md rule 7). */
import { offerReport } from '/window/toast.js';

// The key the window was opened with does not stay in its address; loading again uses the cookie
if (new URLSearchParams(window.location.search).has('token')) window.history.replaceState(null, '', window.location.pathname);

function getLocalApiToken() {
  return document.querySelector('meta[name="atlas-api-token"]')?.content || '';
}

export async function apiRequest(path, method = 'GET', body = null) {
  const token = getLocalApiToken();
  const opts = { method, headers: {} };
  if (token) {
    opts.headers['X-Atlas-Token'] = token;
  }
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    if (data.unexpected) offerReport();
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}
