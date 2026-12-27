/** The Sizes view: what takes the space, row by row, and what a row consists of. */
import { sizeRows } from '/sizes-list.js';
import { apiRequest } from '/window/api.js';
import { clearNodeSelection, selectNodeInGraph } from '/window/details.js';
import { loadMapLevel } from '/window/map.js';
import { Icons, iconSvg } from '/window/marks.js';
import { showDetailsBeside } from '/window/network.js';
import { fileRowHtml, loadSessionLabels } from '/window/search.js';
import { selectByDescription } from '/window/selection.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { RISK_DOT_CLASS, RISK_LABELS, escapeHtml, formatBytes, pluralize, shortPath } from '/window/words.js';

export function renderTreemapView() {
  const tm = uiState.activeState?.graph?.treemap;
  if (!tm) return;

  const keepBytes = tm.highRiskPhysicalBytes + tm.protectedOrUncertainPhysicalBytes;
  const shares = [
    ['dot-safe', tm.reclaimablePhysicalBytes, 'Safe to remove'],
    ['dot-review', tm.reviewPhysicalBytes, 'Review first'],
    ['dot-high', keepBytes, 'High risk or protected']
  ].filter(([, bytes]) => bytes > 0);

  const strip = document.getElementById('treemap-summary-strip');
  strip.innerHTML = `
    <div class="size-totals">
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.totalPhysicalBytes)}</span>
        <span class="metric-label">${uiState.activeState?.scan?.measuredPhysicalBytes > 0 ? `Listed files (plus ${formatBytes(uiState.activeState.scan.measuredPhysicalBytes)} measured)` : 'Total'}</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.reclaimablePhysicalBytes)}</span>
        <span class="badge badge-LOW">Safe to remove</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(tm.reviewPhysicalBytes)}</span>
        <span class="badge badge-REVIEW">Review first</span>
      </div>
      <div class="size-total">
        <span class="metric-value">${formatBytes(keepBytes)}</span>
        <span class="badge badge-HIGH">High risk or protected</span>
      </div>
    </div>
    <div class="risk-share-bar" role="img" aria-label="Share of disk space by risk">
      ${shares
        .map(
          ([cls, bytes, label]) =>
            `<span class="${cls}" style="flex:${bytes} 1 0" title="${label}: ${formatBytes(bytes)}"></span>`
        )
        .join('')}
    </div>
  `;

  const grid = document.getElementById('treemap-grid-container');
  grid.innerHTML = '';

  const all = tm[uiState.treemapGroupBy] || tm.byGroup || [];
  const maxBytes = Math.max(1, ...all.map((c) => c.bytes));

  // Sessions are named by their prompt, as on the map (labels come with the sessions level)
  const sessionLabels = uiState.treemapGroupBy === 'bySession' ? uiState.sessionLabels || null : null;
  if (uiState.treemapGroupBy === 'bySession' && !uiState.sessionLabels) {
    loadSessionLabels().then(() => {
      if (uiState.treemapGroupBy === 'bySession') renderTreemapView();
    });
  }

  const named = all.map((c) => (sessionLabels && sessionLabels.has(c.id) ? { ...c, label: sessionLabels.get(c.id) } : c));
  const cells = sizeRows(named, { query: uiState.sizesQuery, order: uiState.sizesOrder });
  if (!cells.length && all.length) grid.innerHTML = `<p class="insight-quiet">Nothing in this list has “${escapeHtml(uiState.sizesQuery)}”.</p>`;

  // The first row stands beside the list until another is chosen
  if (!cells.some((c) => c.id === uiState.sizesRow)) uiState.sizesRow = cells[0]?.id ?? null;
  showSizeDetails(cells.find((c) => c.id === uiState.sizesRow) || null);

  cells.forEach((cell) => {
    const risk = cell.riskCategory || 'REVIEW';
    const tile = document.createElement('div');
    tile.className = 'treemap-tile';
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      tile.click();
    });
    tile.title = `${cell.label}: ${formatBytes(cell.bytes)} · ${RISK_LABELS[risk] || ''}`;
    tile.innerHTML = `
      <div class="size-row-label">
        <div class="size-row-name">${
          cell.artifactType ? iconSvg(Icons.forArtifactType(cell.artifactType), 15) : ''
        }${escapeHtml(cell.label)}</div>
        <div class="size-row-count">${pluralize(cell.artifactCount, 'file')}</div>
      </div>
      <div class="size-row-track">
        <div class="size-row-bar ${RISK_DOT_CLASS[risk] || 'dot-review'}" style="width:${Math.max(0.5, (cell.bytes / maxBytes) * 100)}%"></div>
      </div>
      <div class="size-row-value">${formatBytes(cell.bytes)}</div>
    `;

    // Clicking a row shows beside the list what it consists of
    const chosen = cell.id === uiState.sizesRow;
    tile.classList.toggle('is-chosen', chosen);
    tile.setAttribute('aria-pressed', String(chosen));
    tile.addEventListener('click', () => {
      showDetailsBeside(false);
      uiState.sizesRow = cell.id;
      for (const other of grid.querySelectorAll('.treemap-tile')) {
        other.classList.toggle('is-chosen', other === tile);
        other.setAttribute('aria-pressed', String(other === tile));
      }
      showSizeDetails(cell);
    });

    grid.appendChild(tile);
  });
}

