/** The Network view in the window: the apps in it, and the ways into it from other views. */
import { createPromptNetworkView } from '/prompt-network.js';
import { apiRequest } from '/window/api.js';
import { appMark, loadedMarks } from '/window/marks.js';
import { renderNetworkPeers } from '/window/network-peers.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, pluralize } from '/window/words.js';

/* Beside the map the panel is always there. In the other views a file's details stand in it only
   when they were asked for, until they are closed; Network also shows its Preview there, while
   the pointer is on a change or until one that was clicked is closed. */
export function showDetailsBeside(on) {
  document.getElementById('explorer-view').classList.toggle('details-asked', on);
}

function showPreviewInNetwork(shown) {
  const view = document.getElementById('explorer-view');
  if (shown?.kept) showDetailsBeside(false);
  view.classList.toggle('preview-open', Boolean(shown));
  view.classList.toggle('preview-over', Boolean(shown) && !shown.kept);
  const panel = document.getElementById('provenance-inspector');
  panel.setAttribute('aria-label', shown ? 'Preview' : 'Details');
  if (!shown || shown.kept) return;
  const pane = panel.parentElement.getBoundingClientRect();
  view.classList.toggle('preview-left', shown.side(pane, panel.offsetWidth) === 'left');
}

/* The network of prompts and files (prompt-network.js), read when the view opens */
let networkView = null;

function showAllProjects() {
  uiState.networkProject = 'all';
  document.getElementById('network-search').focus();
  renderNetworkView();
}

function bindNetworkSearch() {
  const box = document.getElementById('network-search');
  box.addEventListener('input', () => networkView.search(box.value));
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && box.value) {
      e.stopPropagation();
      box.value = '';
      networkView.search('');
    } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      networkView.enterResults();
    }
  });
}

/** A mark's own icon replaces the logo once it has loaded, and goes when there is none. */
function bindMarks(body) {
  const markOf = (e) => e.target.closest?.('.net-app-mark');
  body.addEventListener('load', (e) => {
    if (!markOf(e)) return;
    loadedMarks.add(e.target.getAttribute('src'));
    markOf(e).classList.add('has-image');
  }, true);
  body.addEventListener('error', (e) => markOf(e) && e.target.remove(), true);
}

function makeNetworkView(root) {
  bindNetworkSearch();
  bindMarks(root);
  return createPromptNetworkView({
    root,
    preview: document.getElementById('network-preview'),
    escapeHtml,
    pluralize,
    appMark,
    onAllProjects: showAllProjects,
    onPreview: showPreviewInNetwork,
    onWider: (wide) => document.getElementById('explorer-view').classList.toggle('preview-wide', wide),
    loadChange: async (asked) => (await apiRequest('/api/prompt-network/change', 'POST', asked)).change,
    loadReasoning: async (asked) => (await apiRequest('/api/prompt-network/reasoning', 'POST', asked)).reasoning
  });
}

const optionHtml = (value, name, isChosen) => `<option value="${escapeHtml(value)}"${isChosen ? ' selected' : ''}>${escapeHtml(name)}</option>`;

function fillNetworkFilters(net) {
  document.getElementById('network-days').innerHTML = [
    '<option value="">All time</option>',
    ...net.dayChoices.map((d) => optionHtml(d, `Last ${d} days`, net.days === d))
  ].join('');
  document.getElementById('network-project').innerHTML = [
    optionHtml('all', 'All projects', !net.projectId),
    ...net.projects.map((p) => optionHtml(p.id, p.name, net.projectId === p.id))
  ].join('');
}

function whyEmpty({ projectId, numbers, onlyFromHistory }) {
  const where = projectId ? 'in this project' : 'in this period';
  if (!numbers.prompts) return `No prompts ${where}. The network needs the session records of an app that keeps them.`;
  const prompts = `${pluralize(numbers.prompts, 'prompt')} ${where}`;
  return onlyFromHistory
    ? `${prompts}, known only from Claude Code's prompt history. It deleted the records of these sessions, and with them which files they looked at or changed.`
    : `${prompts}, and no record of a file one looked at or changed.`;
}

