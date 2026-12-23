/**
 * The picture to share from Wrapped: Artifact Atlas's own mark as a figure that carries what one
 * app keeps on this computer. The figure never changes; only the boxes grow with the size. Drawn
 * here, on the canvas the user sees, from numbers alone (src/insights/share-card.js), so what is
 * saved is what was shown. It is sent nowhere: Save Picture writes it to Atlas's own folder and
 * shows it there, and sharing it is up to the user. The green dot belongs to the app's mark and is
 * no cleanup risk.
 */
export const CARD = { width: 1080, height: 1350 };
const DARK = '#1b1b1a';
const LIGHT = '#fcfcfb';
const GREEN = '#0ca30c';
const GB = 1024 ** 3;
export const STEPS = [1, 5, 15, 50];

/** How many rows of boxes are carried: one below 1 GB, five from 50 GB on. */
export const rowsFor = (bytes) => 1 + STEPS.filter((gb) => bytes >= gb * GB).length;

/** A size in one short figure. */
export function cardSize(bytes) {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = Math.max(0, Number(bytes) || 0) / 1024;
  let i = 0;
  // What would be shown as 1024 of a unit is one of the next
  while (i < units.length - 1 && Math.round(n * 10) / 10 >= 1024) { n /= 1024; i += 1; }
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

const count = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

/** The words on the picture. */
export function cardText(card, { counts = true } = {}) {
  const at = card.scannedAt ? new Date(card.scannedAt) : null;
  return {
    title: card.sample ? `${card.app}, sample data` : `${card.app} on my computer`,
    date: at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '',
    size: cardSize(card.bytes),
    kept: `${card.atLeast ? 'at least, ' : ''}kept by the app${card.withExtensions ? ' and its AI extensions' : ''}`,
    without: 'without project folders or AI models',
    counts: counts ? [count(card.files, 'file'), card.sessions ? count(card.sessions, 'session') : ''].filter(Boolean).join(' · ') : '',
    by: card.sample ? 'Artifact Atlas, sample data' : 'Counted on my computer by Artifact Atlas'
  };
}

/** The picture in words, for people who do not see it. */
export function cardAlt(card, options) {
  const t = cardText(card, options);
  return `${t.title}, ${t.date}: ${t.size} ${t.kept}, ${t.without}.${t.counts ? ` ${t.counts}.` : ''} A small figure made from the Artifact Atlas mark carries ${count((rowsFor(card.bytes) * (rowsFor(card.bytes) + 1)) / 2, 'box').replace(/boxs$/, 'boxes')}.`;
}

function pen(ctx) {
  const stroke = (d, color, width) => { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = ctx.lineJoin = 'round'; ctx.stroke(new Path2D(d)); };
  const dot = (x, y, r, fill, line, width) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill(); if (line) { ctx.strokeStyle = line; ctx.lineWidth = width; ctx.stroke(); } };
  const box = (x, y, w, h, r, fill, line, width) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fillStyle = fill; ctx.fill(); if (line) { ctx.strokeStyle = line; ctx.lineWidth = width; ctx.stroke(); } };
  return { stroke, dot, box };
}

/** The app's mark, 64 wide, as in favicon.svg. */
function drawMark(ctx) {
  const { dot, box } = pen(ctx);
  box(0, 0, 64, 64, 14, DARK);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = LIGHT;
  ctx.lineWidth = 5;
  ctx.stroke(new Path2D('M33.5 19 20.5 42.5 46.5 38.5'));
  dot(33.5, 19, 8.125, GREEN, DARK, 1.75);
  dot(46.5, 38.5, 5, DARK, LIGHT, 4);
  dot(20.5, 42.5, 8.75, LIGHT);
}

/** The mark with a pupil, a mouth, arms and legs, and `rows` rows of boxes above it. */
function drawFigure(ctx, rows) {
  const { stroke, dot, box } = pen(ctx);
  stroke('M20 63V75h-5M44 63V75h5', DARK, 5);
  stroke('M2 40C-12 34-13 10-8-10M62 40C76 34 77 10 72-10', DARK, 5);
  drawMark(ctx);
  dot(21.5, 40.5, 3.6, DARK);
  stroke('M32 53.5q4.5 2.6 9-.6', LIGHT, 2.6);
  for (let r = 0; r < rows; r += 1) {
    const n = rows - r;
    for (let i = 0; i < n; i += 1) {
      const x = 32 + (i - (n - 1) / 2) * 33 - 15;
      const y = -17 - (r + 1) * 23 - r * 2;
      box(x, y, 30, 23, 3.5, LIGHT, DARK, 3);
      stroke(`M${x + 10} ${y}v7h10v-7`, DARK, 2.2);
    }
  }
  const half = Math.max(46, rows * 16.5 + 5);
  stroke(`M${32 - half}-14H${32 + half}`, DARK, 5);
}

