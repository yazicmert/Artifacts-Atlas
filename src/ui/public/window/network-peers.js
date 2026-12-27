/** Network's lines on the other apps in the same projects: which are in it, which could be, and whose prompts are shown (AGENTS.md rule 7). */
import { apiRequest } from '/window/api.js';
import { renderNetworkView } from '/window/network.js';
import { changePeerApps } from '/window/scan-offers.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, nameList } from '/window/words.js';

const buttonHtml = (p, act, label, cls = 'secondary-btn') =>
  `<button type="button" class="${cls}" data-peer="${escapeHtml(p.key)}" data-act="${act}">${escapeHtml(label)}</button>`;

const lineHtml = (text, buttons) => `<p class="insight-quiet">${text}</p><div class="net-peer-actions">${buttons.join('')}</div>`;

const namesOf = (peers) => escapeHtml(nameList(peers.map((p) => p.name)));

/** Read, but its prompts were not allowed yet. */
function withoutPromptsHtml(peers) {
  if (!peers.length) return '';
  const cursor = peers.some((p) => p.key === 'cursor') ? ' Cursor keeps the files it changed in its chats too, so some are missing here until then.' : '';
  return lineHtml(
    `What you asked ${namesOf(peers)} is not shown. ${peers.length === 1 ? 'Its' : 'Their'} prompts can be: they are read when this view opens, shown only here and never kept.${cursor}`,
    peers.map((p) => buttonHtml(p, 'prompts', `Show ${p.name}'s Prompts`))
  );
}

function notAddedHtml(peers) {
  if (!peers.length) return '';
  const one = peers.length === 1;
  return lineHtml(
    `${namesOf(peers)} ${one ? 'keeps' : 'keep'} session records here too. Add ${one ? 'it' : 'one'} to see the files several apps changed. Atlas scans again and keeps only file paths and times from ${one ? 'it' : 'them'}.`,
    peers.map((p) => buttonHtml(p, 'add', `Add ${p.name}`))
  );
}

function addedHtml(peers) {
  if (!peers.length) return '';
  const one = peers.length === 1;
  const it = one ? 'it' : 'them';
  return lineHtml(
    `${namesOf(peers)} ${one ? 'is' : 'are'} here because you added ${it}. Every scan${uiState.activeState?.isEditor ? ' of an editor' : ''} reads ${it} until you leave ${one ? 'it' : 'one'} out; Atlas then scans again.`,
    [
      ...peers.filter((p) => p.prompts).map((p) => buttonHtml(p, 'hide', `Hide ${p.name}'s Prompts`, 'link-btn')),
      ...peers.map((p) => buttonHtml(p, 'leave', `Leave Out ${p.name}`, 'link-btn'))
    ]
  );
}

async function changePrompts(change) {
  try {
    await apiRequest('/api/peer-apps', 'POST', change);
    await renderNetworkView();
  } catch (err) {
    showToast(`Could not save that: ${err.message}`);
  }
}

const ACTS = {
  add: (key) => changePeerApps({ include: [key] }),
  leave: (key) => changePeerApps({ leaveOut: [key] }),
  prompts: (key) => changePrompts({ showPrompts: [key] }),
  hide: (key) => changePrompts({ hidePrompts: [key] })
};

/* Adding one shows where it changed the same files; its prompts are asked for apart. One line, the
   next step only */
export function renderNetworkPeers({ peers }) {
  const box = document.getElementById('network-peers');
  const added = peers.filter((p) => p.included);
  const html = [
    withoutPromptsHtml(added.filter((p) => !p.prompts)),
    notAddedHtml(peers.filter((p) => !p.included && !p.failed)),
    addedHtml(added)
  ].join('');
  box.innerHTML = html;
  box.classList.toggle('hidden', !html);
  for (const b of box.querySelectorAll('button')) b.addEventListener('click', () => ACTS[b.dataset.act](b.dataset.peer));
}
