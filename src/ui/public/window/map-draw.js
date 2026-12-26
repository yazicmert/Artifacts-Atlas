/** Draws the map: the links, the marks and their names. What is drawn is decided in map-camera.js. */
import { shortLabel } from '/map-layout.js';
import { glyphColorOnRisk, mapExtensionIcon, mapLogoImage, mapNodeLogo, themeColors } from '/window/map-marks.js';
import { Icons } from '/window/marks.js';
import { totalsLine } from '/window/scan-summary.js';
import { scanSearchActive } from '/window/search.js';
import { uiState } from '/window/state.js';
import { pluralize } from '/window/words.js';

const MIN_SCREEN_RADIUS = { AI_APPLICATION: 14, ARTIFACT: 8, OPERATION: 0 };

// Marks keep a minimum on-screen size so the glyph inside stays readable when zoomed out.
export function minScreenRadius(node) {
  return MIN_SCREEN_RADIUS[node.nodeType] ?? 11;
}

/** The lines under a mark, in screen pixels: its name, then its files and size. `base` is measured from the mark's edge. */
export function mapLabelLines(node, withTotals = true, maxLength = uiState.levelLayout?.maxLabel) {
  const isApp = node.nodeType === 'AI_APPLICATION';
  const size = isApp ? 12 : 11;
  const summary = node.nodeType !== 'ARTIFACT' ? node.metadata?.summary : null;
  const bar = summary ? 9 : 0;
  const lines = [{ text: shortLabel(node.label, maxLength), size, weight: isApp ? '600 ' : '', base: 3 + size + bar, quiet: false }];
  if (summary && withTotals) {
    // While searching or filtering, how many of its files match
    const found = scanSearchActive() && uiState.mapMatches?.levelId === uiState.mapLevel?.id ? uiState.mapMatches.counts[node.id] : 0;
    lines.push({ text: found && !node.pinned ? `${found.toLocaleString('en-US')} of ${pluralize(summary.artifactCount, 'file')}` : totalsLine(summary.artifactCount, summary.bytes, summary.measuredBytes), size: 10, weight: '', base: 17 + size + bar, quiet: true });
  }
  return lines;
}

/** A line's width in screen pixels, at the size it is drawn: a font spaces its letters by size. */
export function lineWidth(ctx, line) {
  ctx.font = `${line.weight}${line.size}px -apple-system, sans-serif`;
  return ctx.measureText(line.text).width;
}

const isFile = (node) => node.nodeType === 'ARTIFACT';
const isSquare = (node) => ['WORKSPACE', 'ARTIFACT_GROUP', 'FOLDER'].includes(node.nodeType);
const isHollow = (node) => isSquare(node) || node.nodeType === 'UNKNOWN_ORIGIN' || node.nodeType === 'OPERATION';
/** What stands for something of its own (app, folders, sessions), not a file or a tool call. */
const isStructural = (node) => !isFile(node) && node.nodeType !== 'OPERATION';

/** What the marks and links of one drawing share. */
function drawingOf(nodes) {
  const trace = uiState.activeTrace;
  return {
    colors: themeColors(),
    scale: uiState.camera.scale,
    // Without a file chosen, nothing is brought forward and nothing steps back
    nodes: trace ? new Set(trace.highlightedNodeIds) : null,
    edges: trace ? new Set(trace.highlightedEdgeIds) : null,
    shown: new Map(nodes.map((n) => [n.id, n])),
    namesFiles: uiState.camera.scale >= 0.95 || uiState.nodes.filter(isFile).length <= 14
  };
}

const LINE_STYLES = { VERIFIED: [], INFERRED: [6, 4] };

function drawLink(ctx, edge, drawing) {
  const source = drawing.shown.get(edge.sourceId);
  const target = drawing.shown.get(edge.targetId);
  if (!source || !target) return;
  const { colors, edges, scale } = drawing;
  const isForward = Boolean(edges?.has(edge.id));
  const strength = isForward ? 1 : edges ? 0.1 : 0.4;

  ctx.save();
  ctx.globalAlpha = strength * Math.min(source.enter ?? 1, target.enter ?? 1);
  ctx.strokeStyle = isForward ? colors.ink : colors.ink3;
  ctx.lineWidth = isForward ? 1.6 : 1;
  ctx.setLineDash(LINE_STYLES[edge.confidence] || [1.5, 4]);
  ctx.beginPath();
  ctx.moveTo(source.x, source.y);
  ctx.lineTo(target.x, target.y);
  ctx.stroke();
  if (isForward) {
    ctx.setLineDash([]);
    ctx.font = `${10 / scale}px -apple-system, sans-serif`;
    ctx.fillStyle = colors.ink2;
    ctx.textAlign = 'center';
    ctx.fillText(String(edge.edgeType || '').replace(/_/g, ' ').toLowerCase(), (source.x + target.x) / 2, (source.y + target.y) / 2 - 5);
  }
  ctx.restore();
}

