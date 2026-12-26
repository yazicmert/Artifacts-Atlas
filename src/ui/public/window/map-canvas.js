/** The canvas of the map: when it is drawn again, and what the pointer does on it. */
import { clearNodeSelection, selectNodeInGraph } from '/window/details.js';
import { findNodeAt, fitCameraToGraph, isNodeVisibleByFilter, resizeCanvas, screenToWorld, zoomAt } from '/window/map-camera.js';
import { drawGraph } from '/window/map-draw.js';
import { cachedThemeColors } from '/window/map-marks.js';
import { loadMapLevel } from '/window/map.js';
import { uiState } from '/window/state.js';
import { NODE_TYPE_LABELS, RISK_LABELS, escapeHtml, formatBytes, formatDate, sentenceCase } from '/window/words.js';

const ENTER_MS = 420;

// Moves entering marks from the middle to their place with an ease-out.
function stepEntrance() {
  const now = performance.now();
  for (const n of uiState.nodes) {
    if (n.enter >= 1 || n.toX === undefined) continue;
    const t = Math.max(0, Math.min(1, (now - n.enterStart) / ENTER_MS));
    const eased = 1 - Math.pow(1 - t, 3);
    const origin = uiState.nodes.find((m) => m.pinned) || { x: 0, y: 0 };
    n.enter = eased;
    n.x = origin.x + (n.toX - origin.x) * eased;
    n.y = origin.y + (n.toY - origin.y) * eased;
  }
}

// Everything a drawn frame depends on, apart from node positions while the layout moves.
function mapSignature() {
  const cam = uiState.camera;
  const canvas = document.getElementById('knowledge-graph-canvas');
  return [
    uiState.nodes.length,
    uiState.mapLevel?.id,
    cam.x.toFixed(1),
    cam.y.toFixed(1),
    cam.scale.toFixed(4),
    uiState.hoveredNode?.id,
    uiState.selectedNodeId,
    uiState.selectedArtifactIds.size,
    uiState.activeTrace ? uiState.activeTrace.highlightedNodeIds?.length : -1,
    uiState.searchQuery,
    uiState.filterRisk,
    uiState.filterConfidence,
    uiState.mapMatches?.key,
    uiState.focusMode,
    canvas ? `${canvas.width}x${canvas.height}` : '',
    cachedThemeColors ? 1 : 0,
    uiState.appIconImage ? 1 : 0,
    uiState.appLogoImage ? 1 : 0
  ].join('|');
}

function renderGraphCanvas() {
  uiState.animTick += 1;
  if (uiState.fitCameraAtTick && uiState.animTick >= uiState.fitCameraAtTick && uiState.activeTab === 'graph') {
    uiState.fitCameraAtTick = null;
    fitCameraToGraph();
  }
  if (uiState.activeTab === 'graph' && uiState.nodes.length > 0) {
    // Marks grow into their places, then rest; dragging moves only the mark that is held. A
    // map at rest is only redrawn when something it shows has changed.
    // (also after a tab was open meanwhile: until every mark has arrived)
    const entering = uiState.nodes.some((n) => n.enter < 1);
    if (entering) stepEntrance();
    const moving = entering || uiState.draggingNode;
    const signature = mapSignature();
    if (moving || signature !== uiState.lastDrawnSignature) {
      uiState.lastDrawnSignature = signature;
      drawGraph(uiState.nodes.filter(isNodeVisibleByFilter));
    }
  }
  requestAnimationFrame(renderGraphCanvas);
}

/** What is held now: a mark, the map itself, or nothing. */
const held = { pressed: false, from: { x: 0, y: 0 } };
const movedSince = (e) => Math.hypot(e.clientX - held.from.x, e.clientY - held.from.y);

function hideTooltip() {
  uiState.hoveredNode = null;
  document.getElementById('graph-hover-tooltip').classList.add('hidden');
}

