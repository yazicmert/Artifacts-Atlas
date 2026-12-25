/**
 * Handed On in the Network view: what one chat wrote down and another one opened later
 * (src/insights/hand-overs.js). Words only, from names and times the window has. It says "after",
 * never that a note was written for the other chat or was of use to it.
 */
export const HANDED_ROWS = 10;
export const PASS_ROWS = 6;
export const QUIET_ROWS = 12;

const TIMES = (n) => (n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`);

/** Of the prompt a note was written with, and of the one that opened it after. */
export function wroteNote(pass, when) {
  return `${pass.bySubagent ? 'a subagent wrote in it' : 'wrote in it'}, ${when}`;
}
export function openedNote(pass, when) {
  const how = {
    chat: pass.toSubagent ? 'a subagent of another chat opened it' : 'another chat opened it',
    loaded: 'loaded into another chat by its app',
    summary: 'the same chat opened it again after a summary',
    agent: pass.toSubagent ? 'a subagent of the same chat opened it' : 'the chat itself opened it'
  }[pass.how];
  return `${how}${pass.n > 1 ? `, ${TIMES(pass.n)}, last` : ','} ${when}${pass.likely ? ' (likely)' : ''}`;
}

/** What the row of a note says besides its name. */
export function handedNote(net, f, plural) {
  const how = (k) => f.passes.some((p) => p.how === k);
  const own = f.chats ? '' : [how('summary') ? 'after a summary' : '', how('agent') ? 'between a chat and its subagent' : ''].filter(Boolean).join(', ');
  return [f.kind || '', f.chats ? `opened by ${plural(f.chats, 'later chat')}` : own, f.apps.length > 1 ? f.apps.map((a) => net.apps[a].name).join(' + ') : ''].filter(Boolean).join(' · ');
}

/** The view in a sentence. */
export function handedSummary(net, plural) {
  const { files } = net.handed;
  const between = files.filter((f) => f.chats).length;
  const apps = files.filter((f) => f.apps.length > 1).length;
  const said = between
    ? `${plural(between, 'note')} written in one chat ${between === 1 ? 'was' : 'were'} opened by another one later${apps ? `, ${apps === between ? (apps === 1 ? 'from one app to another' : 'all from one app to another') : `${apps.toLocaleString('en-US')} of them from one app to another`}` : ''}.`
    : 'No note written in one chat is recorded to have been opened by another one later.';
  const inside = files.length - between;
  return `${said}${inside ? ` ${between ? `${inside.toLocaleString('en-US')} more` : plural(inside, 'note')} went on within one chat, after a summary or between it and a subagent.` : ''}`;
}

/** Of a prompt: the notes it opened that another chat had written, each file once. */
export function handedTo(net, prompt) {
  return (net.handed?.files || []).flatMap((f) => {
    const pass = f.passes.find((p) => p.to.prompt === prompt && (p.how === 'chat' || p.how === 'loaded'));
    return pass ? [{ file: f.file, pass }] : [];
  });
}
