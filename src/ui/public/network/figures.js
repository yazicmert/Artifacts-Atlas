/** The Network view's numbers, and what opens under each. */
import { runAtEnd } from './notes.js';
import { markTrain } from './river.js';
import { appName, barsHtml, base, moreButton, promptRow, quiet, severalApps, severalProjects, title } from './rows.js';
import { andList, capital, days, joined, num, rangeText, spanText, times, wait } from './words.js';

export const TOP_FILES = 6;
const MIN_WORKS = 5;

/**
 * The view's numbers as they are shown: a figure, what it counts, and what opens under it.
 * One without anything to say is left out; fewer than two are not shown at all.
 */
export function networkFigures(net, story) {
  const { files, again, reach, places, work } = net.stats;
  const passed = story?.passes || 0;
  const list = [
    files.again && { key: 'files', value: `${num(files.again)} of ${num(files.total)}`, label: 'files were changed by more than one prompt' },
    again.typicalMs !== null && { key: 'again', value: again.typicalMs < 30000 ? 'Right after' : spanText(again.typicalMs), label: 'typically between one change of a file and the next' },
    reach.prompts && { key: 'reach', value: `${num(reach.typical)} ${reach.typical === 1 ? 'file' : 'files'}`, label: 'changed by a typical prompt that changed any' },
    places?.total && { key: 'places', value: `${num(places.total)} ${places.total === 1 ? 'place' : 'places'}`, label: `in files ${places.total === 1 ? 'was' : 'were'} changed by more than one prompt` },
    // Of only a few it would say nothing
    work?.total >= MIN_WORKS && { key: 'work', value: `${num(work.one)} of ${num(work.total)}`, label: 'pieces of work that changed files had one prompt' },
    passed && { key: 'apps', value: capital(times(passed)), label: 'a file passed from one app to another' }
  ].filter(Boolean);
  return list.length > 1 ? list : [];
}

/** A file with a number; one the network does not show has no page to lead to. */
function numberRow(view, r, note) {
  const { escapeHtml } = view;
  const meta = `<span class="net-meta">${escapeHtml(note)}</span>`;
  if (r.file === null) return `<div class="net-row net-count is-plain"><span class="net-name">${escapeHtml(r.name)}</span>${meta}</div>`;
  return `<button type="button" class="net-row net-count" data-file="${r.file}" title="${escapeHtml(r.name)}"><span class="net-name">${escapeHtml(base(view, r.file))}</span>${meta}</button>`;
}
const numberRows = (rows) => `<div class="net-counts">${rows.join('')}</div>`;

const bars = (name, rows) => title(name) + barsHtml(rows.map(([label, n]) => ({ label, n })));

const togetherNote = ({ net }) => (net.prompts.some((p) => p.during) ? ' A prompt written while the app was still at work counts with the one before it.' : '');

/** Changes Git or another command may have made instead. */
function unsureNote({ net, plural }) {
  const { unsure } = net.stats.files;
  if (!unsure) return '';
  return ` ${plural(unsure, 'likely change')} ${unsure === 1 ? 'is' : 'are'} left out too: Git or another command may have made ${unsure === 1 ? 'it' : 'them'}.`;
}

function filesDetails(view) {
  const { net, plural, allTop } = view;
  const { files } = net.stats;
  const rows = allTop ? files.top : files.top.slice(0, TOP_FILES);
  const row = (r) => {
    const by = joined([r.prompts ? plural(r.prompts, 'prompt') : '', r.stretches ? `${plural(r.stretches, 'stretch', 'stretches')} of work` : ''], ' and ');
    const on = r.days === null ? '' : `on ${plural(r.days, 'day')}${r.days > 1 ? `, ${days(r.from, r.to)}` : ''}`;
    return numberRow(view, r, joined([by, on, severalApps(view) ? andList(r.apps.map((a) => net.apps[a].name)) : '']));
  };
  const more = files.top.length - rows.length;
  const left = files.again - files.top.length;
  const rest = more ? moreButton(more, 'data-top') : left ? `<p class="net-more">${plural(left, 'more file')} not listed</p>` : '';
  const one = files.elsewhere === 1;
  const elsewhere = files.elsewhere ? ` ${plural(files.elsewhere, 'file')} outside the ${severalProjects(view) ? 'projects' : 'project'} ${one ? 'is' : 'are'} not counted: who else changed ${one ? 'it' : 'them'} is not looked up.` : '';
  return `${title('Files prompts came back to the most')}${numberRows(rows.map(row))}${rest}
    ${quiet(`Often changed can mean it was hard to get right, or simply that the work was there.${elsewhere}${togetherNote(view)}${unsureNote(view)}`)}`;
}