/** Draws the picture on a canvas context of the card's size. */
export function drawCard(ctx, card, { counts = true, font = 'sans-serif' } = {}) {
  const t = cardText(card, { counts });
  const write = (text, x, y, size, { weight = 400, color = DARK, right = false, max = 920 } = {}) => {
    let px = size;
    const set = () => { ctx.font = `${weight} ${px}px ${font}`; };
    set();
    while (px > 16 && ctx.measureText(text).width > max) { px -= 1; set(); }
    ctx.fillStyle = color;
    ctx.textAlign = right ? 'right' : 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, x, y);
  };
  const quiet = '#6b6b68';
  ctx.save();
  ctx.fillStyle = LIGHT;
  ctx.fillRect(0, 0, CARD.width, CARD.height);
  write(t.title, 80, 120, 36, { max: 660 });
  write(t.date, 1000, 120, 30, { color: quiet, right: true, max: 240 });
  ctx.save();
  const scale = 2.75;
  ctx.translate(540 - 32 * scale, 760 - 77.5 * scale);
  ctx.scale(scale, scale);
  drawFigure(ctx, rowsFor(card.bytes));
  ctx.restore();
  ctx.strokeStyle = DARK;
  ctx.lineWidth = 3;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(80, 764);
  ctx.lineTo(1000, 764);
  ctx.stroke();
  write(t.size, 74, 950, 150, { weight: 700 });
  write(t.kept, 80, 1018, 38);
  write(t.without, 80, 1068, 38);
  if (t.counts) write(t.counts, 80, 1140, 34, { color: quiet });
  ctx.save();
  ctx.translate(80, 1222);
  ctx.scale(0.75, 0.75);
  drawMark(ctx);
  ctx.restore();
  write(t.by, 146, 1256, 30, { color: quiet, max: 850 });
  ctx.restore();
}

const WHY = {
  NOT_WHOLE: 'The last scan was stopped or reached a file limit, so the size is not known. Scan again to make the picture.',
  NOTHING: 'The app keeps nothing of its own here, so there is nothing to picture.',
  NO_SCAN: 'Scan an app to make the picture.'
};

/** The part of Wrapped with the picture. `mountShareCard` draws it once it is on the page. */
export function shareCardHtml(card, { escapeHtml }) {
  const head = '<h3 class="wrapped-section-title" id="wrapped-share">A picture to share</h3>';
  if (!card || card.reason) return `${head}<section class="insight-card insight-card-wide"><p class="insight-quiet">${WHY[card?.reason] || WHY.NO_SCAN}</p></section>`;
  const app = escapeHtml(card.app);
  return `${head}<section class="insight-card insight-card-wide share-card">
    <canvas class="share-card-picture" width="${CARD.width}" height="${CARD.height}" role="img"></canvas>
    <div class="share-card-side">
      <h4 class="insight-title">What ${app} keeps ${card.sample ? 'in the sample' : 'on this computer'}</h4>
      <p>From the last scan as a whole, whichever period is chosen above. The bigger the size, the more boxes there are to carry.</p>
      <p class="insight-quiet">On it are the app's name, the date of the scan and these numbers: no prompt, project or file name. It is made here and sent nowhere. You save it, and you decide who sees it.</p>
      ${card.atLeast ? '<p class="insight-quiet">Some folders could not be read, so the picture says "at least".</p>' : ''}
      ${card.quarantined ? '<p class="insight-quiet">Files in the Quarantine are not counted. They take their space until they are deleted.</p>' : ''}
      <label class="share-card-option"><input type="checkbox" data-share-counts checked /> Show the number of files${card.sessions ? ' and sessions' : ''}</label>
      <button type="button" class="primary-btn" data-share-save>Save Picture</button>
      <p class="insight-quiet" data-share-said role="status"></p>
    </div>
  </section>`;
}

/**
 * Draws the picture and handles its two controls.
 * @param {(png: string) => Promise<string>} save writes the picture (base64) and says where it is
 */
export function mountShareCard(root, card, { save }) {
  const canvas = root.querySelector('.share-card-picture');
  if (!canvas || !card || card.reason) return;
  const box = root.querySelector('[data-share-counts]');
  const said = root.querySelector('[data-share-said]');
  const button = root.querySelector('[data-share-save]');
  const draw = () => {
    const counts = box.checked;
    drawCard(canvas.getContext('2d'), card, { counts, font: getComputedStyle(document.body).fontFamily });
    canvas.setAttribute('aria-label', cardAlt(card, { counts }));
  };
  draw();
  box.addEventListener('change', () => { draw(); said.textContent = ''; });
  button.addEventListener('click', async () => {
    button.disabled = true;
    said.textContent = '';
    try {
      said.textContent = await save(canvas.toDataURL('image/png').split(',')[1]);
    } catch {
      said.textContent = 'The picture could not be saved.';
    } finally {
      button.disabled = false;
    }
  });
}
