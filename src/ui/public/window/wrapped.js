/** The Wrapped view: the period and project it is of, and its parts in order. */
import { mountShareCard, shareCardHtml } from '/share-card.js';
import { apiRequest } from '/window/api.js';
import { ensureVizTooltip, vizTableHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { showSkillPrompts } from '/window/network.js';
import { changeExtensionHomes } from '/window/scan-offers.js';
import { uiState } from '/window/state.js';
import { escapeHtml, fileManagerName, formatCount, formatDuration, formatShare, pluralize, shortDate, shortPath } from '/window/words.js';
import { wrappedDocsHtml, wrappedLanguagesHtml, wrappedMarkdownHtml, wrappedSkillsHtml } from '/window/wrapped-files.js';
import { wrappedExtensionsHtml, wrappedProjectsHtml, wrappedSessionsHtml, wrappedStuckHtml, wrappedWordsHtml } from '/window/wrapped-parts.js';
import { wrappedResultsHtml } from '/window/wrapped-results.js';
import { wrappedActivityHtml, wrappedStoryCardsHtml, wrappedSummaryHtml } from '/window/wrapped-story.js';

export function wrappedPeriodLabel(w) {
  if (uiState.wrappedRange && w.range) return uiState.wrappedRange.label;
  return w.days ? `the last ${w.days} days` : 'all recorded time';
}

export function wrappedFilterBarHtml(w) {
  const parts = [];
  if (uiState.wrappedRange && w.range) parts.push(escapeHtml(uiState.wrappedRange.label));
  else if (w.days) parts.push(`last ${w.days} days`);
  const project = w.projectId ? wrappedProjectChoices(w).find((p) => p.id === w.projectId) : null;
  if (w.projectId) parts.push(escapeHtml(project?.name || 'one project'));
  if (w.extensions?.picked) parts.unshift(escapeHtml(w.extensions.picked.name));
  if (!parts.length) return '';
  return `<div class="wrapped-filterbar"><span>Showing ${parts.join(' · ')}</span><button type="button" class="link-btn" data-wrapped-clear>Show everything</button></div>`;
}

export function wrappedTimelineHtml(w) {
  const t = w.timeline;
  if (!t || !t.buckets.length) return '';
  const max = Math.max(...t.buckets.map((b) => b.total), 1);
  const every = Math.ceil(t.buckets.length / 14);
  const picked = uiState.wrappedRange && w.range ? w.range : null;
  const pickedProject = w.projectId ? t.projects.find((p) => p.id === w.projectId) : null;
  const named = t.projects.filter((p) => p.slot !== 'other');
  const nameOfSlot = (slot) => (slot === 'other' ? 'Other projects' : named.find((p) => p.slot === slot)?.name || 'No project');
  const unitWord = t.unit === 'week' ? 'week' : 'month';
  const cols = t.buckets
    .map((b, i) => {
      const slots = Object.entries(b.byProject).sort((x, y) => (x[0] === 'other') - (y[0] === 'other') || Number(x[0]) - Number(y[0]));
      const segs = slots
        .map(([slot, n]) => `<span class="viz-col-seg viz-s-${slot}${pickedProject && pickedProject.slot !== slot ? ' viz-dim' : ''}" style="flex-grow:${n}"></span>`)
        .join('');
      const breakdown = slots.map(([slot, n]) => `${nameOfSlot(slot)} ${n}`).join(', ');
      const goingOn = b.goingOn ? `${pluralize(b.goingOn, 'session')} begun earlier still in use` : '';
      const open = b.total || b.goingOn;
      const tip = open ? `${b.long}: ${[b.total ? `${pluralize(b.total, 'session')} · ${breakdown}` : 'no session began', goingOn].filter(Boolean).join('; ')}. Click to see this ${unitWord}.` : `${b.long}: no sessions`;
      const on = picked && picked.from === b.from;
      return `<button type="button" class="viz-col${on ? ' is-picked' : ''}${picked && !on ? ' is-faded' : ''}" style="--i:${i}" ${open ? `data-wrapped-range="${b.from}:${b.to}" data-range-label="${escapeHtml(b.long)}"` : 'disabled'} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" aria-pressed="${on ? 'true' : 'false'}">
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.total ? Math.max(4, Math.round((b.total / max) * 100)) : open ? 4 : 0}%">${segs || (open ? '<span class="viz-col-seg viz-s-other viz-dim" style="flex-grow:1"></span>' : '')}</span></span>
        <span class="viz-col-label">${i % every === 0 || i === t.buckets.length - 1 ? escapeHtml(b.label) : ''}</span>
      </button>`;
    })
    .join('');
  const legend = named
    .map((p) => `<button type="button" class="viz-legend-item viz-legend-btn${w.projectId === p.id ? ' is-picked' : ''}" ${p.id ? `data-wrapped-project="${escapeHtml(p.id)}"` : 'disabled'} data-tip="${escapeHtml(`${p.name || 'No project'}: ${pluralize(p.sessions, 'session')}${p.id ? '. Click to see only this project.' : ''}`)}"><span class="viz-swatch viz-s-${p.slot}"></span>${escapeHtml(p.name || 'No project')}</button>`)
    .concat(t.projects.length > named.length ? [`<span class="viz-legend-item"><span class="viz-swatch viz-s-other"></span>${pluralize(t.projects.length - named.length, 'other project')}</span>`] : [])
    .join('');
  const app = escapeHtml(w.application?.name || 'The app');
  const fromHistory = w.retention && w.retention.historySessions > 0;
  const retention = w.retention
    ? `<p class="wrapped-note">${app} deletes a session's record ${w.retention.defaultDays} days after it was last used, unless <code>${escapeHtml(w.retention.setting)}</code> in its settings keeps them longer. ${
        fromHistory
          ? `${pluralize(w.retention.historySessions, 'session')} whose record is gone ${w.retention.historySessions === 1 ? 'is' : 'are'} shown from its prompt history (<code>history.jsonl</code>)${w.retention.historyOldest ? `, back to ${escapeHtml(shortDate(w.retention.historyOldest))}` : ''}: the prompts you typed and when, without tool calls, files or tokens. Newer versions prune that history after the same period, so work older than what is left cannot be shown.`
          : 'Older work is no longer on disk, so it cannot be shown here.'
      }</p>`
    : '';
  return `<div class="wrapped-timeline">
      <div class="insight-subtitle">Sessions by the ${unitWord} they began in and by project · records from ${escapeHtml(shortDate(t.oldest))} to ${escapeHtml(shortDate(t.newest))}</div>
      <div class="viz-columns" role="group" aria-label="Sessions by ${unitWord}">${cols}</div>
      <div class="viz-legend">${legend}</div>
      ${t.earlierSessions ? `<p class="insight-quiet">${pluralize(t.earlierSessions, 'earlier session')} not shown on the timeline.</p>` : ''}
      ${vizTableHtml([unitWord[0].toUpperCase() + unitWord.slice(1), 'Sessions'], t.buckets.map((b) => [b.long, b.total]))}
      ${retention}
    </div>`;
}

/* Figures count up when they appear, unless the system asks for less motion */
function animateWrappedFigures(root) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const formats = { count: (v) => formatCount(Math.round(v)), duration: (v) => formatDuration(v), share: (v) => formatShare(v) };
  const figures = [...root.querySelectorAll('.insight-figure[data-count]')];
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / 700);
    const ease = 1 - Math.pow(1 - k, 3);
    for (const el of figures) el.textContent = formats[el.dataset.format](Number(el.dataset.count) * ease);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* Clicks inside Wrapped: a week or month, a project, back to everything, or a card below */
