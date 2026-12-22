/**
 * Why a file has the label it has, and whether the app proposes it for cleanup: the same facts the
 * classifier and the suggested cleanup went by, in plain words. It decides nothing itself.
 */
import { computePromptCosts } from './prompt-costs.js';
import { peerActivity } from './peer-links.js';
import { suggestionContext, whyNotSuggested, SUGGESTION_DEFAULT_DAYS } from './cleanup-suggestions.js';

const DAY_MS = 86400000;
const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;

const NOT_SUGGESTED = {
  quarantined: 'It is in the Quarantine.',
  protected: 'Protected files are never moved.',
  high: 'High-risk files are never suggested. One can be moved on its own, after a warning.',
  outside: "It is not in the app's own folders, so it is never suggested. You can still move it yourself.",
  'not-remade': 'Nothing shows that the app would make it again, so it is not suggested. You can move it after a look.',
  project: 'It belongs to a project, so it is never suggested.',
  kind: 'Files of this kind are never suggested.',
  origin: 'Its origin is not known well enough to suggest it.',
  shared: 'More than one session uses it, so it is not suggested.',
  running: 'Its session may still be running.',
  recent: 'It changed too recently to be suggested.',
  opened: 'It was opened too recently to be suggested.',
  kept: 'You chose to keep its folder, so it is not suggested.',
  'put-back': 'You put files back from its folder, so it is not suggested.'
};

export function explainDecision(artifact, { state, history = null, now = Date.now(), minDays = SUGGESTION_DEFAULT_DAYS, costs = computePromptCosts(state, { now }) }) {
  const a = artifact;
  const forIt = [];
  const against = [];

  if (a.cleanupClassification === 'LOW') forIt.push('It is in a folder the app fills again by itself.');
  else if (a.cleanupClassification === 'REVIEW') against.push('Its kind and place do not prove that the app can make it again.');
  else if (a.cleanupClassification === 'HIGH') against.push('It may hold something that cannot be made again.');
  else against.push('It may be a setting, a sign-in or something an app needs to work.');
  if (a.provenanceBasis === 'SHELL_OUTPUT') against.push('Only a command links it to a session, which does not count as a known origin.');
  else if (a.provenanceConfidence === 'VERIFIED') forIt.push("Its origin is recorded: a session's record names it.");
  else if (a.provenanceConfidence === 'INFERRED') forIt.push('Its origin is likely, from the folder it is in.');
  else against.push('Its origin is not known, so it is never called safe.');

  if (a.gitRepositoryRoot) against.push('It is inside a Git repository.');
  const sessions = (a.sessionIds || []).length;
  if (sessions > 1) against.push(`${plural(sessions, 'session')} use it.`);
  else if ((a.peers || []).length) against.push(`${new Intl.ListFormat('en-GB').format(a.peers.map((p) => p.name))} worked on it too.`);
  else if ((a.sharedDependencyIndicators || []).length) against.push('It is shared with something else on this disk.');
  if ((a.sessionIds || []).some((sid) => costs.sessions[sid]?.possiblyRunning)) against.push('Its session may still be running, so it stays for now.');
  else if (a.peers) {
    const app = peerActivity(state, { now })(a);
    if (app) against.push(`A session of ${app} may still be using it, so it stays for now.`);
  }

  const changed = Date.parse(a.modifiedAt || '');
  if (Number.isFinite(changed)) {
    const days = Math.floor((now - changed) / DAY_MS);
    if (days >= 30) forIt.push(`It has not changed for ${plural(days, 'day')}.`);
    else if (days < minDays) against.push(days < 1 ? 'It changed within the last day.' : `It changed ${plural(days, 'day')} ago.`);
  } else against.push('When it last changed is not known.');

  const past = history?.forPath(a.canonicalPath);
  if (past) {
    if (past.madeAgain) forIt.push(`The app made ${plural(past.madeAgain, 'file')} in this folder again after an earlier cleanup.`);
    if (past.quiet) forIt.push(`${plural(past.quiet, 'file')} moved from this folder a week or more ago ${past.quiet === 1 ? 'was' : 'were'} not made again.`);
    if (past.putBack) against.push(`You put ${plural(past.putBack, 'file')} back in this folder.`);
  }

  const reason = whyNotSuggested(a, suggestionContext(state, { minDays, now, history, costs }));
  return { for: forIt, against, suggested: !reason, suggestion: reason ? NOT_SUGGESTED[reason] : 'Suggested cleanup under Insights offers it.' };
}
