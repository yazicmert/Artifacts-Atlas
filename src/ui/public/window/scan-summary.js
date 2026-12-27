/** The panel beside the map while nothing is chosen: what the scan found, in numbers. */
import { Icons, iconSvg } from '/window/marks.js';
import { openPermissions } from '/window/permissions.js';
import { uiState } from '/window/state.js';
import { RISK_DOT_CLASS, RISK_LABELS, escapeHtml, formatBytes, pluralize } from '/window/words.js';

// Totals for the finished scan. Sizes are physical (hardlinked data counted once) and come
// from the server.
/* Everything the scan found: listed files plus folders and files that were measured as a
   whole (dependency and Git folders, and files past the file limit). */
export function scanTotalBytes(scan) {
  return (scan?.totalPhysicalBytes || 0) + (scan?.measuredPhysicalBytes || 0);
}

/* Listed files and their size, then what measured folders add. The header and the map's
   root mark both read this way, from the same totals (graph/scan-totals.js), so they match. */
export function totalsLine(fileCount, listedBytes, measuredBytes) {
  return `${pluralize(Number(fileCount || 0), 'file')} · ${formatBytes(listedBytes || 0)}${
    measuredBytes > 0 ? ` + ${formatBytes(measuredBytes)} measured` : ''
  }`;
}

/* What is still in place of the files the scan listed (`totals`, graph/scan-totals.js) */
export function scanTotalsLine(state) {
  const totals = state?.totals;
  return totalsLine(totals?.fileCount, totals?.listedBytes, totals?.measuredBytes);
}

/* Once files were moved, the totals are no longer what the scan found: say both. */
function movedSinceScanNote(scan, totals) {
  if (!totals.movedCount) return '';
  const found = totalsLine(scan?.discoveredArtifactCount, scan?.totalPhysicalBytes, scan?.measuredPhysicalBytes);
  return `<div class="inspector-note">Without the ${pluralize(totals.movedCount, 'file')} you moved to the Quarantine since. The scan found ${escapeHtml(found)}.</div>`;
}

function summarizeScan() {
  const g = uiState.activeState?.graph;
  if (!g) return null;
  const tm = g.treemap || {};
  const totals = uiState.activeState.totals || {};
  // Counts cover every file in the scan, including files that have no mark on the map.
  const countByRisk = { LOW: 0, REVIEW: 0, HIGH: 0, PROTECTED: 0, ...(g.stats.riskCounts || {}) };
  const largest = g.stats.largestArtifact
    ? { label: g.stats.largestArtifact.name, sizeBytes: g.stats.largestArtifact.sizeBytes }
    : null;
  return {
    fileCount: totals.fileCount || 0,
    // The risk bar covers listed files; measured folders have no risk of their own
    totalBytes: totals.listedBytes || 0,
    allBytes: (totals.listedBytes || 0) + (totals.measuredBytes || 0),
    measuredFileCount: totals.measuredFileCount || 0,
    movedNote: movedSinceScanNote(uiState.activeState.scan, totals),
    risks: [
      { key: 'LOW', count: countByRisk.LOW, bytes: tm.reclaimablePhysicalBytes || 0 },
      { key: 'REVIEW', count: countByRisk.REVIEW, bytes: tm.reviewPhysicalBytes || 0 },
      { key: 'HIGH', count: countByRisk.HIGH, bytes: tm.highRiskPhysicalBytes || 0 },
      { key: 'PROTECTED', count: countByRisk.PROTECTED, bytes: tm.protectedOrUncertainPhysicalBytes ?? null }
    ],
    origins: [
      { key: 'VERIFIED', label: 'Recorded by a session', count: g.stats.verifiedArtifactCount },
      { key: 'INFERRED', label: 'Likely from this app', count: g.stats.inferredArtifactCount },
      ...(g.stats.unknownInProjectsCount > 0
        ? [
            { key: 'UNKNOWN', label: 'Unknown, in your project folders', count: g.stats.unknownInProjectsCount },
            { key: 'UNKNOWN', label: 'Unknown, elsewhere', count: g.stats.unknownArtifactCount - g.stats.unknownInProjectsCount }
          ].filter((o) => o.count > 0)
        : [{ key: 'UNKNOWN', label: 'Unknown origin', count: g.stats.unknownArtifactCount }])
    ],
    kinds: [...(tm.byGroup || [])].sort((x, y) => y.bytes - x.bytes),
    sessionCount: g.stats.sessionCount || 0,
    largest
  };
}

