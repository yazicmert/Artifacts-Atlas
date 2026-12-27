/** What the window shows first: the list of applications, which comes with the page (server/page.js). The rest is loaded after it (app.js). */
import { drawStartList } from '/window/start-list.js';
import { uiState } from '/window/state.js';

// Inside the macOS app (WKWebView) the real window controls overlap the top-left corner
if (/AppleWebKit/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent)) {
  document.documentElement.classList.add('native-shell');
}

// Without it app.js asks for it, and says so when that fails
const start = document.getElementById('atlas-start');
if (start) {
  uiState.bootstrap = JSON.parse(start.textContent);
  start.remove();
  drawStartList(uiState.bootstrap);
}
