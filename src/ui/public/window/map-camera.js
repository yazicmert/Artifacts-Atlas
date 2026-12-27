/** Where the map is looked at from: which marks are there, how they fit the window, and what is under the pointer. */
import { placeMarks } from '/map-layout.js';
import { foldText, wordsOf } from '/network-search.js';
import { lineWidth, mapLabelLines, minScreenRadius } from '/window/map-draw.js';
import { scanSearchActive } from '/window/search.js';
import { uiState } from '/window/state.js';

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;

export function resizeCanvas() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const parent = canvas.parentElement;
  if (!parent) return;
  const rect = parent.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(300, rect.width) * dpr;
  canvas.height = Math.max(300, rect.height) * dpr;
}

export function isNodeVisibleByFilter(node) {
  // Focus keeps the files linked to the selected one. Marks that stand for many files (the
  // level's centre, kinds, folders, sessions) stay, so the level keeps its shape.
  const isFocused = uiState.focusMode && uiState.activeTrace && node.nodeType === 'ARTIFACT' && node.id !== uiState.selectedNodeId;
  if (isFocused && !uiState.activeTrace.highlightedNodeIds.includes(node.id)) return false;

  if (!scanSearchActive() || node.pinned) return true;
  // A mark stays while a file it stands for matches; the backend counts them for the open level.
  // Until its answer is there the level is shown as it is
  const found = uiState.mapMatches;
  if (!found || found.levelId !== uiState.mapLevel?.id || found.counts[node.id]) return true;
  // Searched by name alone, a kind, folder or session of that name stays too
  if (uiState.filterRisk !== 'ALL' || uiState.filterConfidence !== 'ALL') return false;
  const name = foldText(node.label || '').text;
  return wordsOf(uiState.searchQuery).every((w) => name.includes(w));
}

const LABEL_SIZES = [
  { withTotals: true, maxLabel: 34 },
  { withTotals: false, maxLabel: 34 },
  { withTotals: false, maxLabel: 24 },
  { withTotals: false, maxLabel: 16 }
];

/** Every mark of the level with the room its label takes. */
function measuredMarks({ withTotals, maxLabel }) {
  // Measured on the map's own canvas: its letter spacing comes from the page's styles
  const ctx = document.getElementById('knowledge-graph-canvas').getContext('2d');
  const files = uiState.nodes.filter((n) => n.nodeType === 'ARTIFACT').length;
  return uiState.nodes.map((n) => {
    const lines = n.nodeType === 'ARTIFACT' && files > 14 ? [] : mapLabelLines(n, withTotals, maxLabel);
    const labelWidth = Math.max(0, ...lines.map((l) => lineWidth(ctx, l)));
    const labelHeight = lines.length ? lines[lines.length - 1].base + 3 : 0;
    return { id: n.id, radius: n.radius, minRadius: minScreenRadius(n), pinned: n.pinned, labelWidth, labelHeight };
  });
}

/** Places the level's marks for the window as it is now, so that no label lies on another. */
function layOutLevel(rect) {
  // Clear of the path above the map and the legend below it
  const area = { width: rect.width - 32, height: rect.height - 120 };
  // Too many for this window: room for the names comes first, then for the start and end of them
  let placed = null;
  let maxLabel;
  for (const labels of LABEL_SIZES) {
    placed = placeMarks(measuredMarks(labels), area);
    maxLabel = labels.maxLabel;
    if (!placed || placed.overlaps === 0) break;
  }
  if (!placed) return null;
  for (const n of uiState.nodes) {
    const at = placed.positions.get(n.id);
    n.toX = at.x;
    n.toY = at.y;
    if ((n.enter ?? 1) >= 1) {
      n.x = at.x;
      n.y = at.y;
    }
  }
  return { width: rect.width, height: rect.height, maxLabel, camera: { scale: placed.zoom, x: 0, y: 0 } };
}

/** The level placed for the window's size; null when it cannot be. */
function levelLayoutFor(rect) {
  const now = uiState.levelLayout;
  if (now?.width !== rect.width || now.height !== rect.height) uiState.levelLayout = layOutLevel(rect);
  return uiState.levelLayout;
}

/** The camera that shows all of these marks, wherever they are. */
function cameraAround(nodes, rect) {
  // Marks that are still animating in are measured where they will come to rest
  const edge = (at, moving, side) => nodes.map((n) => (n[moving] ?? n[at]) + side(n));
  const minX = Math.min(...edge('x', 'toX', (n) => -n.radius - 60));
  const maxX = Math.max(...edge('x', 'toX', (n) => n.radius + 60));
  const minY = Math.min(...edge('y', 'toY', (n) => -n.radius - 40));
  const maxY = Math.max(...edge('y', 'toY', (n) => n.radius + 46));
  const fitting = Math.min((rect.width - 96) / Math.max(1, maxX - minX), (rect.height - 120) / Math.max(1, maxY - minY), 1.1);
  const scale = Math.max(MIN_ZOOM, fitting);
  return { scale, x: -((minX + maxX) / 2) * scale, y: -((minY + maxY) / 2) * scale - 10 };
}

/** Centers and scales the map so every visible item fits inside the canvas. */
export function fitCameraToGraph() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const nodes = uiState.nodes.filter(isNodeVisibleByFilter);
  if (!canvas || nodes.length === 0) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  // A whole level is placed for the window's size, also the marks a filter leaves out for now;
  // marks the user moved stay where they are
  const layout = uiState.marksMoved ? null : levelLayoutFor(rect);
  uiState.camera = layout ? { ...layout.camera } : cameraAround(nodes, rect);
  if (layout) uiState.lastDrawnSignature = null;
}

/** Closer or further away, with the point under the pointer staying where it is. */
export function zoomAt(e) {
  // Proportional to the scroll distance, so trackpads and pinch zoom feel even
  const step = Math.max(-0.5, Math.min(0.5, -e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)));
  const cam = uiState.camera;
  const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cam.scale * Math.exp(step)));
  const under = screenToWorld(e.clientX, e.clientY);
  cam.x += under.x * (cam.scale - next);
  cam.y += under.y * (cam.scale - next);
  cam.scale = next;
}

export function screenToWorld(clientX, clientY) {
  const canvas = document.getElementById('knowledge-graph-canvas');
  const rect = canvas.getBoundingClientRect();
  const cx = clientX - rect.left - rect.width / 2 - uiState.camera.x;
  const cy = clientY - rect.top - rect.height / 2 - uiState.camera.y;
  return {
    x: cx / uiState.camera.scale,
    y: cy / uiState.camera.scale
  };
}

/** The mark under the pointer: as large as it is drawn, and the nearest where two meet. */
export function findNodeAt(e) {
  const { x, y } = screenToWorld(e.clientX, e.clientY);
  const { scale } = uiState.camera;
  let best = null;
  let least = 1;
  for (const n of uiState.nodes) {
    if (!isNodeVisibleByFilter(n)) continue;
    const near = Math.hypot(x - n.x, y - n.y) / (Math.max(n.radius, minScreenRadius(n) / scale) + 5 / scale);
    if (near <= least) {
      best = n;
      least = near;
    }
  }
  return best;
}
