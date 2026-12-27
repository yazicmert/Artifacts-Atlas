/** Show in Finder or File Explorer, with a list of folders when the files are spread over several. */
import { apiRequest } from '/window/api.js';
import { showToast } from '/window/toast.js';
import { escapeHtml, fileManagerName, formatBytes, pluralize, shortPath } from '/window/words.js';

/* The folders a selection is spread over, largest first; each row opens its folder. */
export function openRevealMenu(anchor, reveal, onPick) {
  closeRevealMenu();
  const menu = document.createElement('div');
  menu.id = 'reveal-menu';
  menu.className = 'reveal-menu';
  menu.setAttribute('role', 'menu');
  const more = reveal.regionCount - reveal.regions.length;
  menu.innerHTML = `
    <div class="reveal-menu-title">${pluralize(reveal.totalCount, 'selected file')} in ${pluralize(reveal.regionCount, 'folder')}</div>
    ${reveal.regions
      .map(
        (r, i) => `<button class="reveal-menu-row" type="button" role="menuitem" data-index="${i}">
          <span class="reveal-menu-path mono">${escapeHtml(shortPath(r.path))}</span>
          <span class="reveal-menu-meta">${pluralize(r.fileCount, 'file')} · ${formatBytes(r.bytes)}</span>
        </button>`
      )
      .join('')}
    ${more > 0 ? `<div class="reveal-menu-note">and ${pluralize(more, 'smaller folder')}</div>` : ''}`;
  document.body.appendChild(menu);
  const box = anchor.getBoundingClientRect();
  const width = Math.min(440, window.innerWidth - 32);
  menu.style.width = `${width}px`;
  menu.style.left = `${Math.max(16, Math.min(box.left, window.innerWidth - width - 16))}px`;
  menu.style.bottom = `${window.innerHeight - box.top + 8}px`;
  menu.addEventListener('click', async (e) => {
    const row = e.target.closest('.reveal-menu-row');
    if (!row) return;
    closeRevealMenu();
    try {
      await onPick(Number(row.dataset.index));
    } catch (err) {
      showToast(`Reveal failed: ${err.message}`);
    }
  });
  menu.querySelector('.reveal-menu-row')?.focus();
  setTimeout(() => document.addEventListener('mousedown', closeRevealMenuOutside), 0);
  document.addEventListener('keydown', closeRevealMenuOnEscape);
}

function closeRevealMenuOutside(e) {
  if (!e.target.closest('#reveal-menu')) closeRevealMenu();
}

function closeRevealMenuOnEscape(e) {
  if (e.key === 'Escape') closeRevealMenu();
}

function closeRevealMenu() {
  document.getElementById('reveal-menu')?.remove();
  document.removeEventListener('mousedown', closeRevealMenuOutside);
  document.removeEventListener('keydown', closeRevealMenuOnEscape);
}

/* Shows a mark, a worktree or a project in Finder / File Explorer by its id. */
export async function revealById(targetId, label) {
  try {
    const res = await apiRequest('/api/finder/reveal', 'POST', { targetId });
    showToast(`Showing ${label} in ${fileManagerName()}.${res.commandPreview ? ` ${res.commandPreview}` : ''}`);
  } catch (err) {
    showToast(`Reveal failed: ${err.message}`);
  }
}