/** A line around a mark: the chosen one, or a file that more than one session shares. */
function drawRing(ctx, { node, r, isSelected }, colors) {
  const isShared = isFile(node) && node.metadata?.sessionIds?.length > 1;
  if (!isSelected && !isShared) return;
  ctx.beginPath();
  ctx.arc(node.x, node.y, r + (isSelected ? 5 : 4), 0, Math.PI * 2);
  ctx.strokeStyle = isSelected ? colors.ink : colors.ink3;
  ctx.setLineDash(isSelected ? [] : [2, 3]);
  ctx.lineWidth = isSelected ? 1.5 : 1;
  ctx.stroke();
  ctx.setLineDash([]);
}

function fillOf(node, colors) {
  if (isFile(node)) return colors[node.riskCategory] || colors.PROTECTED;
  if (node.nodeType === 'AI_APPLICATION') return uiState.appIconImage ? colors.surface : colors.ink;
  return node.nodeType === 'SESSION' ? colors.ink2 : colors.ink3;
}

function drawShape(ctx, { node, r }, colors) {
  const hollow = isHollow(node);
  ctx.beginPath();
  if (isSquare(node)) ctx.roundRect(node.x - r, node.y - r, r * 2, r * 2, 5);
  else ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
  ctx.fillStyle = hollow ? colors.surface : fillOf(node, colors);
  ctx.fill();
  if (hollow) {
    ctx.strokeStyle = node.nodeType === 'WORKSPACE' ? colors.ink : colors.ink3;
    ctx.lineWidth = 1.5;
    if (node.nodeType === 'UNKNOWN_ORIGIN') ctx.setLineDash([3, 3]);
  } else {
    // Surface-colored ring keeps overlapping marks separate
    ctx.strokeStyle = colors.surface;
    ctx.lineWidth = 2;
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

/** The picture inside a mark and its size against the mark's; null when a glyph stands for it. */
function pictureOf(node, colors) {
  if (isFile(node)) return null;
  if (node.nodeType === 'AI_APPLICATION') {
    if (uiState.appIconImage) return [uiState.appIconImage, 2.1];
    return uiState.appLogoImage ? [uiState.appLogoImage, 1.15] : null;
  }
  const own = mapExtensionIcon(node);
  if (own) return [own, 1.1];
  // A measured dependency or Git folder shows its tool's logo, in the color its glyph would have
  const logo = mapLogoImage(mapNodeLogo(node), isHollow(node) ? colors.ink2 : colors.surface);
  return logo ? [logo, 0.8] : null;
}

function glyphColor(node, colors) {
  if (isFile(node)) return glyphColorOnRisk(node.riskCategory);
  if (!isHollow(node)) return colors.surface;
  return node.nodeType === 'WORKSPACE' ? colors.ink : colors.ink2;
}

function drawInside(ctx, { node, r }, colors) {
  const picture = pictureOf(node, colors);
  if (!picture) {
    Icons.draw(ctx, Icons.forNode(node), node.x, node.y, r * (isFile(node) ? 1.2 : 1.1), glyphColor(node, colors));
    return;
  }
  const [image, size] = picture;
  const side = r * size;
  ctx.drawImage(image, node.x - side / 2, node.y - side / 2, side, side);
}

function drawMark(ctx, mark, { colors, scale }) {
  ctx.save();
  ctx.globalAlpha = mark.alpha;
  drawRing(ctx, mark, colors);
  drawShape(ctx, mark, colors);
  // Too small on the screen, what is inside could not be read
  if (Icons && mark.r * scale >= 6) drawInside(ctx, mark, colors);
  ctx.restore();
}

function markOf(node, { nodes, scale }) {
  const isForward = !nodes || nodes.has(node.id);
  return {
    node,
    r: Math.max(node.radius, minScreenRadius(node) / scale),
    alpha: (isForward ? 1 : 0.15) * (node.enter ?? 1),
    isSelected: uiState.selectedNodeId === node.id || uiState.selectedArtifactIds.has(node.id),
    isHovered: uiState.hoveredNode === node,
    isTraced: Boolean(nodes) && isForward
  };
}

/** Which names come first where not all have room: what the user points at or chose, the app, the larger. */
function byWeight(a, b) {
  const weight = ({ node, isHovered, isSelected }) =>
    (isHovered ? 8 : 0) + (isSelected ? 4 : 0) + (node.nodeType === 'AI_APPLICATION' ? 2 : 0) + (isFile(node) ? 0 : 1);
  const bytes = ({ node }) => {
    const summary = node.metadata?.summary;
    return (summary ? summary.bytes + (summary.measuredBytes || 0) : node.sizeBytes) || 0;
  };
  return weight(b) - weight(a) || bytes(b) - bytes(a);
}

/** Kinds, sessions and folders carry a thin bar with their share of each risk level. */
function drawRiskBar(ctx, { node, r }, { colors, scale }) {
  const summary = isFile(node) ? null : node.metadata?.summary;
  if (!summary || !(summary.artifactCount > 0)) return;
  const px = 1 / scale;
  const width = Math.max(r * 2, 44 * px);
  let x = node.x - width / 2;
  for (const risk of ['LOW', 'REVIEW', 'HIGH', 'PROTECTED']) {
    const share = (summary.riskCounts?.[risk] || 0) / summary.artifactCount;
    if (share <= 0) continue;
    ctx.fillStyle = colors[risk];
    ctx.fillRect(x, node.y + r + 5 * px, Math.max(px, width * share - px), 3 * px);
    x += width * share;
  }
}

/** The place a line takes, below its mark. */
function boxOfLine(ctx, { node, r }, line, px) {
  const half = (lineWidth(ctx, line) * px) / 2;
  const base = node.y + r + line.base * px;
  return { node, base, left: node.x - half, right: node.x + half, top: base - line.size * px, bottom: base + 2 * px };
}

const meets = (a, b) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

function inkOfLine(line, { node, isSelected }, colors) {
  if (line.quiet) return colors.ink3;
  return isStructural(node) || isSelected ? colors.ink : colors.ink2;
}

/** One line of a mark's label, where it has room. @returns {boolean} whether it was drawn */
function drawLine(ctx, mark, line, taken, { colors, scale }) {
  const px = 1 / scale;
  const box = boxOfLine(ctx, mark, line, px);
  if (!mark.isHovered && !mark.isSelected && taken.some((t) => t.node !== mark.node && meets(box, t))) return false;
  taken.push(box);
  // In screen pixels, as measured. The links pass behind the letters, not through them
  ctx.translate(mark.node.x, box.base);
  ctx.scale(px, px);
  ctx.strokeStyle = colors.surface;
  ctx.lineWidth = 4;
  ctx.strokeText(line.text, 0, 0);
  ctx.fillStyle = inkOfLine(line, mark, colors);
  ctx.fillText(line.text, 0, 0);
  return true;
}

/**
 * Labels last, so no mark lies on one. They keep a constant on-screen size at any zoom, so
 * zoomed out they may meet: then the one that matters less gives way.
 */
function drawLabels(ctx, marks, drawing) {
  const taken = marks.map(({ node, r }) => ({ node, left: node.x - r, right: node.x + r, top: node.y - r, bottom: node.y + r }));
  const drawn = (mark, line, withBar) => {
    ctx.save();
    ctx.globalAlpha = mark.alpha;
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    if (withBar) drawRiskBar(ctx, mark, drawing);
    const fits = drawLine(ctx, mark, line, taken, drawing);
    ctx.restore();
    return fits;
  };
  const labels = marks
    .filter(({ node, isSelected, isHovered, isTraced }) => isStructural(node) || isSelected || isHovered || isTraced || drawing.namesFiles)
    .sort(byWeight)
    .map((mark) => ({ mark, lines: mapLabelLines(mark.node, isStructural(mark.node) || mark.isSelected) }));
  // Every name first, then the totals where there is still room
  const named = labels.filter(({ mark, lines }) => drawn(mark, lines[0], true));
  for (const { mark, lines } of named) if (lines[1]) drawn(mark, lines[1], false);
}

/**
 * Map drawing. Color means cleanup risk and nothing else: files are filled with their risk
 * color, everything structural (app, folders, sessions, tool calls) is drawn in neutral ink.
 * Line style shows how a link is known: solid = recorded, dashed = likely, dotted = unknown.
 */
export function drawGraph(nodes) {
  const canvas = document.getElementById('knowledge-graph-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.width / dpr;
  const height = canvas.height / dpr;
  const { x, y, scale } = uiState.camera;
  const drawing = drawingOf(nodes);

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);
  ctx.translate(width / 2 + x, height / 2 + y);
  ctx.scale(scale, scale);
  for (const edge of uiState.edges) drawLink(ctx, edge, drawing);
  const marks = nodes.map((node) => markOf(node, drawing));
  for (const mark of marks) drawMark(ctx, mark, drawing);
  drawLabels(ctx, marks, drawing);
  ctx.restore();
}
