/** Which copy of the app to keep. */
import { escapeHtml, shortPath } from '/window/words.js';

// The Dock keeps an app by where it is. A copy opened from the disk image is never updated
// where it is, so its Dock icon keeps opening the old version beside the updated one in
// Applications. Says which copy to keep, when this copy runs from the disk image or an update
// has just moved it.
const KEEP_STEPS = 'Control-click its icon in the Dock, then choose Options › Keep in Dock';

/** An update has just installed this copy beside the one it was started from. */
function movedText({ relocatedFrom }, currentVersion) {
  const isDiskImage = relocatedFrom.startsWith('/Volumes/');
  const from = isDiskImage ? 'the disk image' : shortPath(relocatedFrom);
  return {
    title: `Version ${currentVersion} was installed in Applications`,
    body: `This is the new copy. The Dock icon you opened Artifact Atlas from belongs to the old copy on ${from} and keeps opening the old version: remove it (Control-click it, then Options › Remove from Dock)${isDiskImage ? ', eject the disk image' : ''}, and keep this one (${KEEP_STEPS}).`
  };
}

function onDiskImageText({ installed }) {
  const title = 'This copy runs from the disk image';
  if (!installed) {
    return {
      title,
      body: `Quit it, drag ArtifactAtlas.app from the disk image to Applications, eject the disk image, then open the copy in Applications and keep it in the Dock (${KEEP_STEPS}). A Dock icon from the disk image keeps opening this version, even after an update.`
    };
  }
  const which = installed.version ? `Version ${installed.version}` : 'A copy';
  const folder = shortPath(installed.path.replace(/\/ArtifactAtlas\.app$/, ''));
  return {
    title,
    body: `${which} is already in ${folder}. Quit this copy, eject the disk image, open the one in Applications and keep it in the Dock (${KEEP_STEPS}). Updates replace that copy; a Dock icon from the disk image keeps opening the old version.`
  };
}

/** This app's disk image is still open, with another copy on it. */
function mountedText(images) {
  const one = images.length === 1;
  const names = images.map((image) => `“${image.volume}”${image.version ? ` (${image.version})` : ''}`).join(', ');
  return {
    title: one ? 'The Artifact Atlas disk image is still open' : 'Artifact Atlas disk images are still open',
    body: `${names} ${one ? 'holds' : 'hold'} another copy of the app. Spotlight, Launchpad or a Dock icon may open ${one ? 'it' : 'one of them'} instead of this one, and an update started there installs beside this copy, so the Dock shows two icons. Eject ${one ? 'it' : 'them'} in Finder (the ⏏ button in the sidebar) and keep this copy in the Dock (${KEEP_STEPS}).`
  };
}

function noticeText({ install, currentVersion }) {
  const copy = install?.copy;
  if (!copy) return null;
  if (copy.relocatedFrom) return movedText(copy, currentVersion);
  if (copy.onDiskImage) return onDiskImageText(copy);
  return copy.mountedImages?.length ? mountedText(copy.mountedImages) : null;
}

export function renderAppCopyNotice(update) {
  const box = document.getElementById('app-copy-notice');
  if (!box) return;
  const text = noticeText(update);
  box.classList.toggle('hidden', !text);
  if (!text) return;
  box.innerHTML = `<div><div class="app-copy-notice-title">${escapeHtml(text.title)}</div><div>${escapeHtml(text.body)}</div></div><button type="button" class="chip-btn">Got It</button>`;
  box.querySelector('button').onclick = () => box.classList.add('hidden');
}