function againDetails(view) {
  const { net, plural } = view;
  const { files, again } = net.stats;
  const once = files.total - files.again;
  const untimed = again.untimed ? ` ${plural(again.untimed, 'file')} ${again.untimed === 1 ? 'is' : 'are'} left out: the time of a change is not recorded.` : '';
  return `${bars('From one change of a file to the next', [['Within an hour', again.hour], ['1 hour to a day', again.day], ['1 to 7 days', again.week], ['After a week', again.later]])}
    ${once ? quiet(`${plural(once, 'file')} ${once === 1 ? 'was' : 'were'} changed by one prompt and not again so far.`) : ''}
    ${again.longest.length ? title('Longest wait before a file was changed again') + numberRows(again.longest.map((r) => numberRow(view, r, `after ${spanText(r.ms)}`))) : ''}
    ${quiet(`All that one prompt did to a file is one change.${untimed}${togetherNote(view)}${unsureNote(view)}`)}`;
}

function reachDetails(view) {
  const { net, plural } = view;
  const { reach } = net.stats;
  const widest = reach.widest.map((w) => promptRow(view, w.prompt, { note: `${w.files} files in ${plural(w.folders, 'folder')}` })).join('');
  return `${bars('Files one prompt changed', [['1 file', reach.one], ['2 to 5 files', reach.few], ['6 or more', reach.many]])}
    ${widest && title('Prompts that changed the most files') + widest}
    ${quiet(`Files it only looked at are not counted: apps record those differently.${togetherNote(view)}${unsureNote(view)}`)}`;
}

function placesDetails(view) {
  const { net, plural } = view;
  const { places } = net.stats;
  const unplaced = places.unplaced ? ` In ${plural(places.unplaced, 'file')} the lines of a change are not recorded, so there may be more.` : '';
  return `${bars('Prompts that changed the same place', [['2 prompts', places.two], ['3 prompts', places.three], ['4 or more', places.more]])}
    ${title('Places most prompts changed')}${numberRows(places.top.map((r) => numberRow(view, r, `${rangeText([[r.from, r.to]])} · ${plural(r.prompts, 'prompt')}`)))}
    ${quiet(`A place is lines that were replaced by others at the same spot, where they stood after the last recorded change. Changed again can mean it was hard to get right, or simply that the work went on.${unplaced}${togetherNote(view)}`)}`;
}

function workDetails(view) {
  const { net, plural } = view;
  const { work } = net.stats;
  const note = (w) =>
    joined([
      plural(w.prompts, 'prompt'),
      w.ms === null ? '' : `over ${spanText(w.ms)}`,
      w.corrections ? `${w.corrections} ${w.corrections === 1 ? 'seems a correction' : 'seem corrections'}` : '',
      runAtEnd(w.run)
    ]);
  const longest = work.longest.map((w) => promptRow(view, w.prompt, { note: note(w) })).join('');
  return `${bars('Prompts in one piece of work', [['1 prompt', work.one], ['2 or 3 prompts', work.few], ['4 or more', work.more]])}
    ${longest && title('Work that had the most prompts') + longest}
    ${quiet('Which prompts belong together is an estimate, from their wording, their time and the files they changed. More prompts can simply mean more work: it is a count, not a grade.')}`;
}

function appsDetails(view) {
  const row = (h) => `<li>${markTrain(view, [h.from, h.to])}<span>${appName(view, h.to)} from ${appName(view, h.from)}</span><span class="net-meta">${times(h.count)} · ${wait(h)}</span></li>`;
  return `${title('Who took a file over from whom')}<ul class="net-ways">${view.story.handovers.map(row).join('')}</ul>
    ${quiet('Counted file by file, only between changes whose times both apps recorded.')}`;
}

const DETAILS = { files: filesDetails, again: againDetails, reach: reachDetails, places: placesDetails, work: workDetails, apps: appsDetails };

/** The numbers above the links: closed until one is chosen, one at a time. */
export function figuresHtml(view) {
  const { figure, net, story } = view;
  const list = networkFigures(net, story);
  if (!list.length) return '';
  const button = (f) => `<button type="button" class="net-figure" data-figure="${f.key}" aria-expanded="${figure === f.key}"${figure === f.key ? ' aria-controls="net-figure-details"' : ''}><span class="net-figure-value">${f.value}</span><span class="net-figure-label">${f.label}</span></button>`;
  const details = figure ? `<div class="net-figure-details" id="net-figure-details">${DETAILS[figure](view)}</div>` : '';
  return `<section class="net-figures" aria-label="In numbers"><div class="net-figure-row${list.length > 4 ? ' is-many' : ''}">${list.map(button).join('')}</div>${details}</section>`;
}