// Listed files plus measured dependency folders that commands named as their output
export function likelyPart(listed, measured) {
  return {
    count: (listed?.count || 0) + (measured?.count || 0),
    bytes: (listed?.bytes || 0) + (measured?.bytes || 0)
  };
}

// How much of the listed files can be traced to a session, and so to the prompt that started it
function traceTotalsHtml(costs) {
  if (!costs || !costs.totals || (uiState.activeState?.graph?.stats?.sessionCount || 0) === 0) return '';
  const t = costs.totals;
  const row = (label, part) =>
    part.count > 0
      ? `<div class="kv-item"><span class="kv-key">${escapeHtml(label)}</span><span class="kv-val">${pluralize(part.count, 'file')} · ${formatBytes(part.bytes)}</span></div>`
      : '';
  return `
    <div class="inspector-section">
      <div class="inspector-section-title">Traced to a prompt</div>
      <div class="kv-list">
        ${row('From a session', t.traced)}
        ${row("Likely from a session's commands", likelyPart(t.likely, t.likelyMeasured))}
        ${row('The app as a whole', t.appWide)}
        ${row('Your project files', t.projects)}
      </div>
      <div class="inspector-note">Open Sessions on the map: each is named by the prompt that started it and shows what it cost. Caches, updates and plug-ins belong to the app as a whole, not to one prompt.</div>
    </div>`;
}

// Lines for what was measured but not listed, so the parts add up to the total. With the
// made-with split, measured dependency folders are counted in its rows instead.
function measuredRows(scan, { withBulk = true } = {}) {
  const rows = [];
  const bulkBytes = (scan?.measuredPhysicalBytes || 0) - (scan?.overflow?.physicalBytes || 0);
  const bulkFiles = (scan?.measuredFileCount || 0) - (scan?.overflow?.fileCount || 0);
  if (withBulk && scan?.bulkFolderCount > 0) {
    rows.push(`<div class="kv-item"><span class="kv-key">Dependency and Git folders, measured</span><span class="kv-val">${pluralize(bulkFiles, 'file')} · ${formatBytes(bulkBytes)}</span></div>`);
  }
  if (scan?.overflow?.fileCount > 0) {
    rows.push(`<div class="kv-item"><span class="kv-key">Past the file limit, measured</span><span class="kv-val">${pluralize(scan.overflow.fileCount, 'file')} · ${formatBytes(scan.overflow.physicalBytes)}</span></div>`);
  }
  return rows.join('');
}

// One sentence on what the scan counted inside project folders
function scopeNote(scan) {
  const scope = scan?.scope || {};
  const leftOut = (scope.projectFoldersLeftOut || []).length;
  if (scope.projectFolders) {
    return `Project folders are counted in full${
      scope.dependencyFolders ? ', with dependency and Git folders' : ', without dependency and Git folders'
    }.${leftOut > 0 ? ` ${pluralize(leftOut, 'folder')} too broad to walk (such as the home folder or Documents) ${leftOut === 1 ? 'was' : 'were'} left out.` : ''} They hold your own work.`;
  }
  return "Project folders are your own work. Only files a session's tool calls named are counted there, so this total is smaller than the folders themselves.";
}

/* Where the scan's files came from: made with the app (recorded by write tool calls, or likely
   from commands its sessions ran), the app's own folders, and project folders, which are the
   user's own and not counted as made by the app. The rows add up to the scan's total. */