/** Nothing to draw: why, and a way to a project that has something. */
function showEmptyNetwork(body, net) {
  const wayTo = (id, label) => `<button type="button" class="chip-btn" data-network-project="${escapeHtml(id)}">${label}</button>`;
  const ways = [
    net.filledProject ? wayTo(net.filledProject.id, `Show ${escapeHtml(net.filledProject.name)}`) : '',
    net.projectId && net.projects.length > 1 ? wayTo('all', 'Show All Projects') : ''
  ].join('');
  body.innerHTML = `<p class="insight-quiet">${whyEmpty(net)}</p>${ways ? `<div class="net-empty">${ways}</div>` : ''}`;
  for (const b of body.querySelectorAll('[data-network-project]')) {
    b.addEventListener('click', () => {
      uiState.networkProject = b.dataset.networkProject;
      document.getElementById('network-project').focus();
      renderNetworkView();
    });
  }
}

/** What the view was opened for, once: a file on the map (its whole story), or Wrapped's skills. */
function takeWanted() {
  const wanted = { file: uiState.networkFile || null, skills: uiState.networkSkills };
  uiState.networkFile = null;
  uiState.networkSkills = false;
  return wanted;
}

function addressOf(wanted) {
  const params = new URLSearchParams();
  if (uiState.networkDays) params.set('days', uiState.networkDays);
  if (uiState.networkProject) params.set('project', uiState.networkProject);
  if (wanted.file) params.set('file', wanted.file);
  return `/api/prompt-network?${params}`;
}

/** The records could not be read as asked. */
function onNetworkFailed(body, err, wanted) {
  if (err.message === 'WRAPPED_CANCELLED') return undefined;
  if (err.message !== 'UNKNOWN_PROJECT') {
    body.innerHTML = '<p class="insight-quiet">The session records could not be read.</p>';
    return undefined;
  }
  // The chosen project belongs to an earlier scan. Still opened for that file, or for the skills
  uiState.networkProject = null;
  uiState.networkFile = wanted.file;
  uiState.networkSkills = wanted.skills;
  return renderNetworkView();
}

function openWanted(net, wanted) {
  if (wanted.skills && !networkView.openSkills()) showToast('The prompts listed here used no skill.');
  if (!wanted.file) return;
  uiState.networkProject = net.projectId || 'all';
  if (!net.openFile || !networkView.openFile(net.openFile)) showToast('The records name no prompt that changed this file.');
}

/** The view is left: what was opened in it goes with it. */
export function leaveNetwork() {
  networkView?.clear();
}

export async function renderNetworkView() {
  const body = document.getElementById('network-body');
  if (!body || !uiState.activeState?.scan) return undefined;
  const wanted = takeWanted();
  // Only the answer asked for last is shown
  const ticket = (uiState.networkTicket = (uiState.networkTicket || 0) + 1);
  networkView ||= makeNetworkView(body);
  networkView.clear();
  body.innerHTML = '<p class="insight-quiet">Reading the session records…</p>';
  let net;
  try {
    net = (await apiRequest(addressOf(wanted), 'GET')).network;
  } catch (err) {
    return ticket === uiState.networkTicket ? onNetworkFailed(body, err, wanted) : undefined;
  }
  if (ticket !== uiState.networkTicket) return undefined;
  fillNetworkFilters(net);
  renderNetworkPeers(net);
  if (!net.prompts.length) {
    showEmptyNetwork(body, net);
    return undefined;
  }
  networkView.show(net);
  openWanted(net, wanted);
  return undefined;
}

/* The prompts that used skills, in the Network view, from Wrapped's Skills: the same project and,
   where it is one of Network's own, the same period */
export function showSkillPrompts() {
  uiState.networkSkills = true;
  uiState.networkFile = null;
  uiState.networkDays = uiState.wrappedRange ? null : uiState.wrappedDays;
  uiState.networkProject = uiState.wrappedProject || 'all';
  document.getElementById('network-search').value = '';
  networkView?.search('');
  uiState.switchTab('network');
}

/* A file's story in the Network view, from its details on the map */
export function showFileStory(artifactId) {
  uiState.networkFile = artifactId;
  uiState.networkDays = null;
  uiState.networkProject = null;
  document.getElementById('network-search').value = '';
  networkView?.search('');
  uiState.switchTab('network');
}
