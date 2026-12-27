/**
 * The picture while scanning: the app in the middle, and a mark for every top-level folder the
 * scan walks into. A mark appears when its folder is first read and grows as more of it is read.
 * It is a picture of progress only; the real map is built when the scan finishes.
 */
import { themeColors } from '/window/map-marks.js';
import { Icons } from '/window/marks.js';
import { uiState } from '/window/state.js';

const MAX_FOLDERS = 28;
const FONT = '-apple-system, sans-serif';

const live = { running: false, folders: new Map(), appName: '', home: '', current: null, lastCount: 0 };

export function startLivePicture(appName) {
  const wasRunning = live.running;
  Object.assign(live, { running: true, folders: new Map(), appName, home: uiState.bootstrap?.homeDir || '', current: null, lastCount: 0 });
  if (!wasRunning) requestAnimationFrame(frame);
}

export function stopLivePicture() {
  live.running = false;
}

/** The folder a mark stands for: up to three path segments below the home folder. */
function folderKey(dirPath) {
  const isBelowHome = live.home && (dirPath.startsWith(`${live.home}/`) || dirPath.startsWith(`${live.home}\\`));
  const rel = isBelowHome ? dirPath.slice(live.home.length + 1) : dirPath;
  const parts = rel.split(/[\\/]/).filter(Boolean);
  const depth = parts[0] === 'Library' || parts[0] === 'AppData' ? 3 : 2;
  return parts.slice(0, depth).join('/') || rel;
}

function newFolder(key) {
  const index = live.folders.size;
  const angle = index * 2.399963; // golden angle spreads marks evenly as they arrive
  const ring = 150 + (index % 3) * 62;
  return { key, label: key.split('/').slice(-2).join('/'), x: Math.cos(angle) * ring, y: Math.sin(angle) * ring * 0.72, born: performance.now(), files: 0 };
}

/** The scan is in this folder now, and has read so many files in all. */
export function showFolderBeingRead(dirPath, totalCount = 0) {
  const key = folderKey(dirPath);
  if (!live.folders.has(key) && live.folders.size < MAX_FOLDERS) live.folders.set(key, newFolder(key));
  const folder = live.folders.get(key);
  if (folder) {
    folder.files += Math.max(0, totalCount - live.lastCount);
    live.current = key;
  }
  live.lastCount = totalCount;
}

function fitCanvas(canvas, rect, dpr) {
  const width = Math.round(rect.width * dpr);
  const height = Math.round(rect.height * dpr);
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
}

/** A soft ring around the folder being read right now. */
function drawPulse(ctx, { x, y, r }, now, colors) {
  const pulse = (now % 1100) / 1100;
  const half = r + 4 + pulse * 8;
  ctx.globalAlpha = (1 - pulse) * 0.5;
  ctx.beginPath();
  ctx.roundRect(x - half, y - half, half * 2, half * 2, 9);
  ctx.strokeStyle = colors.ink;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawFolderName(ctx, folder, { x, y, r }, isCurrent, colors) {
  const { label, files } = folder;
  ctx.font = `11px ${FONT}`;
  ctx.fillStyle = isCurrent ? colors.ink : colors.ink2;
  ctx.textAlign = 'center';
  ctx.fillText(label.length > 26 ? `…${label.slice(-25)}` : label, x, y + r + 14);
  if (files === 0) return;
  ctx.font = `10px ${FONT}`;
  ctx.fillStyle = colors.ink3;
  ctx.fillText(`${files.toLocaleString('en-US')} files`, x, y + r + 26);
}

function drawFolder(ctx, folder, { now, isStill, colors }) {
  const t = isStill ? 1 : Math.max(0, Math.min(1, (now - folder.born) / 520));
  const eased = 1 - Math.pow(1 - t, 3);
  const isCurrent = folder.key === live.current;
  const at = { x: folder.x * eased, y: folder.y * eased, r: Math.max(11, Math.min(26, 9 + Math.log10(folder.files + 10) * 4.2)) };
  const { x, y, r } = at;

  ctx.globalAlpha = (isCurrent ? 0.9 : 0.3) * eased;
  ctx.strokeStyle = isCurrent ? colors.ink : colors.ink3;
  ctx.lineWidth = isCurrent ? 1.4 : 1;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(x, y);
  ctx.stroke();

  ctx.globalAlpha = eased;
  ctx.beginPath();
  ctx.roundRect(x - r, y - r, r * 2, r * 2, 6);
  ctx.fillStyle = colors.surface;
  ctx.fill();
  ctx.lineWidth = isCurrent ? 1.8 : 1.2;
  ctx.stroke();
  if (Icons) Icons.draw(ctx, 'folder', x, y, r * 1.05, isCurrent ? colors.ink : colors.ink2);
  if (isCurrent && !isStill) drawPulse(ctx, at, now, colors);
  ctx.globalAlpha = eased * (isCurrent ? 1 : 0.75);
  drawFolderName(ctx, folder, at, isCurrent, colors);
}

/** The application in the middle. */
function drawApp(ctx, colors) {
  ctx.globalAlpha = 1;
  if (uiState.appIconImage) {
    ctx.drawImage(uiState.appIconImage, -26, -26, 52, 52);
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.fillStyle = colors.ink;
    ctx.fill();
    if (uiState.appLogoImage) ctx.drawImage(uiState.appLogoImage, -14, -14, 28, 28);
    else if (Icons) Icons.draw(ctx, Icons.forApp({ name: live.appName }), 0, 0, 26, colors.surface);
  }
  ctx.font = `600 12px ${FONT}`;
  ctx.fillStyle = colors.ink;
  ctx.textAlign = 'center';
  ctx.fillText(live.appName, 0, 44);
}

function draw(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  fitCanvas(canvas, rect, dpr);
  const ctx = canvas.getContext('2d');
  const colors = themeColors();
  const isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const now = performance.now();
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, rect.width, rect.height);
  // The picture sits above the progress card
  ctx.translate(rect.width / 2, rect.height * 0.36);
  const fit = Math.min(1, rect.width / 760, (rect.height * 0.62) / 420);
  ctx.scale(fit, fit);
  for (const folder of live.folders.values()) drawFolder(ctx, folder, { now, isStill, colors });
  drawApp(ctx, colors);
  ctx.restore();
}

function frame() {
  if (!live.running) return;
  const canvas = document.getElementById('scan-live-canvas');
  if (canvas && !document.getElementById('scanning-view').classList.contains('hidden')) draw(canvas);
  requestAnimationFrame(frame);
}