function madeWithHtml(m) {
  const appName = uiState.activeState.application?.name || 'the app';
  const scan = uiState.activeState.scan;
  // Each part stays on one line; what does not fit goes below it
  const part = (text) => `<span class="kv-part">${text}</span>`;
  const size = (count, bytes) => part(`${pluralize(count, 'file')} · ${formatBytes(bytes)}`);
  const measured = (bytes) => (bytes > 0 ? ` ${part(`(${formatBytes(bytes)} measured)`)}` : '');
  const likelyCount = m.likely.count + (m.likely.measuredFileCount || 0);
  const likelyBytes = m.likely.bytes + (m.likely.measuredBytes || 0);
  const projectCount = m.projects.count + (m.projects.measuredFileCount || 0);
  const projectBytes = m.projects.bytes + (m.projects.measuredBytes || 0);
  // Records that are only recognised link no file (AGENTS.md rule 3): a zero would read as "it wrote nothing"
  const sessions = uiState.activeState.graph?.stats?.sessionCount || 0;
  const uncounted = m.recorded.count === 0 && likelyCount === 0 && sessions > 0 && scan.recognisedSessionCount >= sessions;
  return `<div class="inspector-section">
      <div class="inspector-section-title">Where it is</div>
      <div class="kv-list">
        ${uncounted ? `<div class="kv-item"><span class="kv-key">Made with ${escapeHtml(appName)}</span><span class="kv-val">Not counted</span></div>` : `<div class="kv-item" title="Recorded: files a write tool call of a session names. Likely: files and folders a command a session ran names as its output, such as installs, builds and redirected output."><span class="kv-key">Made with ${escapeHtml(appName)}</span><span class="kv-val">${part(`${formatBytes(m.recorded.bytes)} recorded`)} ${part(`+ ${formatBytes(likelyBytes)} likely`)}</span></div>
        <div class="kv-item"><span class="kv-key kv-sub">Recorded by its tool calls</span><span class="kv-val">${size(m.recorded.count, m.recorded.bytes)}</span></div>
        <div class="kv-item"><span class="kv-key kv-sub">Likely, from commands it ran</span><span class="kv-val">${size(likelyCount, likelyBytes)}${measured(m.likely.measuredBytes)}</span></div>`}
        <div class="kv-item"><span class="kv-key">${escapeHtml(appName)}'s own folders</span><span class="kv-val">${size(m.appData.count, m.appData.bytes)}</span></div>
        <div class="kv-item" title="Your own work. Files here are not counted as made by ${escapeHtml(appName)} unless a session named them."><span class="kv-key">Your project folders</span><span class="kv-val">${size(projectCount, projectBytes)}${measured(m.projects.measuredBytes)}</span></div>
        ${measuredRows(scan, { withBulk: false })}
      </div>
      <div class="inspector-note">${uncounted ? `The records ${escapeHtml(appName)} keeps are recognised, not verified, so the files they name are not counted here. Wrapped and Network show them.` : `Made with ${escapeHtml(appName)} is a lower bound: a command counts only when it names what it makes, and likely is inferred, never recorded. Files in your project folders are not counted as made by it.`} ${escapeHtml(uncounted && !scan?.scope?.projectFolders ? 'Project folders are your own work.' : scopeNote(scan))} <button id="scope-open-permissions-btn" class="link-btn" type="button">Change under Permissions</button></div>
    </div>`;
}

