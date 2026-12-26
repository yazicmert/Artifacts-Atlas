/** The short messages at the edge of the window, and the one offer to report a mistake of the app's own. */
import { openHelp } from '/window/settings.js';
import { uiState } from '/window/state.js';

export function showToast(message, durationMs = 3800) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

/* The app's own mistake, not a refusal it words itself: one offer to report it, at the only place
   all of them pass. The message is not put into the report, since it can name a file. */
export function offerReport() {
  const container = document.getElementById('toast-container');
  if (!container || container.querySelector('.toast-report') || uiState.reportOffered) return;
  uiState.reportOffered = true;
  const el = document.createElement('div');
  el.className = 'toast-item toast-report';
  const text = document.createElement('span');
  text.textContent = 'Something went wrong in Artifact Atlas.';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-btn';
  button.textContent = 'Report a Problem';
  button.addEventListener('click', () => {
    el.remove();
    openHelp();
  });
  el.append(text, button);
  container.appendChild(el);
  setTimeout(() => el.remove(), 15000);
}

// The backend not answering (the app is quitting) is a TypeError too, and no mistake
const isOwnMistake = (err) => (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) && !/fetch|network|load failed/i.test(err.message);
window.addEventListener('error', (e) => isOwnMistake(e.error) && offerReport());
window.addEventListener('unhandledrejection', (e) => isOwnMistake(e.reason) && offerReport());
