/** What the window knows and shows now. Every part reads it; it is written where something changes. */
export const uiState = {
  bootstrap: null,
  activeState: null,
  // The Quarantine as the server sums it up (totals, scheduled cleanups, newest entries)
  quarantine: null,
  selectedNodeId: null,
  selectedArtifactIds: new Set(),
  activeTrace: null,
  focusMode: false,
  searchQuery: '',
  filterConfidence: 'ALL',
  filterRisk: 'ALL',
  activeTab: 'graph', // 'graph' | 'treemap' | 'quarantine'
  treemapGroupBy: 'byGroup',
  sizesQuery: '',
  sizesOrder: 'bytes',
  sizesRow: null,
  pendingBundlePath: null,
  pendingWorkspacePath: '',
  pendingReview: null,
  allowHighRiskSingleOverride: false,
  // Canvas graph camera & physics
  camera: { x: 0, y: 0, scale: 0.72 },
  nodes: [],
  edges: [],
  hoveredNode: null,
  draggingNode: null,
  isPanning: false,
  panStart: { x: 0, y: 0 },
  animTick: 0,
  // The map level being shown (see src/graph/map-levels.js)
  mapLevel: null
};
