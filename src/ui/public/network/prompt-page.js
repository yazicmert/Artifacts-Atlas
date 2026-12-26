/** One prompt: how it got there, what it changed, and what became of it. */
import { noResumeText, resumeButton, resumeWhere, undoText } from '../network-continue.js';
import { knewText } from '../network-knowledge.js';
import { chainHtml } from './chain.js';
import { handedToHtml } from './handed.js';
import { promptNeighbours } from './model.js';
import { contextText, duringText, linkNote } from './notes.js';
import { pathHtml } from './path.js';
import { askedHtml, reasoningSection } from './reasoning.js';
import { appName, base, column, cut, fileRow, legendHtml, moreRows, NOTHING, promptRow, quiet, sessionOf, severalApps, showAll, title } from './rows.js';
import { skillsOfHtml } from './skills.js';
import { day, joined } from './words.js';

const STEP_ROWS = 8;
const WORK_ROWS = 8;

const promptsWhere = ({ net }, isWanted) => net.prompts.flatMap((p, k) => (isWanted(p, k) ? [k] : []));

/** The prompts written while the app was at work on another one, with that one: each leads to its own part of the work. */
function roundHtml(view, i) {
  const p = view.net.prompts[i];
  const head = p.during ? p.round : i;
  if (head === null) return '';
  const others = promptsWhere(view, (x, k) => k !== i && (k === head || (x.during && x.round === head)));
  return moreRows(`${view.plural(others.length, 'other prompt')} of the same stretch of work`, others.map((k) => promptRow(view, k)));
}

function headHtml(view, i) {
  const { net, escapeHtml } = view;
  const p = net.prompts[i];
  const asked = p.unread ? `${appName(view, p.app)} worked here. What you asked it is not shown.` : askedHtml(view, i);
  const about = joined([severalApps(view) ? net.apps[p.app].name : '', p.unread && !p.timed ? '' : day(p.time), p.project]);
  const notes = [duringText(net, i), contextText(p), knewText(p)].filter(Boolean).map((t) => `<p class="net-meta net-context">${escapeHtml(t)}</p>`);
  return `<div class="net-asked"><p class="net-cell-text">${asked}</p><p class="net-meta">${escapeHtml(about)}</p>${notes.join('')}${skillsOfHtml(view, p)}${handedToHtml(view, i)}</div>${roundHtml(view, i)}`;
}

/** The prompts of one piece of work, where it began and where it was put right. */
function workHtml(view, i) {
  const { net, whole } = view;
  const { work } = net.prompts[i];
  if (work === null) return NOTHING;
  const all = promptsWhere(view, (p) => p.work === work);
  const from = whole ? 0 : Math.max(0, Math.min(all.indexOf(i) - 3, all.length - WORK_ROWS));
  const rows = whole ? all : all.slice(from, from + WORK_ROWS);
  const item = (k) => {
    const p = net.prompts[k];
    const changed = p.files.filter((f) => f.changed).length;
    const note = joined([k === all[0] ? 'started it' : p.correction ? 'seems a correction' : '', changed ? `${changed} changed` : '', p.interrupted ? 'you stopped it' : '']) || 'no file changed';
    return `<li${k === i ? ' aria-current="true"' : ''}>${promptRow(view, k, { note, cls: k === i ? 'is-current' : '' })}</li>`;
  };
  return {
    hidden: all.length - rows.length,
    html: `<section class="net-steps">${title('The piece of work it belongs to')}${quiet('Which prompts belong together is an estimate, from their wording, their time and the files they changed.')}<ol class="net-work">${rows.map(item).join('')}</ol></section>`
  };
}

/** Its chat again, and what the app's own undo likely leaves. */
function continueHtml(view, i) {
  const { net, escapeHtml } = view;
  const p = net.prompts[i];
  const session = sessionOf(view, p);
  if (!session) return '';
  const { resume } = session;
  const app = net.apps[p.app].name;
  const undo = undoText(p, session.undo, app, (file) => base(view, file));
  const again = resume.command
    ? `<div class="net-resume"><div class="net-resume-said" role="status"><code class="net-resume-code">${escapeHtml(resume.command)}</code><span class="net-meta">${escapeHtml(`Opens this chat in ${app} again. ${resumeWhere(resume, p.project)}`)}</span></div>${resumeButton(session, i)}</div>`
    : quiet(escapeHtml(noResumeText(resume, app)));
  return `<section class="net-steps net-continue">${title('Go on from here')}${again}${undo ? `<p class="net-undo">${escapeHtml(undo)}</p>` : ''}</section>`;
}

/** Prompts it shares files with; `end` says which end of each step the other prompt is. */
function stepsHtml(view, name, steps, end) {
  if (!steps.length) return NOTHING;
  const { rows, hidden } = cut(view, steps, STEP_ROWS);
  const names = (list) => list.slice(0, 3).map((f) => base(view, f)).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
  const note = (s) => joined([s.changed.length ? `changed again: ${names(s.changed)}` : '', s.read.length ? `looked at: ${names(s.read)}` : '']);
  return { hidden, html: `<section class="net-steps">${title(name)}${rows.map((s) => promptRow(view, s[end], { note: note(s) })).join('')}</section>` };
}

/** All its files around it, and the prompts that worked on them before and after. */
function filesHtml(view, i, near) {
  const [read, changed] = [near.read, near.changed].map((list) => cut(view, list));
  const before = stepsHtml(view, 'It built on', near.before, 'from');
  const after = stepsHtml(view, 'Later prompts that came back to its files', near.after, 'to');
  return {
    hidden: read.hidden + changed.hidden + before.hidden + after.hidden,
    html: `<h3 class="net-column-title net-files-title">All its files</h3>
    <div class="net-stage net-focus" data-stage="focus">
      <svg class="net-links" aria-hidden="true"></svg>
      ${column(view, 'Looked at', read.rows.map((l) => fileRow(view, l.file, linkNote(l), l.likely ? 'is-likely' : '')), { empty: 'No file it only looked at is recorded.' })}
      <div class="net-column net-center"><div class="net-cell"><p class="net-cell-name">${view.net.prompts[i].unread ? 'This work' : 'This prompt'}</p></div></div>
      ${column(view, 'Changed', changed.rows.map((l) => fileRow(view, l.file, linkNote(l), 'is-changed')), { empty: 'It changed no file.' })}
    </div>
    ${legendHtml()}
    ${before.html}${after.html}`
  };
}

export function promptHtml(view, i) {
  const near = promptNeighbours(view.net, i);
  const top = headHtml(view, i) + reasoningSection(view, i);
  const path = pathHtml(view, view.net.prompts[i]);
  const work = workHtml(view, i);
  const goOn = continueHtml(view, i);
  if (!near.read.length && !near.changed.length) return `${top}${path.html}${showAll(path.hidden + work.hidden)}${goOn}${work.html}`;
  const chain = chainHtml(view, i);
  const files = filesHtml(view, i, near);
  return `${top}${chain.html}${path.html}${goOn}${work.html}
    ${files.html}
    ${showAll(chain.hidden + path.hidden + work.hidden + files.hidden)}`;
}
