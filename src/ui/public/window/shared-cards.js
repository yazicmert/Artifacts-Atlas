/** Cards of Insights on what other tools have a part in: AI extensions, shared projects, shared caches. */
import { segmentedBarHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { brandLogo, extensionLogo, logoFor } from '/window/marks.js';
import { uiState } from '/window/state.js';
import { escapeHtml, fileManagerName, formatBytes, formatDate, nameList, pluralize, shortPath } from '/window/words.js';

/* What each AI extension of VS Code (or an editor built on it) left: the extension itself, what
   it stores, its chats and logs, versions the editor replaced, and where its sessions are when
   they are kept outside the editor. */
function extensionRowHtml(e, largest) {
  const places = e.places.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(' · ');
  const meta = [pluralize(e.count, 'file'), e.sessions ? pluralize(e.sessions, 'conversation') : '', e.newestChange ? `last changed ${formatDate(e.newestChange)}` : ''].filter(Boolean).join(' · ');
  const old = e.old
    ? `<span class="suggestion-meta">${pluralize(e.old.versions.length, 'earlier version')} the editor no longer uses: ${formatBytes(e.old.bytes)} (${e.old.versions.slice(0, 4).map((v) => escapeHtml(v)).join(', ')}${e.old.versions.length > 4 ? ', …' : ''})</span>`
    : '';
  const elsewhere = e.elsewhere
    ? `<span class="suggestion-meta">${e.elsewhere.included ? 'Its own folder' : 'Its sessions are kept in'} <span class="mono">${escapeHtml(shortPath(e.elsewhere.folder))}</span>${e.elsewhere.included ? ' is part of this scan, with the sessions started outside the editor.' : ', outside the editor, and are not counted here.'}</span>`
    : '';
  return `
    <div class="suggestion-row review-group-row">
      <span class="suggestion-main">
        <span class="suggestion-folder"><strong>${extensionLogo(e.key)}${escapeHtml(e.name)}</strong>${e.status === 'not-installed' ? ' <span class="extension-tag">No longer installed</span>' : ''}</span>
        <span class="suggestion-meta">${escapeHtml(meta)}</span>
        <span class="suggestion-meta">${escapeHtml(places)}</span>
        ${old}
        ${elsewhere}
        <span class="suggestion-bar"><span style="width:${Math.max(2, Math.round((e.bytes / largest) * 100))}%"></span></span>
        <span class="review-group-actions">
          ${e.old?.movable ? `<button class="secondary-btn" type="button" data-extension-old="${escapeHtml(e.key)}">Move Earlier Versions to Quarantine…</button>` : ''}
          ${e.elsewhere ? `<button class="${e.elsewhere.included ? 'link-btn' : 'secondary-btn'}" type="button" data-extension-home="${escapeHtml(e.key)}" data-add="${e.elsewhere.included ? '' : '1'}">${e.elsewhere.included ? 'Leave Its Folder Out' : 'Add to the Scan'}</button>` : ''}
          <button class="link-btn" type="button" data-extension-map="${escapeHtml(e.key)}">Show on the Map</button>
        </span>
      </span>
      <span class="insight-num">${formatBytes(e.bytes)}</span>
    </div>`;
}

export function extensionsCardHtml(x) {
  if (!x) return '';
  const rest = [
    x.other.count ? `${pluralize(x.other.extensions, 'other extension')}: ${formatBytes(x.other.bytes)}` : '',
    x.editor.count ? `the editor itself: ${formatBytes(x.editor.bytes)}` : ''
  ].filter(Boolean).join(' · ');
  if (!x.extensions.length) {
    return uiState.activeState?.isEditor
      ? insightCard('AI extensions', `<p class="insight-quiet">No AI extension Artifact Atlas knows left files in this editor.${rest ? ` Counted apart: ${escapeHtml(rest)}.` : ''}</p>`, { wide: true })
      : '';
  }
  const largest = Math.max(...x.extensions.map((e) => e.bytes), 1);
  return insightCard(
    'AI extensions',
    `<div class="insight-split">
       <div>
         <div class="insight-figure">${formatBytes(x.extensions.reduce((s, e) => s + e.bytes, 0))}</div>
         <div class="insight-meta">${pluralize(x.extensions.length, 'AI extension')} left files in this editor${x.extensions.some((e) => e.elsewhere?.included) ? ' and in folders of their own' : ''}</div>
       </div>
       <div><p class="insight-quiet">Told apart by the folder each file is in.${rest ? ` Counted apart: ${escapeHtml(rest)}.` : ''}</p></div>
     </div>
     <div class="suggestion-list">${x.extensions.map((e) => extensionRowHtml(e, largest)).join('')}</div>`,
    { wide: true }
  );
}

/* Projects this app shares with other AI apps the user added: each file once, by who wrote it
   (src/graph/peer-links.js). A file several wrote is not split: whose bytes are whose is not recorded. */
export function sharedProjectsCardHtml(x) {
  const state = uiState.activeState;
  const known = state?.peerApps || [];
  const app = state?.application?.name || 'This app';
  const missing = state?.isDemoEnvironment ? [] : known.filter((p) => !p.included);
  const read = state?.isDemoEnvironment ? [] : known.filter((p) => p.included);
  const addButtons = missing.map((p) => `<button class="secondary-btn" type="button" data-peer-app="${escapeHtml(p.key)}" data-add="1">Add ${escapeHtml(p.name)}</button>`).join('');
  const leaveButtons = read.map((p) => `<button class="link-btn" type="button" data-peer-app="${escapeHtml(p.key)}">Stop Reading ${escapeHtml(p.name)}</button>`).join('');
  const actions = addButtons || leaveButtons ? `<div class="settings-actions">${addButtons}${leaveButtons}</div>` : '';
  if (!x) {
    if (!missing.some((p) => p.inProjects)) return '';
    const names = nameList(missing.map((p) => p.name));
    return insightCard('Shared projects', `<p class="insight-quiet">Which files in your projects ${escapeHtml(names)} wrote is not known to this scan. Add ${missing.length === 1 ? 'it' : 'them'} to tell apart projects you use with ${escapeHtml(app)} too. Only file paths and times are kept from the session records, never a prompt.</p>${actions}`, { wide: true });
  }
  const others = x.apps.map((a) => a.name);
  if (!x.projects.length && !state?.workspaces?.length) {
    return insightCard('Shared projects', `<p class="insight-quiet">The projects here are known only from recognised records, so their files are not counted. Network shows the files several apps changed.</p>${actions}`, { wide: true });
  }
  if (!x.projects.length) {
    return insightCard('Shared projects', `<p class="insight-quiet">No project that both ${escapeHtml(app)} and ${escapeHtml(nameList(others, 'disjunction'))} worked in was found.</p>${actions}`, { wide: true });
  }
  // One colour per app in every row, whatever is missing from it
  const partsOf = (r) =>
    [
      { name: `Only ${app}`, slot: 1, ...r.own },
      ...x.apps.map((a, i) => ({ name: `Only ${a.name}`, slot: i > 1 ? 1 : 2, striped: i > 0, ...r.peers[a.key] })),
      { name: x.apps.length > 1 ? 'More than one of them' : 'Both', slot: 3, ...r.several },
      ...(r.none ? [{ name: 'No record of either', slot: 'other', ...r.none }] : [])
    ].map((p) => (p.name === 'No record of either' && x.apps.length > 1 ? { ...p, name: 'No record of any' } : p));
  const bar = (r, label) => segmentedBarHtml(partsOf(r).filter((p) => p.bytes > 0).map((p) => ({ name: p.name, slot: p.slot, striped: p.striped, value: p.bytes, figure: formatBytes(p.bytes) })), { label, unit: '' });
  const table = (r) =>
    partsOf(r)
      .filter((p) => p.count > 0)
      .map((p) => `<div class="insight-row"><span class="shared-part"><span class="viz-swatch viz-s-${p.slot}${p.striped ? ' viz-striped' : ''}"></span>${escapeHtml(p.name)}</span><span class="insight-num">${formatBytes(p.bytes)} <span class="insight-quiet">${pluralize(p.count, 'file')}</span></span></div>`)
      .join('');
  const rows = x.projects
    .slice(0, 12)
    .map((r) => {
      const sessions = [`${pluralize(r.sessions, 'session')} of ${app}`, ...x.apps.map((a) => `${r.peerSessions[a.key].toLocaleString('en-US')} of ${a.name}`)].join(', ');
      return `<details class="shared-project"${x.projects.length === 1 ? ' open' : ''}><summary><span class="shared-project-name"><strong>${escapeHtml(r.name)}</strong> <span class="mono">${escapeHtml(shortPath(r.path))}</span></span><span class="insight-num">${formatBytes(r.bytes)}</span></summary>
        <p class="insight-quiet">${escapeHtml(sessions)}</p>${x.projects.length === 1 ? '' : bar(r, `${r.name} by who wrote it`)}${table(r)}</details>`;
    })
    .join('');
  const notes = [
    'A file several apps wrote is counted once and not split: whose part is whose is not recorded.',
    x.everyFile ? 'No record means you, another program, or a command that does not say what it makes.' : 'Only files a session recorded are counted here. To count the rest of these projects, allow whole project folders under Permissions.',
    x.everyFile && !x.dependencies ? 'Dependency and Git folders are left out, as set under Permissions.' : ''
  ].filter(Boolean).join(' ');
  return insightCard(
    'Shared projects',
    `<div class="insight-split">
       <div><div class="insight-figure">${formatBytes(x.bytes)}</div><div class="insight-meta">in ${pluralize(x.projects.length, 'project')} ${escapeHtml(nameList([app, ...others]))} worked in, each file counted once</div></div>
       <div>${bar({ own: x.totals.own, peers: x.totals.peers, several: x.totals.several, none: x.totals.none }, 'Shared projects by who wrote the files')}</div>
     </div>
     <div class="shared-projects">${rows}</div>${x.projects.length > 12 ? `<p class="insight-quiet">${pluralize(x.projects.length - 12, 'smaller project')} not shown; all are in the total.</p>` : ''}
     <p class="insight-quiet">${escapeHtml(notes)}</p>${actions}`,
    { wide: true }
  );
}

/* Caches AI tools share with other programs: measured on request, never anyone's leftovers,
   never cleaned up from here. Each row says which tool clears it. */
export function sharedCachesCardHtml(shared) {
  const intro = '<p class="insight-quiet">Packages npx and uvx fetch to start MCP servers, browsers that browser tools download, models from Hugging Face. Other programs use them too, so they are not counted as any app\'s leftovers and are never cleaned up from here.</p>';
  if (!shared) {
    return insightCard('Caches AI tools share', `${intro}<button id="shared-measure-btn" class="secondary-btn" type="button">Measure</button>`);
  }
  if (!shared.caches.length) {
    return insightCard('Caches AI tools share', `${intro}<p class="insight-quiet">None of these caches is on this computer.</p>`);
  }
  const largest = Math.max(...shared.caches.map((c) => c.bytes), 1);
  // A row's id is `<cache id>:<folder>`; the cache id picks the tool's logo
  const rows = shared.caches
    .map(
      (c) => `
      <div class="suggestion-row shared-row">
        <span class="suggestion-main">
          <span class="suggestion-folder"><strong>${brandLogo(logoFor('forSharedCache', String(c.id).split(':')[0]))}${escapeHtml(c.name)}</strong> <span class="mono">${escapeHtml(shortPath(c.path))}</span></span>
          <span class="suggestion-meta">${c.truncated ? 'at least ' : ''}${pluralize(c.files, 'file')} · ${escapeHtml(c.usedBy)}${c.newestChange ? ` · last changed ${escapeHtml(formatDate(c.newestChange))}` : ''}</span>
          ${c.clearWith ? `<span class="suggestion-meta">Cleared with <code>${escapeHtml(c.clearWith)}</code></span>` : ''}
          <span class="suggestion-bar"><span style="width:${Math.max(2, Math.round((c.bytes / largest) * 100))}%"></span></span>
          <button class="link-btn" type="button" data-reveal="shared-cache:${escapeHtml(c.id)}" data-label="${escapeHtml(c.name)}">Show in ${escapeHtml(fileManagerName())}</button>
        </span>
        <span class="insight-num">${c.truncated ? '≥ ' : ''}${formatBytes(c.bytes)}</span>
      </div>`
    )
    .join('');
  return insightCard('Caches AI tools share', `${intro}<div class="suggestion-list">${rows}</div><button id="shared-measure-btn" class="link-btn insight-link" type="button">Measure Again</button>`, { wide: true });
}