function tooltipHtml(node) {
  const { session, cost, firstPrompt } = node.metadata || {};
  const facts = [
    NODE_TYPE_LABELS[node.nodeType] || sentenceCase(node.nodeType),
    node.nodeType === 'ARTIFACT' ? RISK_LABELS[node.riskCategory] : null,
    node.sizeBytes ? formatBytes(node.sizeBytes) : null,
    session?.endedAt ? `last active ${formatDate(session.endedAt)}` : null,
    cost ? `cost at least ${formatBytes(cost.costBytes)}` : null
  ].filter(Boolean);
  return `
          <div>${escapeHtml(node.label)}</div>
          <div class="tooltip-meta">${escapeHtml(facts.join(' · '))}</div>
          ${firstPrompt && firstPrompt !== node.label ? `<div class="tooltip-prompt">${escapeHtml(firstPrompt)}</div>` : ''}
        `;
}

/** Beside the pointer, and inside the map also at its edges. */
function besidePointer(at, size, room) {
  const isTooFar = at + 14 + size > room - 12;
  return Math.max(12, isTooFar ? Math.min(at - 14 - size, room - 12 - size) : at + 14);
}

function showTooltip(node, e, rect) {
  const tooltip = document.getElementById('graph-hover-tooltip');
  tooltip.classList.remove('hidden');
  tooltip.innerHTML = tooltipHtml(node);
  tooltip.style.left = '0px';
  tooltip.style.left = `${besidePointer(e.clientX - rect.left, tooltip.offsetWidth, rect.width)}px`;
  tooltip.style.top = `${besidePointer(e.clientY - rect.top, tooltip.offsetHeight, rect.height)}px`;
}

function press(e) {
  // The main button only: a right click opens nothing
  if (e.button !== 0) return;
  held.pressed = true;
  held.from = { x: e.clientX, y: e.clientY };
  uiState.draggingNode = findNodeAt(e);
  if (uiState.draggingNode) return;
  uiState.isPanning = true;
  uiState.fitCameraAtTick = null;
  uiState.panStart = { x: e.clientX - uiState.camera.x, y: e.clientY - uiState.camera.y };
}

function dragMark(e) {
  Object.assign(uiState.draggingNode, screenToWorld(e.clientX, e.clientY));
  // Clicking with a trembling hand is not moving a mark
  if (movedSince(e) <= 4) return;
  uiState.marksMoved = true;
  hideTooltip();
}

function move(e) {
  const canvas = document.getElementById('knowledge-graph-canvas');
  if (uiState.draggingNode) {
    dragMark(e);
  } else if (uiState.isPanning) {
    uiState.camera.x = e.clientX - uiState.panStart.x;
    uiState.camera.y = e.clientY - uiState.panStart.y;
  } else if (e.target === canvas) {
    const hit = findNodeAt(e);
    if (!hit) return hideTooltip();
    uiState.hoveredNode = hit;
    showTooltip(hit, e, canvas.getBoundingClientRect());
  }
}

async function release(e) {
  if (e.button !== 0 || !held.pressed) return;
  held.pressed = false;
  uiState.draggingNode = null;
  uiState.isPanning = false;
  if (movedSince(e) >= 6 || e.target !== document.getElementById('knowledge-graph-canvas')) return;
  const hit = findNodeAt(e);
  // Shift, or Command on a Mac and Ctrl on Windows, adds to the selection
  const several = e.shiftKey || e.metaKey || e.ctrlKey;
  if (!hit) clearNodeSelection();
  else if (hit.drillId && !several) await loadMapLevel(hit.drillId);
  else await selectNodeInGraph(hit, several, several);
}

/* The map's room changes with the window and with the notices above it. An untouched map is
   placed again for its new size; one the user zoomed or moved stays as they left it */
function followSize() {
  const layout = uiState.levelLayout;
  const cam = uiState.camera;
  const untouched = !layout || (cam.scale === layout.camera.scale && cam.x === layout.camera.x && cam.y === layout.camera.y);
  resizeCanvas();
  if (uiState.nodes.length > 0 && !uiState.marksMoved && untouched) fitCameraToGraph();
  uiState.lastDrawnSignature = null;
}

export function initGraphCanvas() {
  const canvas = document.getElementById('knowledge-graph-canvas');
  new ResizeObserver(followSize).observe(canvas.parentElement);
  canvas.addEventListener('mouseleave', hideTooltip);
  canvas.addEventListener('mousedown', press);
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', release);
  const zoom = (e) => {
    e.preventDefault();
    uiState.fitCameraAtTick = null;
    zoomAt(e);
  };
  canvas.addEventListener('wheel', zoom, { passive: false });
  requestAnimationFrame(renderGraphCanvas);
}
