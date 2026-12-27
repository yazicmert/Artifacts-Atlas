/** Cards of Insights: growth, worktrees, build outputs, identical files, files past the limit. */
import { brandLogo, logoFor } from '/window/marks.js';
import { escapeHtml, fileManagerName, formatArtifactTypeLabelClient, formatBytes, formatDate, pluralize, shortPath, signedBytes } from '/window/words.js';

const GROWTH_REASONS = {
  FIRST_SCAN: 'This is the first scan of this app. The next one will show what changed.',
  DIFFERENT_SCOPE: 'The last scan counted different folders (a permission changed, or this version reads more places), so the totals are not comparable.',
  CANCELLED: 'This scan was stopped before the end.',
  OTHER_APPLICATION: 'The last scan was of another app.'
};

/* A small line of the totals of earlier comparable scans. Ink only: color means risk. */
function sparklineSvg(points) {
  if (!points || points.length < 2) return '';
  const w = 220;
  const h = 44;
  const values = points.map((p) => p.bytes);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const xy = values.map((v, i) => [Math.round((i / (values.length - 1)) * (w - 4)) + 2, Math.round(h - 4 - ((v - min) / span) * (h - 8))]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return `<svg class="sparkline" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Total size over the last ${points.length} scans"><path d="${d}" /><circle cx="${lx}" cy="${ly}" r="2.5" /></svg>`;
}

export function insightCard(title, body, { wide = false, id = '' } = {}) {
  return `<section class="insight-card${wide ? ' insight-card-wide' : ''}"${id ? ` id="${id}"` : ''}><h3 class="insight-title">${escapeHtml(title)}</h3>${body}</section>`;
}

export function growthCardHtml(growth) {
  if (!growth) return '';
  if (!growth.comparable) {
    return insightCard('Since the last scan', `<p class="insight-quiet">${escapeHtml(GROWTH_REASONS[growth.reason] || 'Nothing to compare yet.')}</p>${sparklineSvg(growth.history)}`);
  }
  const kinds = (growth.kinds || [])
    .slice(0, 4)
    .map((k) => `<div class="insight-row"><span>${escapeHtml(formatArtifactTypeLabelClient(k.artifactType))}</span><span class="insight-num">${signedBytes(k.deltaBytes)}</span></div>`)
    .join('');
  const sessions = (growth.sessions || [])
    .slice(0, 3)
    .map((s) => `<div class="insight-row"><span class="insight-ellipsis">${escapeHtml(s.label || 'Session')}${s.isNew ? ' <span class="insight-tag">new</span>' : ''}</span><span class="insight-num">${signedBytes(s.deltaBytes)}</span></div>`)
    .join('');
  return insightCard(
    'Since the last scan',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${signedBytes(growth.deltaBytes)}</div>
         <div class="insight-meta">since ${escapeHtml(formatDate(growth.previousScannedAt))}${growth.deltaFiles === null ? '' : ` · ${growth.deltaFiles >= 0 ? '+' : '−'}${Math.abs(growth.deltaFiles).toLocaleString('en-US')} files`}</div>
         ${sparklineSvg(growth.history)}
         <button type="button" class="link-btn" data-changed-files>Show New and Changed Files</button>
       </div>
       <div>
         ${kinds ? `<div class="insight-subtitle">By kind</div>${kinds}` : ''}
         ${sessions ? `<div class="insight-subtitle">Sessions that grew</div>${sessions}` : ''}
         ${
           growth.totalsOnly
             ? '<p class="insight-quiet">A scan reached the file limit, so only the total is compared. It is complete: files past the limit are measured. The breakdown by kind and session covers listed files only and is left out.</p>'
             : !kinds && !sessions
               ? '<p class="insight-quiet">Nothing was added or removed since then.</p>'
               : ''
         }
       </div>
     </div>`
  );
}

export function worktreesCardHtml(data) {
  if (!data || data.worktreeCount === 0) return '';
  const atLeast = data.lowerBound ? 'at least ' : '';
  const sessionsLine = (sessions) => {
    const list = sessions || [];
    if (list.length === 0) return '';
    const titles = list.map((s) => s.title).filter(Boolean).slice(0, 2);
    if (titles.length === 0) return `${pluralize(list.length, 'session')} worked here.`;
    return `Sessions: ${titles.map((t) => `“${t}”`).join(', ')}${list.length > titles.length ? ` and ${list.length - titles.length} more` : ''}.`;
  };
  const gitLine = (w) => {
    if (!w.isGitWorktree) return 'No longer a Git worktree.';
    if (!w.git) return data.gitMetadataRead ? '' : 'Branch shown with Dependency and Git folders allowed.';
    if (w.git.registered === false) return 'Git no longer lists it.';
    if (!w.git.branch) return w.git.detached ? 'No branch (detached).' : '';
    return `${w.git.branch} · ${w.git.branchExists ? 'branch still in the repository' : 'branch no longer in the repository'}.`;
  };
  const rows = data.worktrees
    .map(
      (w) => `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(w.name)}</span><span class="insight-num">${atLeast}${formatBytes(w.bytes)}</span></div>
        <div class="leftover-facts">${escapeHtml([`${pluralize(w.fileCount, 'file')}${w.newestChange ? `, changed ${formatDate(w.newestChange)}` : ''}.`, gitLine(w), sessionsLine(w.sessions)].filter(Boolean).join(' '))}</div>
        <div class="leftover-actions">
          <button class="link-btn" type="button" data-reveal="${escapeHtml(w.id)}" data-label="${escapeHtml(w.name)}">Show in ${fileManagerName()}</button>
          ${w.buildOutputs.count > 0 ? `<button class="link-btn" type="button" data-select-build="${escapeHtml(w.id)}">Select build outputs · ${formatBytes(w.buildOutputs.bytes)}</button>` : ''}
          ${w.removeCommand ? `<button class="link-btn" type="button" data-command="${escapeHtml(w.removeCommand)}">Git command to remove it</button>` : ''}
        </div>
        <div class="command-box hidden"></div>
      </div>`
    )
    .join('');
  return insightCard(
    `Worktrees · ${data.worktreeCount}`,
    `<p class="insight-quiet">Second copies of a project that sessions work in. Whether a branch was merged or has unsaved work can only be checked with Git, which this app never runs, so a worktree is never moved as a whole.</p>
     ${rows}
     ${data.worktreeCount > data.worktrees.length ? `<p class="insight-quiet">The ${data.worktrees.length} largest of ${data.worktreeCount}.</p>` : ''}`,
    { wide: true }
  );
}

export function buildOutputsCardHtml(data) {
  if (!data || data.buildProjectCount === 0) return '';
  const rows = data.buildProjects
    .map(
      (b) => `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(b.name)}</span><span class="insight-num">${formatBytes(b.bytes)}</span></div>
        <div class="leftover-facts">${escapeHtml(`${pluralize(b.count, 'file')}.`)} ${
          b.manifest
            ? `${brandLogo(logoFor('forBuildFile', b.manifest))}${escapeHtml(`${b.manifest} next to it: usually rebuilt with ${b.rebuild}.`)}`
            : escapeHtml('No build file next to it; check how it was made first.')
        }</div>
        <div class="leftover-actions">
          <button class="link-btn" type="button" data-reveal="${escapeHtml(b.id)}" data-label="${escapeHtml(b.name)}">Show in ${fileManagerName()}</button>
          <button class="link-btn" type="button" data-select-build="${escapeHtml(b.id)}">Select for review</button>
        </div>
      </div>`
    )
    .join('');
  return insightCard(`Build outputs · ${data.buildProjectCount} ${data.buildProjectCount === 1 ? 'project' : 'projects'}`, rows);
}

export function copiesCardHtml(copies) {
  const intro = '<p class="insight-quiet">Files with exactly the same content in different places. Listed files of 64 KB or more are compared by reading them; nothing is changed.</p>';
  if (!copies || copies.status === 'idle' || copies.status === 'cancelled' || copies.status === 'failed') {
    return insightCard(
      'Identical files',
      `${intro}${copies?.status === 'failed' ? '<p class="insight-quiet">The last search stopped with an error.</p>' : ''}<button id="copies-start-btn" class="secondary-btn" type="button">Find Identical Files</button>`,
      { id: 'copies-card' }
    );
  }
  if (copies.status === 'running') {
    const pct = copies.progress.totalBytes > 0 ? Math.min(100, Math.round((copies.progress.doneBytes / copies.progress.totalBytes) * 100)) : 0;
    return insightCard(
      'Identical files',
      `${intro}<div class="progress-line" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
       <div class="insight-meta">Comparing ${formatBytes(copies.progress.totalBytes)} of same-sized files · ${pct}%</div>
       <button id="copies-cancel-btn" class="ghost-btn" type="button">Stop</button>`,
      { id: 'copies-card' }
    );
  }
  const r = copies.result;
  if (!r || r.groupCount === 0) {
    return insightCard('Identical files', `<p class="insight-quiet">No two listed files of 64 KB or more have the same content.</p><button id="copies-start-btn" class="link-btn" type="button">Search again</button>`, { id: 'copies-card' });
  }
  const groups = r.groups
    .slice(0, 8)
    .map((g) => {
      const keeper = g.files.find((f) => f.id === g.keeperId);
      return `<div class="leftover-row">
        <div class="leftover-head"><span class="leftover-name">${escapeHtml(g.name)}</span><span class="insight-num">${g.files.length} × ${formatBytes(g.sizeBytes)}</span></div>
        <div class="leftover-facts">Keeps <span class="mono">${escapeHtml(shortPath(keeper.path))}</span>${keeper.risk === 'PROTECTED' ? ' (protected)' : keeper.inProject ? ' (in a project)' : ' (the oldest)'}.</div>
        <div class="leftover-actions"><button class="link-btn" type="button" data-select-copies="${escapeHtml(g.id)}">Select the other ${pluralize(g.files.length - 1, 'copy', 'copies')}</button></div>
      </div>`;
    })
    .join('');
  return insightCard(
    'Identical files',
    `<div class="insight-figure">${formatBytes(r.duplicateBytes)}</div>
     <div class="insight-meta">in copies beyond one of each · ${pluralize(r.groupCount, 'group')}</div>
     ${groups}
     <div class="leftover-actions insight-actions">
       <button class="secondary-btn" type="button" data-select-copies="*">Select All But One in Every Group</button>
       <button id="copies-start-btn" class="link-btn" type="button">Search again</button>
     </div>
     <p class="insight-quiet">Whether a copy is still needed is your call: every selected file is reviewed before it moves, and protected copies are never selected.</p>`,
    { wide: true, id: 'copies-card' }
  );
}

export function pastLimitCardHtml(scan) {
  const o = scan?.overflow;
  if (!o || !(o.fileCount > 0)) return '';
  return insightCard(
    'Past the file limit',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(o.physicalBytes)}</div>
         <div class="insight-meta">${pluralize(o.fileCount, 'file')} counted, not listed, so they cannot be selected</div>
         <button class="link-btn insight-link" type="button" id="insights-open-overflow">Open on the map</button>
       </div>
       <div>
         <div class="insight-subtitle">Largest folders</div>
         ${(o.folders || [])
           .slice(0, 5)
           .map((f) => `<div class="insight-row"><span class="insight-ellipsis mono">${escapeHtml(shortPath(f.path))}</span><span class="insight-num">${formatBytes(f.physicalBytes)}</span></div>`)
           .join('')}
       </div>
     </div>`
  );
}
