/** The colors and logos the map draws with. */
import { Icons, Logos, appIconUrl, extensionIconUrl, logoFor } from '/window/marks.js';
import { uiState } from '/window/state.js';

/** Canvas colors come from the same CSS tokens as the rest of the UI, in both themes. */
export let cachedThemeColors = null;

export function themeColors() {
  if (!cachedThemeColors) {
    const css = getComputedStyle(document.documentElement);
    const read = (name) => css.getPropertyValue(name).trim();
    cachedThemeColors = {
      surface: read('--surface'),
      ink: read('--ink'),
      ink2: read('--ink-2'),
      ink3: read('--ink-3'),
      line: read('--line-strong'),
      LOW: read('--risk-safe'),
      REVIEW: read('--risk-review'),
      HIGH: read('--risk-high'),
      PROTECTED: read('--risk-protected')
    };
  }
  return cachedThemeColors;
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  cachedThemeColors = null;
  // The app's logo in the middle of the map is tinted in the theme's color
  loadGraphAppIcon(uiState.graphIconApp || null);
});

// The application's own icon for its node on the map, when the bundle has a readable one.
export function loadGraphAppIcon(app) {
  uiState.graphIconApp = app;
  uiState.appIconImage = null;
  uiState.appLogoImage = null;
  if (!app) return;
  // A known logo, tinted to sit on the ink disc, in case the app's own icon cannot be read
  const logo = Icons.logoForApp(app);
  if (logo) {
    const logoImg = new Image();
    logoImg.addEventListener('load', () => {
      if (uiState.graphIconApp !== app) return;
      const tinted = document.createElement('canvas');
      tinted.width = 128;
      tinted.height = 128;
      const tctx = tinted.getContext('2d');
      tctx.drawImage(logoImg, 0, 0, 128, 128);
      tctx.globalCompositeOperation = 'source-in';
      tctx.fillStyle = themeColors().surface;
      tctx.fillRect(0, 0, 128, 128);
      uiState.appLogoImage = tinted;
      uiState.lastDrawnSignature = null;
    });
    logoImg.src = `/logos/${logo}.svg`;
  }
  if (!app.bundlePath || app.isDemoFixture) return;
  const img = new Image();
  img.addEventListener('load', () => {
    if (uiState.graphIconApp !== app) return;
    uiState.appIconImage = img;
    uiState.lastDrawnSignature = null;
  });
  img.src = appIconUrl(app.bundlePath);
}

// A dependency or Git folder measured as a whole, by its exact folder name (node_modules,
// .git, .venv, …): the logo of its tool. Nothing in them is listed. An AI extension's mark on the
// map split by extension gets its logo too, when it has one.
export function mapNodeLogo(node) {
  const bucket = node?.metadata?.bucket;
  if (bucket?.grouping === 'extension') return logoFor('forExtension', bucket.key);
  if (!node || !node.metadata?.measuredOnly || !String(node.id || '').startsWith('measured-folder:')) return null;
  const folder = String(node.metadata.path || node.label || '').split(/[\\/]/).filter(Boolean).pop();
  return logoFor('forFolderName', folder);
}

// Logos drawn on the map, tinted in one color. Loaded once per logo and color; the map is
// drawn again when one arrives.
const mapLogoImages = new Map();

/* The icon an installed AI extension carries, drawn as it is. Loaded once per address. */
export function mapExtensionIcon(node) {
  const bucket = node?.metadata?.bucket;
  const iconUrl = bucket?.grouping === 'extension' ? extensionIconUrl(bucket.key) : null;
  if (!iconUrl) return null;
  if (!mapLogoImages.has(iconUrl)) {
    mapLogoImages.set(iconUrl, null);
    const img = new Image();
    img.addEventListener('load', () => {
      mapLogoImages.set(iconUrl, img);
      uiState.lastDrawnSignature = null;
    });
    img.src = iconUrl;
  }
  return mapLogoImages.get(iconUrl);
}

export function mapLogoImage(slug, color) {
  const src = Logos?.url(slug);
  if (!src) return null;
  const key = `${slug}|${color}`;
  const hit = mapLogoImages.get(key);
  if (hit !== undefined) return hit;
  mapLogoImages.set(key, null);
  const img = new Image();
  img.addEventListener('load', () => {
    const tinted = document.createElement('canvas');
    tinted.width = 96;
    tinted.height = 96;
    const tctx = tinted.getContext('2d');
    tctx.drawImage(img, 0, 0, 96, 96);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = color;
    tctx.fillRect(0, 0, 96, 96);
    mapLogoImages.set(key, tinted);
    uiState.lastDrawnSignature = null;
  });
  img.src = src;
  return null;
}

// Glyph color on a risk-colored file mark: dark on amber, light on the others.
export function glyphColorOnRisk(risk) {
  return risk === 'REVIEW' ? '#1b1b1a' : '#ffffff';
}
