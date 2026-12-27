/** After a scan: other places it could read too. Asked in one line above the map, changed later in Insights (AGENTS.md rule 7). */
import { apiRequest } from '/window/api.js';
import { extensionLogo } from '/window/marks.js';
import { requestScan } from '/window/scanning.js';
import { uiState } from '/window/state.js';
import { showToast } from '/window/toast.js';
import { deviceName, escapeHtml, shortPath } from '/window/words.js';

/** Changes what the scans of this app read, and scans again. */
async function changeAndScan(address, change) {
  const bundlePath = uiState.activeState?.application?.bundlePath;
  if (!bundlePath) return;
  try {
    await apiRequest(address, 'POST', change);
    await requestScan({ bundlePath });
  } catch (err) {
    showToast(`Could not change the scan: ${err.message}`);
  }
}

/* Adds AI extensions' own folders to the editor's scans, or leaves them out */
export const changeExtensionHomes = (change) => changeAndScan('/api/extension-homes', change);
/* Reads another app's session records with this app's scans, or no longer */
export const changePeerApps = (change) => changeAndScan('/api/peer-apps', change);

const choiceHtml = ({ key, name, folder }, mark) =>
  `<label class="offer-choice" title="${escapeHtml(folder)}"><input type="checkbox" value="${escapeHtml(key)}" />${mark(key)}<span>${escapeHtml(name)}</span><span class="mono">${escapeHtml(shortPath(folder))}</span></label>`;

/** One question: what can be added, with boxes nobody ticked beforehand. */
function showOffer(box, { offered, title, text, mark = () => '', add, later }) {
  box.classList.toggle('hidden', offered.length === 0);
  if (!offered.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `
    <div class="offer-text">
      <strong>${title}</strong>
      <span>${text}</span>
    </div>
    <div class="offer-choices">
      ${offered.map((one) => choiceHtml(one, mark)).join('')}
    </div>
    <div class="offer-actions">
      <button type="button" class="primary-btn" data-offer="add" disabled>Add and Scan Again</button>
      <button type="button" class="link-btn" data-offer="later">Not Now</button>
    </div>`;
  const button = (name) => box.querySelector(`[data-offer="${name}"]`);
  const inputs = [...box.querySelectorAll('input')];
  const picked = () => inputs.filter((i) => i.checked).map((i) => i.value);
  const keys = offered.map((one) => one.key);
  for (const input of inputs) input.addEventListener('change', () => (button('add').disabled = picked().length === 0));
  button('add').addEventListener('click', () => {
    const include = picked();
    add({ include, decline: keys.filter((key) => !include.includes(key)) });
  });
  button('later').addEventListener('click', () => later({ decline: keys }));
}

/** Not now: kept, so it is not asked again. `name` is where the state holds the answer. */
async function declineOffer(address, name, change, whereLater) {
  try {
    const res = await apiRequest(address, 'POST', change);
    uiState.activeState[name] = res[name];
    renderScanOffers(uiState.activeState);
    showToast(`You can add them later under Insights → ${whereLater}.`);
  } catch (err) {
    showToast(`Could not save that: ${err.message}`);
  }
}

/* After a scan of an editor: the AI extensions that keep their sessions in a folder of their own,
   which the scan did not read. Added ones are read with every later scan of an editor. */
function offerExtensionHomes(offered) {
  const one = offered.length === 1;
  showOffer(document.getElementById('extension-homes-offer'), {
    offered,
    title: one ? `${escapeHtml(offered[0].name)} keeps its sessions in a folder of its own` : `${offered.length} AI extensions keep their sessions in folders of their own`,
    text: `This scan read only the editor's folders. Add ${one ? 'it' : 'them'} to see everything on one map and in one Wrapped, sessions started outside the editor too.`,
    mark: extensionLogo,
    add: changeExtensionHomes,
    later: (change) => declineOffer('/api/extension-homes', 'extensionHomes', change, 'AI extensions')
  });
}

/* After a scan of a coding app: other ones with session records here. With them a project they
   share is counted once and told apart by who wrote what (src/graph/peer-links.js). */
function offerPeerApps(offered, appName) {
  const one = offered.length === 1;
  showOffer(document.getElementById('peer-apps-offer'), {
    offered,
    title: `${one ? `${escapeHtml(offered[0].name)} also works` : 'Other AI apps also work'} on ${escapeHtml(deviceName())}`,
    text: `In projects you use ${one ? 'both' : 'several'} in, this scan knows only what ${escapeHtml(appName)} wrote. Read ${one ? 'its' : 'their'} session records too to see who wrote what, and to keep files an open session is using. Only file paths and times are kept, never a prompt.`,
    add: changePeerApps,
    later: (change) => declineOffer('/api/peer-apps', 'peerApps', change, 'Shared projects')
  });
}

/** One question at a time: an editor's own extensions come first. */
export function renderScanOffers(state) {
  const homes = (state.extensionHomes || []).filter((h) => !h.included && !h.declined);
  const peers = homes.length ? [] : (state.peerApps || []).filter((p) => p.offer);
  offerExtensionHomes(homes);
  offerPeerApps(peers, state.application?.name);
}
