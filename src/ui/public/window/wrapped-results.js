/** Wrapped's results: what was compared, and what went together with what. */
import { rankedBarsHtml, vizTableHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { MONTH_NAMES, escapeHtml, formatCount, formatDuration, formatShare, pluralize, shortDate } from '/window/words.js';
import { wrappedStat, wrappedStatCount } from '/window/wrapped-parts.js';

/* Results (work-results.js): how the work was asked and done, set against what became of it.
   Only differences that hold up are cards; everything that was compared is in the table. */
const RESULT_OUTCOMES = {
  rewritten: { name: 'Files written again', figure: (v) => formatShare(v) },
  failed: { name: 'Failed tool calls', figure: (v) => formatShare(v) },
  time: { name: 'Working time', figure: (v) => formatDuration(v) },
  tokens: { name: 'Tokens written', figure: (v) => formatCount(Math.round(v)) }
};
const RESULT_STATES = { found: 'Differs', 'no-clear-difference': 'No clear difference', 'not-enough': 'Not enough changes' };

function resultExampleHtml(x, outcome) {
  const what = {
    rewritten: `${x.filesAgain} of ${pluralize(x.filesCounted, 'file')} written again`,
    failed: `${x.toolErrors} of ${pluralize(x.toolCalls, 'tool call')} failed`,
    time: formatDuration(x.activeMs),
    tokens: `${formatCount(x.outputTokens)} tokens`
  }[outcome];
  const about = [x.startedAt ? shortDate(x.startedAt) : '', x.project || '', what].filter(Boolean).join(' · ');
  return `<li><span class="result-example-prompt">${escapeHtml(x.firstPrompt || 'No text')}</span><span class="result-example-about">${escapeHtml(about)}</span></li>`;
}

function resultCardHtml(f, i) {
  const rows = [f.with, f.without].map((s, k) => ({
    name: s.label,
    value: s.value,
    figure: k ? f.figures.without : f.figures.with,
    note: pluralize(s.changes, 'change'),
    sub: escapeHtml(pluralize(s.changes, 'change'))
  }));
  const side = (s, list) => (list.length ? `<div class="result-side"><div class="result-side-title">${escapeHtml(s.label)}</div><ul>${list.map((x) => resultExampleHtml(x, f.outcome)).join('')}</ul></div>` : '');
  return `<section class="wrapped-story-card result-card" style="--i:${i}">
    <div class="result-title">${escapeHtml(f.title)}</div>
    <p class="wrapped-story-text">${escapeHtml(f.text)}</p>
    ${rankedBarsHtml(rows, { unit: '', stacked: true, max: Math.max(rows[0].value, rows[1].value) || 1 })}
    <details class="wrapped-details"><summary>The latest changes on each side</summary>${side(f.with, f.examples.with)}${side(f.without, f.examples.without)}</details>
  </section>`;
}

function resultPeriodsHtml(r) {
  const list = r.periods.list;
  if (list.length < 2) return '';
  const label = (t) => (r.periods.unit === 'month' ? MONTH_NAMES[new Date(t).getMonth()] : `${new Date(t).getDate()} ${MONTH_NAMES[new Date(t).getMonth()]}`);
  const top = Math.max(...list.map((p) => p.rewritten || 0), 0.01);
  const cols = list
    .map((p, i) => {
      const known = p.rewritten !== null;
      const tip = `${label(p.from)}: ${pluralize(p.changes, 'change')}, ${known ? `${formatShare(p.rewritten)} of files written again` : 'too recent to tell'}, ${formatShare(p.failed)} of tool calls failed`;
      return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-col-value">${known ? formatShare(p.rewritten) : '–'}</span>
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${known && p.rewritten ? Math.max(3, Math.round((p.rewritten / top) * 100)) : 0}%"><span class="viz-col-seg viz-s-1" style="flex-grow:1"></span></span></span>
        <span class="viz-col-label">${escapeHtml(label(p.from))}</span>
      </div>`;
    })
    .join('');
  return insightCard(
    `Files written again, by ${r.periods.unit}`,
    `<div class="viz-columns viz-columns-small" role="group" aria-label="Share of files written again within a week, by ${r.periods.unit}">${cols}</div>
     <p class="insight-quiet">Of the files written in that ${r.periods.unit}, how many were written again within seven days. The latest days are left out until seven have passed.${r.totals.listedFrom ? ' Earlier figures can be lower only because files changed by commands were not listed yet.' : ''}</p>
     ${vizTableHtml([r.periods.unit === 'month' ? 'Month' : 'Week of', 'Changes', 'Written again', 'Failed calls', 'Typical time'], list.map((p) => [label(p.from), p.changes, formatShare(p.rewritten), formatShare(p.failed), p.medianMs ? formatDuration(p.medianMs) : '–']))}`
  );
}

function resultProjectsHtml(r) {
  if (r.projects.length < 2) return '';
  const rows = r.projects.map((p) => `<tr><td>${escapeHtml(p.name || 'No project')}</td><td class="num">${formatCount(p.changes)}</td><td class="num">${formatShare(p.rewritten)}</td><td class="num">${formatShare(p.failed)}</td><td class="num">${p.medianMs ? formatDuration(p.medianMs) : '–'}</td></tr>`).join('');
  return insightCard(
    'By project',
    `<div class="viz-table result-table"><table><thead><tr><th>Project</th><th class="num">Changes</th><th class="num">Written again</th><th class="num">Failed calls</th><th class="num">Typical time</th></tr></thead><tbody>${rows}</tbody></table></div>`
  );
}

export function wrappedResultsHtml(w) {
  const r = w.results;
  if (!r) return '';
  const t = r.totals;
  const stats = [
    wrappedStatCount(t.changes, t.changes === 1 ? 'change' : 'changes'),
    t.rewritten === null ? wrappedStat('–', 'of files written again within a week') : wrappedStatCount(t.rewritten, 'of files written again within a week', { format: formatShare }),
    t.failed === null ? wrappedStat('–', 'of tool calls failed') : wrappedStatCount(t.failed, 'of tool calls failed', { format: formatShare }),
    t.medianMs ? wrappedStatCount(t.medianMs, 'typical time for a change', { format: formatDuration }) : wrappedStat('–', 'typical time for a change')
  ].join('');
  const count = (state) => r.comparisons.filter((c) => c.state === state).length;
  const enough = count('found') + count('no-clear-difference');
  const lede = r.findings.length
    ? `${pluralize(enough, 'comparison')} had enough changes behind ${enough === 1 ? 'it' : 'them'}; ${count('found')} showed a difference that holds up.`
    : enough
      ? `${pluralize(enough, 'comparison')} had enough changes behind ${enough === 1 ? 'it' : 'them'}, and none showed a difference that holds up. That is a result too: how you asked made no clear difference here.`
      : `There are not enough changes here to compare: each side needs at least ${r.minimum}. A longer period or all projects may have them.`;
  const recent = t.tooRecent ? ` ${pluralize(t.tooRecent, 'change')} ${t.tooRecent === 1 ? 'is' : 'are'} less than a week old, so whether the files get written again is not known yet.` : '';
  // Mostly commands: the figures stand for the smaller part of the work, so that comes first
  const unseen = t.commandsOnly
    ? `${pluralize(t.commandsOnly, 'more prompt')} ran commands and ${t.commandsOnly === 1 ? 'has' : 'have'} no recorded change. If a command changed files there without a record of it, they are not in these figures.`
    : '';
  // Claude Code lists the files its commands changed, in newer versions only
  const byCommand = t.byCommand
    ? `${pluralize(t.byCommand, 'change')} ${t.byCommand === 1 ? 'was' : 'were'} made by commands alone, known from the list of changed files Claude Code keeps for them. Files Git only brought in, as with a merge, are left out.${t.listedFrom ? ` That list begins on ${new Date(t.listedFrom).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}: more is seen from then on, so changes from before and after it are not compared with each other.` : ''}`
    : '';
  const level = (s, o) => (s.value === null ? '–' : RESULT_OUTCOMES[o].figure(s.value));
  const table = r.comparisons.length
    ? vizTableHtml(
        ['Compared', 'Measured', 'With', 'Without', 'Changes', 'Result'],
        r.comparisons.map((c) => [`${c.with.label} / ${c.without.label}`, RESULT_OUTCOMES[c.outcome].name, level(c.with, c.outcome), level(c.without, c.outcome), `${c.with.changes} / ${c.without.changes}`, RESULT_STATES[c.state]]),
        `Everything that was compared (${r.comparisons.length})`
      )
    : '';
  const more = [resultPeriodsHtml(r), resultProjectsHtml(r)].filter(Boolean).join('');
  return `<h3 class="wrapped-section-title">Results</h3>
    ${insightCard(
      'What the traces show',
      `<div class="wrapped-stats wrapped-stats-key">${stats}</div>
       <p class="wrapped-lede">${escapeHtml(lede)}</p>
       ${unseen ? `<p class="${t.commandsOnly > t.changes ? 'wrapped-note' : 'insight-quiet'}">${escapeHtml(unseen)}</p>` : ''}
       ${byCommand ? `<p class="insight-quiet">${escapeHtml(byCommand)}</p>` : ''}
       <p class="insight-quiet">Counted from files, tool calls and times, not from anyone's opinion of the work. The two sides are set against each other within one project and one size of change, and a difference has to hold in the earlier and the later half of the work. It says what went together, not what caused what.${escapeHtml(recent)}</p>
       ${table}`,
      { wide: true }
    )}
    ${r.findings.length ? `<div class="wrapped-story-grid result-grid">${r.findings.map(resultCardHtml).join('')}</div>` : ''}
    ${more ? `<div class="wrapped-charts result-more">${more}</div>` : ''}`;
}
