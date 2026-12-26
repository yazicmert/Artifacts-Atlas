/** What stands on the map: a mark for each file, and one for each folder, kind or session that holds many. */
import { EdgeType, NodeType, ProvenanceConfidence, RiskCategory } from '../../models/entities.js';
import { fromPathKey } from '../../platform/path-keys.js';

const RING = 250;
const between = (low, value, high) => Math.max(low, Math.min(high, value));

export const filesText = (count) => `${count.toLocaleString('en-US')} ${count === 1 ? 'file' : 'files'}`;

export function fileNode(file) {
  return {
    id: file.id,
    nodeType: NodeType.ARTIFACT,
    label: file.name,
    subtitle: file.artifactType,
    sizeBytes: file.sizeBytes,
    confidence: file.provenanceConfidence,
    riskCategory: file.cleanupClassification,
    artifactType: file.artifactType,
    radius: between(9, 6 + Math.log10(Math.max(file.sizeBytes, 100)) * 1.6, 18),
    metadata: file
  };
}

/** A mark that stands for many files. With `drillId` it opens that level. */
export function summaryNode({ id, nodeType = NodeType.FOLDER, label, summary, drillId = null, artifactType = null, extra = {} }) {
  return {
    id,
    nodeType,
    label,
    subtitle: filesText(summary.artifactCount),
    sizeBytes: summary.bytes,
    confidence: ProvenanceConfidence.VERIFIED,
    riskCategory: summary.riskCategory,
    artifactType,
    radius: between(15, 6 + Math.log10(Math.max(summary.bytes, 1000)) * 3, 34),
    drillId,
    // Folder keys are '/'-separated; the details panel shows the real path
    metadata: { summary, ...extra, ...(extra.path ? { path: fromPathKey(extra.path) } : {}) }
  };
}

/** The scanned app in the middle of the top level. */
export function appNode(app, summary) {
  if (!app) return summaryNode({ id: 'all', label: 'All files', summary });
  return {
    id: app.id,
    nodeType: NodeType.AI_APPLICATION,
    label: app.name,
    subtitle: filesText(summary.artifactCount),
    sizeBytes: 0,
    confidence: ProvenanceConfidence.VERIFIED,
    riskCategory: RiskCategory.PROTECTED,
    radius: 30,
    metadata: { ...app, summary }
  };
}

/** Places on a ring, every other one further out when there are many: the order, and a fallback for the window. */
function onRing(node, i, all) {
  const angle = (i / all.length) * Math.PI * 2 - Math.PI / 2;
  const radius = RING + (all.length > 18 && i % 2 ? 70 : 0);
  return Object.assign(node, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
}

const linkTo = (center) => (child) => ({
  id: `lvl:${child.id}->${center.id}`,
  sourceId: child.id,
  targetId: center.id,
  edgeType: EdgeType.CONTAINS,
  confidence: child.linkConfidence || child.confidence
});

/** A level: what is looked at in the middle, and what it holds around it. */
export function levelOf({ center, children, breadcrumb, note = null, path = null, ...level }) {
  const [top] = breadcrumb;
  return {
    title: breadcrumb.at(-1).title,
    breadcrumb,
    note,
    path,
    // Which grouping of the top level this one belongs to, so the control on the map can show it
    grouping: top.id.startsWith('root:') ? top.id.slice(5) : 'kind',
    ...level,
    nodes: [Object.assign(center, { pinned: true, x: 0, y: 0, drillId: null }), ...children.map(onRing)],
    edges: children.map(linkTo(center))
  };
}

/** The first `limit` marks, and a sentence when there are more. */
export function firstOf(marks, limit, sentence) {
  const shown = marks.slice(0, limit);
  return { shown, note: marks.length > limit ? sentence(shown.length, marks.length.toLocaleString('en-US')) : null };
}

export const largestFirst = (marks) => marks.sort((a, b) => b.sizeBytes - a.sizeBytes);
