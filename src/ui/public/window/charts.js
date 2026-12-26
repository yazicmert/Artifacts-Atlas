/** Bars, their table and the box that names a part under the pointer. Shades of the ink only. */
import { brandLogo } from '/window/marks.js';
import { escapeHtml, formatCount } from '/window/words.js';

/* Charts for Wrapped. A whole split into parts is a tall segmented bar (at most five named
   parts and "Other"), parts compared with each other are ranked bars in one hue. Series colors
   come from --series-N in fixed order and never from the cleanup-risk colors; every chart has
   a legend or row labels, a hover and focus tooltip and a table view. */
const VIZ_MAX_PARTS = 6;

export function foldParts(parts, valueOf, nameOf) {
  const sorted = [...parts].filter((p) => valueOf(p) > 0).sort((a, b) => valueOf(b) - valueOf(a));
  if (sorted.length <= VIZ_MAX_PARTS) return sorted.map((p) => ({ name: nameOf(p), value: valueOf(p), item: p, other: false }));
  const head = sorted.slice(0, VIZ_MAX_PARTS - 1).map((p) => ({ name: nameOf(p), value: valueOf(p), item: p, other: false }));
  const tail = sorted.slice(VIZ_MAX_PARTS - 1);
  head.push({ name: `Other (${tail.length})`, value: tail.reduce((n, p) => n + valueOf(p), 0), item: null, other: true, names: tail.map(nameOf) });
  return head;
}

// Empty parts are left out, so any two can end up side by side, and some pairs of the six colors look
// the same to a color-blind reader. A related part takes the same color, striped, not another one.
export function segmentedBarHtml(parts, { label, unit }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (!total) return '';
  const blocks = parts
    .map((p, i) => {
      const share = p.value / total;
      const slot = p.other ? 'other' : String(p.slot ?? i + 1);
      const pct = `${Math.round(share * 100)}%`;
      const tip = `${p.name}: ${p.figure ?? `${formatCount(p.value)} ${unit}`} · ${pct}${p.other ? ` · ${p.names.slice(0, 8).join(', ')}${p.names.length > 8 ? '…' : ''}` : ''}`;
      return `<span class="viz-seg viz-s-${slot}${p.striped ? ' viz-striped' : ''}" style="flex-grow:${p.value}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${share >= 0.07 ? `<span class="viz-seg-label">${pct}</span>` : ''}</span>`;
    })
    .join('');
  const legend = parts
    .map((p, i) => `<span class="viz-legend-item"><span class="viz-swatch viz-s-${p.other ? 'other' : p.slot ?? i + 1}${p.striped ? ' viz-striped' : ''}"></span>${brandLogo(p.logo)}${escapeHtml(p.name)}</span>`)
    .join('');
  return `<div class="viz-segbar" role="img" aria-label="${escapeHtml(label)}">${blocks}</div><div class="viz-legend">${legend}</div>`;
}

export function rankedBarsHtml(rows, { unit, max = null, stacked = false }) {
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return `<div class="viz-ranked${stacked ? ' viz-ranked-stacked' : ''}">${rows
    .map((r) => {
      const tip = `${r.name}: ${r.figure ?? `${formatCount(r.value)} ${unit}`}${r.note ? ` · ${r.note}` : ''}`;
      return `<div class="viz-ranked-row" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name" title="${escapeHtml(r.name)}">${brandLogo(r.logo)}${escapeHtml(r.name)}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar" style="width:${Math.max(1, Math.round((r.value / top) * 100))}%"></span></span>
        <span class="insight-num">${escapeHtml(r.figure ?? formatCount(r.value))}</span>
        ${r.sub ? `<span class="viz-ranked-sub">${r.sub}</span>` : ''}
      </div>`;
    })
    .join('')}</div>`;
}

// `logos`: a logo for the first cell of each row, or null.
export function vizTableHtml(headers, rows, summary = 'Show as a table', { logos = null } = {}) {
  const head = headers.map((h, i) => `<th${i ? ' class="num"' : ''}>${escapeHtml(h)}</th>`).join('');
  const body = rows
    .map((r, ri) => `<tr>${r.map((c, i) => `<td${i ? ' class="num"' : ''}>${i === 0 && logos ? brandLogo(logos[ri]) : ''}${escapeHtml(String(c))}</td>`).join('')}</tr>`)
    .join('');
  return `<details class="viz-table"><summary>${escapeHtml(summary)}</summary><div class="viz-table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

export function ensureVizTooltip() {
  let tip = document.getElementById('viz-tooltip');
  if (tip) return tip;
  tip = document.createElement('div');
  tip.id = 'viz-tooltip';
  tip.className = 'graph-hover-tooltip viz-tooltip hidden';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  const show = (el, x, y) => {
    tip.textContent = el.dataset.tip;
    tip.classList.remove('hidden');
    const r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, x + 12))}px`;
    tip.style.top = `${Math.max(8, Math.min(window.innerHeight - r.height - 8, y + 14))}px`;
  };
  const hide = () => tip.classList.add('hidden');
  document.addEventListener('mousemove', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el) show(el, e.clientX, e.clientY);
    else hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) return hide();
    const r = el.getBoundingClientRect();
    show(el, r.left, r.bottom);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, true);
  return tip;
}
