/** Wrapped's lists: all numbers, the hardest steps, words added later, extensions, projects, sessions. */
import { vizTableHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { brandLogo, extensionLogo, logoFor } from '/window/marks.js';
import { escapeHtml, formatCount, formatDuration, formatShare, pluralize, shortPath } from '/window/words.js';

/* Wrapped: how the work in the scanned sessions went (src/insights/prompt-flow.js). Prompts
   and words arrive with the response and are only shown here. */
const WRAPPED_STATUS_LABELS = {
  kept: 'as left',
  reworked: 'rewritten in a later request',
  'rewritten-later': 'rewritten in a later session',
  'rewritten-by-other-app': 'rewritten later by another app',
  'changed-in-session': 'changed while the session ran',
  'changed-in-other-session': 'changed during another session',
  'changed-outside': 'changed outside sessions',
  'changed-later': 'changed later',
  gone: 'gone',
  'folder-gone': 'its project folder moved or was deleted',
  unknown: 'not checked'
};

export function wrappedStat(value, label) {
  return `<div class="wrapped-stat"><div class="insight-figure">${escapeHtml(String(value))}</div><div class="insight-meta">${escapeHtml(label)}</div></div>`;
}

export function wrappedStatCount(value, label, { format = (v) => formatCount(v) } = {}) {
  // A figure that counts up when it appears; the final text is there from the start
  return `<div class="wrapped-stat"><div class="insight-figure" data-count="${Number(value) || 0}" data-format="${format === formatDuration ? 'duration' : format === formatShare ? 'share' : 'count'}">${escapeHtml(String(format(value)))}</div><div class="insight-meta">${escapeHtml(label)}</div></div>`;
}

export function wrappedAllNumbersHtml(w) {
  const n = w.numbers;
  const tokens = n.tokens.input + n.tokens.output + n.tokens.cacheRead + n.tokens.cacheWrite;
  const stats = [
    wrappedStat(n.sessionCount, n.sessionCount === 1 ? 'session' : 'sessions'),
    wrappedStat(n.promptCount, 'prompts'),
    wrappedStat(n.stepCount, 'steps'),
    wrappedStat(n.promptsPerStep ? n.promptsPerStep.toFixed(1) : '–', 'prompts per step'),
    wrappedStat(formatShare(n.correctedStepShare), 'steps with a correction (estimated)'),
    wrappedStat(formatDuration(n.activeMs), 'active time'),
    wrappedStat(`${n.filesKept}/${n.filesWritten}`, 'files written still as left'),
    wrappedStat(tokens ? formatCount(tokens) : '–', tokens ? 'tokens' : 'tokens: not recorded')
  ].join('');
  const models = Object.entries(n.models || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([m, c]) => `${brandLogo(logoFor('forModel', m))}${escapeHtml(m)} (${c})`)
    .join(', ');
  return `<div class="wrapped-stats">${stats}</div>
     <p class="insight-quiet">${pluralize(n.corrections, 'correction')}, ${pluralize(n.interrupts, 'interruption')} and ${pluralize(n.toolErrors, 'failed tool call')}. Of the ${pluralize(n.filesWritten, 'file')} written, ${n.filesRewrittenLater || 0} were rewritten in a later session,${n.filesRewrittenByOtherApp ? ` ${n.filesRewrittenByOtherApp} by another app,` : ''} ${n.filesChangedLater} were changed afterwards and ${n.filesGone} are gone${n.filesFolderGone ? ` and ${n.filesFolderGone} were in project folders that moved or were deleted` : ''}${n.filesUnknown ? `; what became of ${n.filesUnknown} is not known` : ''}; ${n.filesInManySessions || 0} were written in more than one session.${models ? ` Replies by ${models}.` : ''} Files changed by commands count in Results only.</p>`;
}

function wrappedStepHtml(step) {
  const n = step.numbers;
  const files = step.files
    .map((f) => `<span class="wrapped-file" title="${escapeHtml(f.name)}">${escapeHtml(f.name)} <span class="insight-tag">${escapeHtml(WRAPPED_STATUS_LABELS[f.status] || f.status)}${f.edits > 1 ? ` · ${f.edits}×` : ''}</span></span>`)
    .join('');
  const corrections = (step.correctionPrompts || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('');
  const words = (step.addedWords || []).map((w) => `<span class="word-chip">${escapeHtml(w)}</span>`).join('');
  return `<div class="wrapped-step">
    <div class="insight-row"><span class="insight-ellipsis"><strong>${escapeHtml(step.sessionLabel)}</strong>${step.project ? ` · ${escapeHtml(step.project)}` : ''} · step ${step.index + 1}</span>
      <span class="insight-num">${pluralize(n.prompts, 'prompt')} · ${pluralize(n.corrections, 'correction')} · ${pluralize(n.interrupts, 'stop')} · ${pluralize(n.toolErrors, 'failed call')}</span></div>
    <div class="wrapped-ask-did">
      <div><div class="insight-subtitle">You asked</div><p class="wrapped-prompt">${escapeHtml(step.firstPrompt || '')}</p></div>
      <div><div class="insight-subtitle">What happened</div>
        <p class="insight-quiet">${pluralize(n.filesWritten, 'file')} written${n.repeatEdits ? `, with ${pluralize(n.repeatEdits, 'more edit')} to the same ${n.filesWritten === 1 ? 'file' : 'files'}` : ''}${n.shellCalls ? `, ${pluralize(n.shellCalls, 'command')} run` : ''}.</p>
        <div class="wrapped-files">${files}${step.moreFiles ? `<span class="insight-quiet">and ${step.moreFiles} more</span>` : ''}</div>
      </div>
    </div>
    ${corrections ? `<details class="wrapped-details"><summary>Your corrections</summary><ul>${corrections}</ul></details>` : ''}
    ${words ? `<div class="insight-subtitle">Added after the first prompt</div><div class="word-chips">${words}</div>` : ''}
  </div>`;
}

export function wrappedStuckHtml(w) {
  if (!w.hardestSteps.length) {
    return insightCard('Where it got stuck', '<p class="insight-quiet">No step needed a correction, a stop or a second try.</p>', { wide: true, id: 'wrapped-stuck' });
  }
  return insightCard(
    'Where it got stuck',
    `<p class="insight-quiet">The requests that took the most going back and forth, at most two from one project: prompts after the first, corrections and stops weigh most, then failed tool calls and files rewritten.</p>${w.hardestSteps.map(wrappedStepHtml).join('')}`,
    { wide: true, id: 'wrapped-stuck' }
  );
}

export function wrappedWordsHtml(w) {
  if (!w.addedWords.length) return '';
  const chips = w.addedWords.map((x) => `<span class="word-chip">${escapeHtml(x.word)} <span class="insight-num">${x.steps}</span></span>`).join('');
  return insightCard(
    'Words you added later',
    `<p class="insight-quiet">Words that were not in a step's first prompt but came in the prompts after it, by the number of steps. Saying them up front may save a round.</p><div class="word-chips">${chips}</div>`
  );
}

/* In an editor such as VS Code: how the work with each AI extension went, each a way into its own
   Wrapped, and the extensions whose sessions this scan does not have */
export function wrappedExtensionsHtml(w) {
  const x = w.extensions;
  if (!x || x.picked) return '';
  const elsewhere = x.elsewhere || [];
  const unreadable = x.unreadable || [];
  if (!x.choices.length && !elsewhere.length && !unreadable.length) return '';
  const max = Math.max(...x.rows.map((e) => e.prompts), 1);
  const rows = x.rows
    .map((e, i) => {
      const sub = [
        pluralize(e.sessions, 'session'),
        e.steps ? `${(e.prompts / e.steps).toFixed(1)} prompts per request` : '',
        pluralize(e.corrections, 'correction'),
        e.filesWritten ? `${e.filesKept} of ${pluralize(e.filesWritten, 'file')} still as left` : '',
        formatDuration(e.activeMs)
      ]
        .filter(Boolean)
        .join(' · ');
      const tip = `${e.name}: ${pluralize(e.prompts, 'prompt')} · ${sub}. Click to see its own Wrapped.`;
      return `<button type="button" class="viz-ranked-row viz-clickable" data-wrapped-extension="${escapeHtml(e.key)}" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name">${extensionLogo(e.key)}${escapeHtml(e.name)}</span>
        <span class="insight-num">${pluralize(e.prompts, 'prompt')}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-other" style="width:${Math.max(1, Math.round((e.prompts / max) * 100))}%;--i:${i}"></span></span>
        <span class="viz-ranked-sub">${escapeHtml(sub)}</span>
      </button>`;
    })
    .join('');
  const scans = elsewhere
    .map((e) => `<div class="insight-row wrapped-elsewhere"><span>${extensionLogo(e.key)}<strong>${escapeHtml(e.name)}</strong> <span class="insight-quiet">${e.here ? 'also keeps sessions' : 'keeps its sessions'} in <span class="mono">${escapeHtml(shortPath(e.folder))}</span></span></span><button type="button" class="link-btn" data-wrapped-add="${escapeHtml(e.key)}">Add to the Scan</button></div>`)
    .join('');
  return insightCard(
    'By AI extension',
    `${rows ? `<div class="viz-ranked viz-ranked-stacked">${rows}</div>
     ${vizTableHtml(['AI extension', 'Sessions', 'Prompts', 'Requests', 'Corrections', 'Files written', 'Still as left'], x.rows.map((e) => [e.name, e.sessions, e.prompts, e.steps, e.corrections, e.filesWritten, e.filesKept]))}
     <p class="insight-quiet">Click one to see its own Wrapped.</p>` : '<p class="insight-quiet">No AI extension has prompts in this editor\'s folders for this period.</p>'}
     ${scans ? `<div class="insight-subtitle">Not in this scan</div>${scans}` : ''}
     ${unreadable.length ? `<p class="insight-quiet">No conversation Artifact Atlas can read was found for ${escapeHtml(unreadable.join(', '))}.</p>` : ''}`,
    { wide: true, id: 'wrapped-extensions' }
  );
}

export function wrappedProjectsHtml(w) {
  if (!w.projects.length) return '';
  const max = Math.max(...w.projects.map((p) => p.prompts), 1);
  const rows = w.projects
    .map((p, i) => {
      const clickable = p.id && p.id !== w.projectId;
      const tag = clickable ? 'button type="button"' : 'div';
      const sub = [
        pluralize(p.sessions, 'session'),
        p.steps ? `${(p.prompts / p.steps).toFixed(1)} prompts per request` : '',
        pluralize(p.corrections, 'correction'),
        !p.filesWritten ? '' : p.filesFolderGone && p.filesFolderGone === p.filesWritten ? `${pluralize(p.filesWritten, 'file')} written; the folder moved or was deleted` : `${p.filesKept} of ${pluralize(p.filesWritten, 'file')} still as left`,
        formatDuration(p.activeMs)
      ]
        .filter(Boolean)
        .join(' · ');
      const tip = `${p.name || 'No project'}: ${pluralize(p.prompts, 'prompt')} · ${sub}${clickable ? '. Click to see only this project.' : ''}`;
      return `<${tag} class="viz-ranked-row${clickable ? ' viz-clickable' : ''}" ${clickable ? `data-wrapped-project="${escapeHtml(p.id)}"` : 'tabindex="0"'} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-ranked-name">${escapeHtml(p.name || 'No project')}</span>
        <span class="insight-num">${pluralize(p.prompts, 'prompt')}</span>
        <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-${p.slot || 'other'}" style="width:${Math.max(1, Math.round((p.prompts / max) * 100))}%;--i:${i}"></span></span>
        <span class="viz-ranked-sub">${escapeHtml(sub)}</span>
      </${tag.split(' ')[0]}>`;
    })
    .join('');
  return insightCard(
    'By project',
    `<div class="viz-ranked viz-ranked-stacked">${rows}</div>
     ${vizTableHtml(['Project', 'Sessions', 'Prompts', 'Requests', 'Corrections', 'Files written', 'Still as left'], w.projects.map((p) => [p.name || 'No project', p.sessions, p.prompts, p.steps, p.corrections, p.filesWritten, p.filesKept]))}
     <p class="insight-quiet">Each project keeps its color from the timeline. Click one to see Wrapped for it alone.${w.projectCount > w.projects.length ? ` The ${w.projects.length} with the most prompts of ${w.projectCount}.` : ''}</p>`
  );
}

export function wrappedSessionsHtml(w) {
  if (!w.sessions.length) return '';
  const rows = w.sessions
    .map((s) => `<div class="insight-row"><span class="insight-ellipsis" title="${escapeHtml(s.label)}">${escapeHtml(s.label)}${s.project ? ` <span class="insight-tag">${escapeHtml(s.project)}</span>` : ''}${s.extension && !w.extensions?.picked ? ` <span class="insight-tag">${escapeHtml(s.extension)}</span>` : ''}${s.fromPromptHistory ? ' <span class="insight-tag" data-tip="Its record is gone; only the prompts in the prompt history are left">prompt history only</span>' : ''}</span><span class="insight-num">${[pluralize(s.prompts, 'prompt'), pluralize(s.steps, 'step'), pluralize(s.corrections, 'correction'), s.fromPromptHistory ? '' : s.filesFolderGone && s.filesFolderGone === s.filesWritten ? 'folder moved or deleted' : `${s.filesKept}/${s.filesWritten} kept`, s.tokens ? `${formatCount(s.tokens)} tokens${s.helperTokens ? ` + ${formatCount(s.helperTokens)} by its agents` : ''}` : '', s.compactions ? `compacted ${s.compactions === 1 ? 'once' : s.compactions === 2 ? 'twice' : `${s.compactions} times`}` : ''].filter(Boolean).join(' · ')}</span></div>`)
    .join('');
  const more = w.sessionCount > w.sessions.length ? `<p class="insight-quiet">The ${w.sessions.length} sessions with the most prompts of ${w.sessionCount}.</p>` : '';
  return insightCard('Sessions', rows + more, { wide: true });
}