/* Beside the list of Sizes: what the chosen row consists of, its largest files, and the way to
   them on the map. Only the row asked for last is shown. */
let sizeDetailsRequest = 0;

async function showSizeDetails(cell) {
  const request = ++sizeDetailsRequest;
  const box = document.getElementById('size-details');
  if (uiState.activeTab !== 'treemap') return;
  if (!cell) {
    box.innerHTML = '';
    return;
  }
  const groupBy = uiState.treemapGroupBy;
  let row;
  try {
    row = await apiRequest('/api/sizes/row', 'POST', { groupBy, cellId: cell.id });
  } catch (err) {
    if (request === sizeDetailsRequest) box.innerHTML = `<h3>${escapeHtml(cell.label)}</h3><p class="insight-quiet">Its files could not be read: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (request !== sizeDetailsRequest) return;
  const all = uiState.activeState?.graph?.treemap?.totalPhysicalBytes || 0;
  const share = all > 0 ? (row.bytes / all) * 100 : 0;
  const risks = ['LOW', 'REVIEW', 'HIGH', 'PROTECTED'].filter((r) => row.risks[r]);
  box.innerHTML = `
    <h3>${escapeHtml(cell.label)}</h3>
    ${cell.path ? `<p class="search-row-path mono" title="${escapeHtml(cell.path)}">${escapeHtml(shortPath(cell.path))}</p>` : ''}
    <div class="scan-total">
      <span class="scan-total-value">${formatBytes(row.bytes)}</span>
      <span class="scan-total-meta">${pluralize(row.total, 'file')} · ${share > 0 && share < 1 ? 'less than 1' : Math.round(share)}% of the listed files' size</span>
    </div>
    <div class="scan-share-bar" role="img" aria-label="Share of its space by cleanup risk">
      ${risks.map((r) => `<span class="${RISK_DOT_CLASS[r]}" style="flex:${row.risks[r].bytes} 1 0"></span>`).join('')}
    </div>
    <div class="kv-list">${risks
      .map((r) => `<div class="kv-item"><span class="kv-key"><span class="legend-dot ${RISK_DOT_CLASS[r]}"></span>${escapeHtml(RISK_LABELS[r])}</span><span class="kv-val">${pluralize(row.risks[r].count, 'file')} · ${formatBytes(row.risks[r].bytes)}</span></div>`)
      .join('')}</div>
    <div class="size-details-actions">
      <button type="button" class="secondary-btn" data-select>Select ${row.total === 1 ? 'Its File' : 'Its Files'}</button>
      <button type="button" class="link-btn" data-map>Show on Map</button>
    </div>
    <div class="inspector-section-title">${row.results.length < row.total ? `Its ${row.results.length} largest files` : row.total === 1 ? 'Its file' : 'Its files'}</div>
    <div>${row.results.map(fileRowHtml).join('')}</div>`;
  const select = async () => {
    try {
      const count = await selectByDescription({ kind: 'cell', groupBy, cellId: cell.id });
      showToast(`Selected ${pluralize(count, 'file')} in ${cell.label}.`);
    } catch (err) {
      showToast(`Could not select files: ${err.message}`);
    }
  };
  box.querySelector('[data-select]').addEventListener('click', select);
  box.querySelector('[data-map]').addEventListener('click', async () => {
    uiState.switchTab('graph');
    const levelId =
      groupBy === 'byGroup'
        ? `group:${cell.id}`
        : groupBy === 'bySession' && !cell.id.startsWith('__')
          ? `session:${cell.id}`
          : groupBy === 'byFolder' && cell.path
            ? `dir:all::${cell.path}`
            : null;
    if (levelId) await loadMapLevel(levelId);
    else clearNodeSelection();
    await select();
  });
  box.querySelectorAll('.search-row').forEach((el) => el.addEventListener('click', () => selectNodeInGraph(row.results[Number(el.dataset.index)])));
}