export function renderGlobalInspectorSummary() {
  const box = document.getElementById('inspector-global-stats');
  const sum = summarizeScan();
  if (!sum) return;
  const g = uiState.activeState.graph;

  const share = (bytes) => (sum.totalBytes > 0 ? Math.max(0, (bytes / sum.totalBytes) * 100) : 0);
  const riskRows = sum.risks
    .map(
      (r) => `
        <div class="kv-item">
          <span class="kv-key"><span class="legend-dot ${RISK_DOT_CLASS[r.key]}"></span>${escapeHtml(RISK_LABELS[r.key])}</span>
          <span class="kv-val">${pluralize(r.count, 'file')}${r.bytes === null ? '' : ` · ${formatBytes(r.bytes)}`}</span>
        </div>`
    )
    .join('');
  const originRows = sum.origins
    .map(
      (o) => `
        <div class="kv-item">
          <span class="kv-key"><span class="origin-line origin-${o.key}"></span>${escapeHtml(o.label)}</span>
          <span class="kv-val">${pluralize(o.count, 'file')}</span>
        </div>`
    )
    .join('');
  const kindRows = sum.kinds
    .map(
      (k) => `
        <div class="kv-item">
          <span class="kv-key">${iconSvg(Icons.forArtifactType(k.artifactType), 14)}${escapeHtml(k.label)}</span>
          <span class="kv-val">${pluralize(k.artifactCount, 'file')} · ${formatBytes(k.bytes)}</span>
        </div>`
    )
    .join('');

  box.innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-title">This scan</div>
      <div class="scan-total">
        <span class="scan-total-value">${formatBytes(sum.allBytes)}</span>
        <span class="scan-total-meta">${pluralize(sum.fileCount, 'file')}${sum.measuredFileCount > 0 ? ` listed, ${sum.measuredFileCount.toLocaleString('en-US')} measured` : ''} · ${pluralize(sum.sessionCount, 'session')}</span>
      </div>
      <div class="scan-share-bar" role="img" aria-label="Share of disk space by cleanup risk">
        <span class="dot-safe" style="width:${share(sum.risks[0].bytes)}%"></span>
        <span class="dot-review" style="width:${share(sum.risks[1].bytes)}%"></span>
        <span class="dot-high" style="width:${share(sum.risks[2].bytes)}%"></span>
      </div>
      ${sum.movedNote}
    </div>
    ${
      g.stats.madeWith
        ? madeWithHtml(g.stats.madeWith)
        : g.stats.scopeTotals
        ? `<div class="inspector-section">
      <div class="inspector-section-title">Where it is</div>
      <div class="kv-list">
        <div class="kv-item"><span class="kv-key">${escapeHtml(uiState.activeState.application?.name || 'App')}'s own folders</span><span class="kv-val">${pluralize(g.stats.scopeTotals.appData.count, 'file')} · ${formatBytes(g.stats.scopeTotals.appData.bytes)}</span></div>
        <div class="kv-item"><span class="kv-key">In project folders</span><span class="kv-val">${pluralize(g.stats.scopeTotals.projects.count, 'file')} · ${formatBytes(g.stats.scopeTotals.projects.bytes)}</span></div>
        ${measuredRows(uiState.activeState.scan)}
      </div>
      <div class="inspector-note">${escapeHtml(scopeNote(uiState.activeState.scan))} <button id="scope-open-permissions-btn" class="link-btn" type="button">Change under Permissions</button></div>
    </div>`
        : ''
    }
    ${traceTotalsHtml(uiState.activeState.promptCosts)}
    <div class="inspector-section">
      <div class="inspector-section-title">By cleanup risk</div>
      <div class="kv-list">${riskRows}</div>
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">By origin</div>
      <div class="kv-list">${originRows}</div>
    </div>
    <div class="inspector-section">
      <div class="inspector-section-title">By kind</div>
      <div class="kv-list">${kindRows}</div>
    </div>
    ${
      sum.largest
        ? `<div class="inspector-section">
            <div class="inspector-section-title">Largest file</div>
            <div class="kv-list"><div class="kv-item">
              <span class="kv-key kv-key-wrap">${escapeHtml(sum.largest.label)}</span>
              <span class="kv-val">${formatBytes(sum.largest.sizeBytes)}</span>
            </div></div>
          </div>`
        : ''
    }
  `;
  const scopeBtn = document.getElementById('scope-open-permissions-btn');
  if (scopeBtn) {
    scopeBtn.addEventListener('click', () => {
      uiState.pendingScan = null;
      openPermissions();
    });
  }
}
