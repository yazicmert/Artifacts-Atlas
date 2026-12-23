/**
 * Going on from a prompt in the Network view: the command that opens its chat again in the app
 * that held it, and what that app's own undo likely leaves. Pure words from what the network
 * already holds (src/provenance/resume-command.js, src/insights/undo-reach.js); a command is
 * shown and copied, never run.
 */
const inWords = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** Where the command goes, in words. */
export function resumeWhere(resume, project = null) {
  const terminal = resume.wsl ? `a terminal inside ${resume.wsl}` : resume.powershell ? 'PowerShell' : 'a terminal';
  if (resume.anywhere) return `Paste it into ${terminal}.`;
  return `Paste it into ${terminal} opened in the folder of ${project || 'the project it worked in'}.`;
}

/** Why there is no command, in words. */
export function noResumeText(resume, app) {
  if (resume.none === 'deleted') return `${app} deleted the record of this chat, so it cannot be opened again.`;
  if (resume.none === 'archived') return `This chat is archived in ${app}. Take it out of the archive there to go on with it.`;
  return `No command that opens a chat of ${app} by its ID is known here. Look for it in ${app}'s own list of chats.`;
}

const BY = { command: 'by a command', subagent: 'by a subagent' };

/** What the app's undo likely leaves of what one prompt did; empty when there is nothing to say. */
export function undoText(p, undo, app, nameOf) {
  const changed = p.files.filter((f) => f.changed);
  if (!undo || !changed.length) return '';
  if (undo.reach === 'none') return `${app}'s list of commands names none that puts files back. A Git commit or a copy from before is the way back.`;
  if (undo.reach === 'tools') return `${undo.command} in ${app} puts back what its edit tools changed, not what a shell command changed. Which files a command changed is not in its records.`;
  const left = changed.filter((f) => f.left);
  if (!left.length) return '';
  const names = left.slice(0, 3).map((f) => nameOf(f.file));
  const more = left.length - names.length;
  const by = [...new Set(left.flatMap((f) => f.left.by))].sort().map((k) => BY[k]);
  const part = left.every((f) => f.left.all) ? '' : ', at least in part';
  return `${undo.command} in ${app} would likely leave ${inWords([...names, ...(more ? [`${more.toLocaleString('en-US')} more`] : [])])} as ${left.length === 1 ? 'it is' : 'they are'}: changed ${inWords(by)}${part}.`;
}

/** The same for one change in the Preview. */
export function undoOfChange(link, undo, app) {
  if (!link?.left || undo?.reach !== 'edits') return '';
  return `Changed ${inWords(link.left.by.map((k) => BY[k]))}${link.left.all ? '' : ', at least in part'}: ${undo.command} in ${app} would likely leave it.`;
}

/** Why a piece of work is in the list of unfinished ones, in words. */
export function unfinishedReasons(u) {
  const runs = { test: 'Tests', build: 'A build', check: 'A code check' };
  return [
    ...u.runs.map((k) => `${runs[k]} ended with an error, and no later run without one is recorded`),
    u.stopped ? 'You stopped it, and no later prompt picked it up' : '',
    u.savedLater ? 'One of its files was saved again later' : ''
  ].filter(Boolean);
}

/** The button that copies a chat's command; empty when there is none. */
export const resumeButton = (session, prompt) =>
  session?.resume?.command ? `<button type="button" class="chip-btn" data-resume="${prompt}">Copy Resume Command</button>` : '';

/** Copies a chat's command and shows it in `box`, so it can also be read or selected. */
export async function copyResume({ session, project, box, escapeHtml, copy = (text) => navigator.clipboard.writeText(text) }) {
  const { resume } = session;
  let said = 'Copied.';
  try {
    await copy(resume.command);
  } catch {
    said = 'Could not copy. Select it and copy it yourself.';
  }
  if (box) box.innerHTML = `<code class="net-resume-code">${escapeHtml(resume.command)}</code><span class="net-meta">${escapeHtml(`${said} ${resumeWhere(resume, project)}`)}</span>`;
}
