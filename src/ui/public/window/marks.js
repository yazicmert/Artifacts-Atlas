/** Icons and logos: an application's own icon, an extension's, a logo by an exact name, else a glyph. */
import { uiState } from '/window/state.js';
import { escapeHtml } from '/window/words.js';

/** "REGENERABLE_CACHE" -> "Regenerable cache" */
/* Icons. `AtlasIcons` comes from icons.js. An application shows its own icon when its
   bundle has one that can be read; the glyph underneath is the fallback. */
export const Icons = window.AtlasIcons;

export function iconSvg(name, size = 16) {
  return Icons ? Icons.svg(name, size) : '';
}

/* Logos of languages, tools and code hosts, from brand-logos.js: chosen by an exact name only,
   drawn in one ink and always next to the name written out. '' when there is none. */
export const Logos = window.AtlasLogos;

export function brandLogo(slug) {
  return Logos && slug ? Logos.html(slug) : '';
}

export function logoFor(kind, value) {
  return Logos && typeof Logos[kind] === 'function' ? Logos[kind](value) : null;
}

export function extensionIconUrl(key) {
  const state = uiState.activeState;
  return state?.extensionIcons?.includes(key) ? `/api/extension-icon?key=${encodeURIComponent(key)}&scan=${encodeURIComponent(state.scan?.id || '')}` : null;
}

/* An AI extension's mark next to its name: the icon its installed copy carries, else a logo */
export function extensionLogo(key) {
  const src = extensionIconUrl(key);
  return src ? `<img class="extension-icon" src="${escapeHtml(src)}" alt="" aria-hidden="true" />` : brandLogo(logoFor('forExtension', key));
}

export function appIconUrl(bundlePath) {
  return `/api/app/icon?bundlePath=${encodeURIComponent(bundlePath)}`;
}

// Fills an `.app-icon` element for an application ({ name, adapterId, bundlePath, isDemoFixture }).
// Order of preference: the application's own icon from its bundle, a known logo, a glyph.
export function fillAppIcon(el, app) {
  if (!el) return;
  el.classList.remove('has-image');
  const logo = app ? Icons.logoForApp(app) : null;
  if (logo) {
    el.innerHTML = `<i class="app-logo" style="-webkit-mask-image:url(/logos/${logo}.svg);mask-image:url(/logos/${logo}.svg)"></i>`;
  } else {
    el.innerHTML = iconSvg(app && !app.dataOnly ? Icons.forApp(app) : 'folder', 16);
  }
  if (app && app.bundlePath && !app.isDemoFixture) {
    // The image sits in the page from the start so the browser loads it when its row is
    // visible; it replaces the fallback only once it has loaded.
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.className = 'app-icon-image';
    img.addEventListener('load', () => {
      el.classList.add('has-image');
      el.replaceChildren(img);
    });
    img.addEventListener('error', () => img.remove());
    img.src = appIconUrl(app.bundlePath);
    el.appendChild(img);
  }
}

/* An app's mark where several are named: the icon of the user's own copy (an installed app, or the
   extension of the scanned editor), over a logo or a glyph until it has loaded */
// Codex runs inside the ChatGPT desktop app
const NETWORK_BUNDLES = { codex: 'com.openai.codex' };
export const loadedMarks = new Set();

export function appMark({ key, name }) {
  const own = uiState.activeState?.application;
  const listed = (uiState.bootstrap?.availableBundles || []).filter((b) => b.bundlePath && !b.dataOnly && !b.isDemoFixture);
  const bundle = own?.name === name && listed.some((b) => b.bundlePath === own.bundlePath) ? own : listed.find((b) => b.name === name || (NETWORK_BUNDLES[key] && b.bundleId === NETWORK_BUNDLES[key]));
  const src = extensionIconUrl(key) || (bundle ? appIconUrl(bundle.bundlePath) : null);
  const logo = Icons.logoForApp({ name });
  return `<span class="net-app-mark${loadedMarks.has(src) ? ' has-image' : ''}" aria-hidden="true">${src ? `<img src="${escapeHtml(src)}" alt="" />` : ''}${logo ? `<i class="app-logo" style="-webkit-mask-image:url(/logos/${logo}.svg);mask-image:url(/logos/${logo}.svg)"></i>` : iconSvg(Icons.forApp({ name }), 14)}</span>`;
}
