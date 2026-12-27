/** Between Apps: the story of the files several apps changed, from the first change to the last. */
import { sceneNote } from './notes.js';
import { markTrain, riverHtml } from './river.js';
import { appName, base, fileLink, fileList, likelyHtml, moreButton, moreRows, promptRow, severalProjects, title } from './rows.js';
import { andList, days, joined, laterText, times } from './words.js';

const STORY_SCENES = 12;
export const STORY_FILES = 6;
/** The last apps that had a file, in its row. */
const LAST_TURNS = 7;

/** The files a stretch took over, by the app that had them. */
function takenOver(view, { took, gap }) {
  const from = [...new Set(took.map((t) => t.app))].map((a) => `${fileList(view, took.filter((t) => t.app === a).flatMap((t) => t.files))} from ${appName(view, a)}`);
  // One wait can be told; several files taken at several times have no single one
  const wait = took.length === 1 && took[0].files.length === 1 ? `, ${laterText(gap)}` : '';
  return `Took over ${from.join(from.length > 2 ? '; ' : ' and ')}${wait}.`;
}

/** What a stretch did, in a sentence or two. */
function sceneWhat(view, scene, isFirst) {
  const { took, files, entries } = scene;
  if (!files.length) return `Tried to change ${fileList(view, [...new Set(entries.flatMap((e) => e.tried.map((t) => t.file)))])}.`;
  if (!took.length) return `${isFirst && !view.net.days ? 'Began with' : 'Changed'} ${fileList(view, files)}.`;
  const passed = new Set(took.flatMap((t) => t.files));
  const own = files.filter((f) => !passed.has(f));
  const also = own.length > 2 ? `${own.length} other files` : fileList(view, own);
  return `${takenOver(view, scene)}${own.length ? ` Also changed ${also}.` : ''}`;
}

function sceneBody(view, scene, isFirst) {
  const { net, plural, escapeHtml } = view;
  // A prompt told in parts is one prompt
  const [first, ...rest] = new Set(scene.entries.map((e) => e.prompt));
  const p = net.prompts[first];
  const note = sceneNote(net, scene);
  const more = p.unread ? `${plural(rest.length, 'more time')} it worked here` : plural(rest.length, 'more prompt');
  return `<h3 class="net-scene-app">${appName(view, scene.app)} <span class="net-meta">${escapeHtml(joined([days(scene.from, scene.to), severalProjects(view) ? scene.project : '']))}</span></h3>
    <p class="net-scene-what">${sceneWhat(view, scene, isFirst)}</p><button type="button" class="net-quote${p.unread ? ' is-unread' : ''}" data-prompt="${first}">${p.unread ? 'What you asked it is not shown' : escapeHtml(p.text)}</button>
    ${moreRows(more, rest.map((i) => promptRow(view, i, { app: false })))}
    ${note ? `<p class="net-meta net-scene-note">${escapeHtml(note)}</p>` : ''}`;
}

/** How many files, which apps had no part in them, and how often they passed. */
function leadHtml(view) {
  const { net, plural, story } = view;
  const { scenes, undated, files, count, passes } = story;
  const [it, any] = count === 1 ? ['It', 'it'] : ['Files', 'any of them'];
  const told = new Set([...scenes.map((s) => s.app), ...undated.map((e) => net.prompts[e.prompt].app)]);
  const absent = net.apps.map((a, i) => i).filter((i) => !told.has(i)).map((i) => appName(view, i));
  const nobody = absent.length === 1 ? `${absent[0]} did not change` : `Neither ${absent.join(' nor ')} changed`;
  const [most] = files;
  const mostText = most.passes > 2 && files.length > 1 ? `, ${fileLink(view, most.file)} the most, ${most.passes} times` : '';
  return joined([
    `${plural(count, 'file')} here ${count === 1 ? 'was' : 'were'} changed by more than one app.`,
    absent.length ? `${nobody} ${any}.` : '',
    passes ? `${passes === 1 ? 'A file' : it} passed between them ${times(passes)}${mostText}.` : ''
  ], ' ');
}

/** A file to follow, with the apps in the order they had it. */
function followRow(view, { file, passes, turns }) {
  const { net, escapeHtml } = view;
  const f = net.files[file];
  const before = turns.length > LAST_TURNS ? '<span class="net-meta">…</span>' : '';
  const note = passes ? `passed ${times(passes)}` : andList(f.apps.map((a) => net.apps[a].name));
  return `<button type="button" class="net-row net-turns" data-file="${file}" title="${escapeHtml(f.name)}"><span class="net-name">${escapeHtml(base(view, file))}</span>${markTrain(view, turns.slice(-LAST_TURNS), before)}<span class="net-meta">${escapeHtml(note)}${f.atOnce ? ' · at the same time' : ''}</span></button>`;
}

export function storyHtml(view) {
  const { scenes, undated, files } = view.story;
  const skip = view.allScenes ? 0 : Math.max(0, scenes.length - STORY_SCENES);
  const drawn = scenes.slice(skip).map((scene, n) => ({ app: scene.app, key: skip + n, body: sceneBody(view, scene, skip + n === 0), hollow: !scene.files.length }));
  const rows = view.allFiles ? files : files.slice(0, STORY_FILES);
  const left = files.length - rows.length;
  return `<p class="net-summary">${leadHtml(view)}</p>
    ${skip ? moreButton(skip, 'data-scenes', { word: 'Earlier' }) : ''}
    ${drawn.length ? riverHtml(view, scenes.map((s) => s.app), drawn, skip > 0) : ''}
    ${moreRows(`${view.plural(undated.length, 'prompt')} without a recorded time`, undated.map((e) => promptRow(view, e.prompt)))}
    <section class="net-follow">${title('Follow one file')}${rows.map((f) => followRow(view, f)).join('')}${left ? moreButton(left, 'data-files') : ''}</section>
    <p class="insight-quiet net-story-note">From the apps' own records. What you or another program changed in between is not in them.</p>${likelyHtml(view)}`;
}
