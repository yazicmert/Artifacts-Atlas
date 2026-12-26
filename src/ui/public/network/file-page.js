/** One file: its lines, the places prompts met in, and its story from the first change to the last. */
import { handedOfFile } from './handed.js';
import { linesHtml } from './line-strip.js';
import { fileNeighbours } from './model.js';
import { linkNote, storyNote } from './notes.js';
import { riverHtml } from './river.js';
import { appName, changeToggle, cut, fileHead, likelyHtml, moreButton, moreRows, NOTHING, promptRow, quiet, severalApps, showAll, title } from './rows.js';
import { fileStory } from './stories.js';
import { andList, capital, rangeText, times } from './words.js';

const STORY_ROWS = 24;
const PLACE_ROWS = 4;

/** One place: it opens on its prompts, oldest first. */
function placeHtml(view, i, { from, to, prompts, more }) {
  const { net, plural } = view;
  const own = [...prompts].sort((a, b) => a - b);
  const count = plural(own.length + more, own.some((k) => net.prompts[k].unread) ? 'time' : 'prompt');
  return moreRows(`${capital(rangeText([[from, to]]))} · ${count}`, own.map((k) => `<div class="net-place-step">${promptRow(view, k)}${changeToggle(view, k, i)}</div>`));
}

/** Places in the file more than one prompt changed, those with the most first. */
function placesHtml(view, i) {
  const { chain, gone, folderGone } = view.net.files[i];
  const all = gone || folderGone ? [] : (chain?.places || []).filter((x) => x.prompts.length > 1).sort((a, b) => b.prompts.length - a.prompts.length || a.from - b.from);
  if (!all.length) return NOTHING;
  const { rows, hidden } = cut(view, all, PLACE_ROWS);
  return {
    hidden,
    html: `<section class="net-steps net-places">${title('Places more than one prompt changed')}${quiet('Lines that were replaced by others at the same spot, where they stood after the last recorded change.')}${rows.map((x) => placeHtml(view, i, x)).join('')}${hidden ? `<p class="net-more">${view.plural(hidden, 'more place')}</p>` : ''}</section>`
  };
}

const entriesOf = (story) => [...story.chapters.flatMap((c) => c.entries), ...story.undated];

/** Who changed it how often, and how often it passed. */
function summaryText({ net, plural }, story) {
  const changes = entriesOf(story).filter((e) => e.link);
  if (!story.several) return changes.length ? `${plural(changes.length, 'prompt')} changed it.` : 'No prompt changed it.';
  const count = (k) => changes.filter((e) => e.app === k).length;
  const each = net.apps.map((a, k) => [a.name, count(k)]).filter(([, n]) => n).map(([name, n]) => `${name} changed it ${times(n)}`);
  const passed = story.undated.length ? 0 : story.chapters.length - 1;
  return `${andList(each)}.${passed > 0 ? ` It passed from one app to another ${times(passed)}.` : ''}`;
}

/** The chapters without their first `skip` entries, each with its place in the story. */
function shownChapters({ chapters }, skip) {
  let left = skip;
  return chapters.flatMap((c, key) => {
    const entries = c.entries.slice(left);
    left = Math.max(0, left - c.entries.length);
    return entries.length ? [{ app: c.app, key, entries, hollow: !c.entries.some((e) => e.link) }] : [];
  });
}

function chaptersHtml(view, i, story, skip) {
  const { net, appMark } = view;
  const order = entriesOf(story);
  const entry = (e, options) => {
    const step = order.indexOf(e);
    return promptRow(view, e.prompt, { note: storyNote(net, e), app: false, step, ...options }) + (e.link ? changeToggle(view, e.prompt, i, { step }) : '');
  };
  const part = (e, cls = '', options = {}) => `<li class="net-part${cls} ${e.link ? 'is-change' : 'has-failed'}"><span class="net-dot" aria-hidden="true"></span><div class="net-part-body">${entry(e, options)}</div></li>`;
  const head = (app) => (severalApps(view) ? `<h3 class="net-chapter-app">${appMark(net.apps[app])}${appName(view, app)}</h3>` : '');
  const shown = shownChapters(story, skip);
  const chapters = story.several
    ? riverHtml(view, story.chapters.map((c) => c.app), shown.map((c) => ({ ...c, body: `<h3 class="net-scene-app">${appName(view, c.app)}</h3>${c.entries.map((e) => entry(e)).join('')}` })))
    : shown.map((c) => `<section class="net-chapter">${head(c.app)}<ol class="net-parts">${c.entries.map((e) => part(e)).join('')}</ol></section>`).join('');
  const undated = story.undated.map((e) => part(e, ' is-undated', { app: true, when: false })).join('');
  return `<div class="net-story">${chapters}</div>
    ${undated ? `<section class="net-chapter">${title('When is not recorded')}<ol class="net-parts">${undated}</ol></section>` : ''}`;
}

/** A file's story, top to bottom: who changed it with which prompt, and what did not work. */
export function fileHtml(view, i) {
  const { net, plural, escapeHtml } = view;
  const story = fileStory(net, i);
  const read = fileNeighbours(net, i).read.reverse();
  const looks = moreRows(`${plural(read.length, 'prompt')} only looked at it`, read.map((l) => promptRow(view, l.prompt, { note: linkNote(l) || 'looked at', cls: l.likely ? 'is-likely' : '' })));
  const head = fileHead(view, i);
  if (!story.count) return `${head}${quiet('No prompt here changed it.')}${looks}`;
  const places = placesHtml(view, i);
  const handed = handedOfFile(view, i);
  // The latest part of a long story; the earlier one is a click away
  const skip = view.whole ? 0 : Math.max(0, story.count - story.undated.length - STORY_ROWS);
  const history = view.loadChange && entriesOf(story).some((e) => e.link) ? `<button type="button" class="chip-btn net-all" data-history="${i}">Step Through Its Changes</button>` : '';
  return `${head}<p class="net-summary">${escapeHtml(summaryText(view, story))}</p>${history}${linesHtml(view, i)}${places.html}${handed.html}
    ${skip ? moreButton(skip, 'data-all', { word: 'Earlier' }) : showAll(places.hidden + handed.hidden)}
    ${chaptersHtml(view, i, story, skip)}
    ${net.files[i].gone ? '<p class="net-more">The file is not there any more.</p>' : ''}
    <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>
    ${likelyHtml(view)}${looks}`;
}