function bindWrappedActions(body) {
  if (body.dataset.bound) return;
  body.dataset.bound = '1';
  body.addEventListener('click', (e) => {
    const el = e.target.closest('[data-wrapped-range],[data-wrapped-project],[data-wrapped-extension],[data-wrapped-add],[data-wrapped-clear],[data-wrapped-jump],[data-wrapped-skills]');
    if (!el || el.disabled) return;
    if (el.dataset.wrappedSkills !== undefined) return void showSkillPrompts();
    if (el.dataset.wrappedRange) {
      const [from, to] = el.dataset.wrappedRange.split(':').map(Number);
      const same = uiState.wrappedRange && uiState.wrappedRange.from === from;
      uiState.wrappedRange = same ? null : { from, to, label: el.dataset.rangeLabel };
      uiState.wrappedDays = null;
    } else if (el.dataset.wrappedProject) {
      uiState.wrappedProject = uiState.wrappedProject === el.dataset.wrappedProject ? null : el.dataset.wrappedProject;
    } else if (el.dataset.wrappedExtension) {
      pickWrappedExtension(el.dataset.wrappedExtension);
      document.querySelector('#panel-wrapped .insights-head')?.scrollIntoView({ block: 'start' });
    } else if (el.dataset.wrappedAdd) {
      // Its sessions are in a folder of their own: the editor is scanned again with it, and
      // Wrapped stays open
      changeExtensionHomes({ include: [el.dataset.wrappedAdd] });
      return;
    } else if ('wrappedClear' in el.dataset) {
      uiState.wrappedExtension = null;
      uiState.wrappedRange = null;
      uiState.wrappedDays = null;
      uiState.wrappedProject = null;
    } else if (el.dataset.wrappedJump) {
      document.getElementById(el.dataset.wrappedJump)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    renderWrappedView();
  });
}

/* An AI extension has projects of its own, so a picked project is let go */
export function pickWrappedExtension(key) {
  uiState.wrappedExtension = key || null;
  uiState.wrappedProject = null;
}

/** The projects to pick from: those of the period first, then every other one of the scan. */
function wrappedProjectChoices(w) {
  const list = uiState.wrappedProjects || [];
  return list.concat((w.timeline?.projects || []).filter((p) => p.id && !list.some((x) => x.id === p.id)));
}

function fillWrappedFilters(w) {
  const days = document.getElementById('wrapped-days');
  const project = document.getElementById('wrapped-project');
  const range = uiState.wrappedRange && w.range ? uiState.wrappedRange : null;
  days.innerHTML = [`<option value="all"${w.days || range ? '' : ' selected'}>All time</option>`]
    .concat((w.dayChoices || []).map((d) => `<option value="${d}"${w.days === d ? ' selected' : ''}>Last ${d} days</option>`))
    .concat(range ? [`<option value="range" selected>${escapeHtml(range.label)}</option>`] : [])
    .join('');
  // In an editor, its AI extensions with sessions of their own
  const extension = document.getElementById('wrapped-extension');
  const choices = w.extensions?.choices || [];
  extension.classList.toggle('hidden', choices.length < 2 && !w.extensions?.picked);
  extension.innerHTML = ['<option value="">All AI extensions</option>']
    .concat(choices.map((e) => `<option value="${escapeHtml(e.key)}"${w.extensions.picked?.key === e.key ? ' selected' : ''}>${escapeHtml(e.name)}</option>`))
    .join('');
  // The project list comes from the whole period, so a chosen project can be changed back
  if (!w.projectId) uiState.wrappedProjects = w.projects.filter((p) => p.id);
  project.innerHTML = ['<option value="">All projects</option>']
    .concat(wrappedProjectChoices(w).map((p) => `<option value="${escapeHtml(p.id)}"${w.projectId === p.id ? ' selected' : ''}>${escapeHtml(p.name)}</option>`))
    .join('');
}

/** Saves the picture Wrapped drew and says where it is. */
async function saveSharePicture(png) {
  const res = await apiRequest('/api/share-card', 'POST', { png });
  return `Saved${res.shown ? ` and shown in ${fileManagerName()}` : ''}: ${shortPath(res.path)}`;
}

export async function renderWrappedView() {
  const body = document.getElementById('wrapped-body');
  if (!body || !uiState.activeState?.scan) return;
  const params = new URLSearchParams();
  if (uiState.wrappedRange) {
    params.set('from', String(uiState.wrappedRange.from));
    params.set('to', String(uiState.wrappedRange.to));
  } else if (uiState.wrappedDays) params.set('days', String(uiState.wrappedDays));
  if (uiState.wrappedProject) params.set('project', uiState.wrappedProject);
  if (uiState.wrappedExtension) params.set('extension', uiState.wrappedExtension);
  const ticket = (uiState.wrappedTicket = (uiState.wrappedTicket || 0) + 1);
  body.innerHTML = '<p class="insight-quiet">Reading the session records…</p>';
  let w;
  try {
    w = (await apiRequest(`/api/wrapped?${params}`, 'GET')).wrapped;
  } catch (err) {
    if (ticket !== uiState.wrappedTicket) return;
    // A newer request took over, or the chosen project belongs to an earlier scan
    if (err.message === 'WRAPPED_CANCELLED') return;
    if (err.message === 'UNKNOWN_EXTENSION') {
      pickWrappedExtension(null);
      return renderWrappedView();
    }
    if (err.message === 'UNKNOWN_PROJECT') {
      uiState.wrappedProject = null;
      return renderWrappedView();
    }
    body.innerHTML = '<p class="insight-quiet">The session records could not be read.</p>';
    return;
  }
  if (ticket !== uiState.wrappedTicket) return;
  fillWrappedFilters(w);
  ensureVizTooltip();
  const share = shareCardHtml(w.card, { escapeHtml });
  if (!w.numbers.sessionCount && w.activity) {
    bindWrappedActions(body);
    body.innerHTML = wrappedActivityHtml(w) + wrappedExtensionsHtml(w) + share;
    mountShareCard(body, w.card, { save: saveSharePicture });
    return;
  }
  if (!w.numbers.sessionCount) {
    bindWrappedActions(body);
    body.innerHTML = insightCard(
      `Nothing in ${wrappedPeriodLabel(w)}`,
      `${wrappedFilterBarHtml(w)}<p class="insight-quiet">No sessions with prompts in this period. Wrapped reads the session records of apps that keep them (Claude Code, Codex, Cursor, Gemini CLI and the other apps whose records it recognises).</p>${wrappedTimelineHtml(w)}`,
      { wide: true }
    ) + wrappedExtensionsHtml(w) + share;
    mountShareCard(body, w.card, { save: saveSharePicture });
    return;
  }
  const charts = [wrappedLanguagesHtml(w), wrappedMarkdownHtml(w), wrappedSkillsHtml(w), wrappedDocsHtml(w)].filter(Boolean);
  bindWrappedActions(body);
  body.innerHTML = [
    wrappedSummaryHtml(w),
    wrappedExtensionsHtml(w),
    wrappedResultsHtml(w),
    wrappedStoryCardsHtml(w),
    '<h3 class="wrapped-section-title">The details</h3>',
    charts.length ? `<div class="wrapped-charts">${charts.join('')}</div>` : '',
    wrappedStuckHtml(w),
    wrappedWordsHtml(w),
    wrappedProjectsHtml(w),
    wrappedSessionsHtml(w),
    w.activity ? wrappedActivityHtml(w, { withTop: false }) : '',
    share
  ]
    .filter(Boolean)
    .join('');
  mountShareCard(body, w.card, { save: saveSharePicture });
  animateWrappedFigures(body);
}
