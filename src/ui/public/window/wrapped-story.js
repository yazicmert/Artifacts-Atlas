/** Wrapped in short: the summary, the sentences with their pictures, and conversations kept encoded. */
import { foldParts, rankedBarsHtml, segmentedBarHtml, vizTableHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { logoFor } from '/window/marks.js';
import {
  WEEKDAY_NAMES,
  escapeHtml,
  formatArtifactTypeLabelClient,
  formatBytes,
  formatCount,
  formatDuration,
  formatShare,
  formatSpan,
  pluralize,
  shortDate
} from '/window/words.js';
import { wrappedAllNumbersHtml, wrappedStat, wrappedStatCount } from '/window/wrapped-parts.js';
import { wrappedFilterBarHtml, wrappedPeriodLabel, wrappedTimelineHtml } from '/window/wrapped.js';

function staticColumnsHtml(values, { labels, tipOf, ariaLabel, every = 1 }) {
  const max = Math.max(...values, 1);
  const cols = values
    .map((v, i) => {
      const tip = tipOf(v, i);
      return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
        <span class="viz-col-track"><span class="viz-col-stack" style="height:${v ? Math.max(4, Math.round((v / max) * 100)) : 0}%">${v ? `<span class="viz-col-seg viz-s-1" style="flex-grow:1"></span>` : ''}</span></span>
        <span class="viz-col-label">${i % every === 0 ? escapeHtml(labels[i]) : ''}</span>
      </div>`;
    })
    .join('');
  return `<div class="viz-columns viz-columns-small" role="img" aria-label="${escapeHtml(ariaLabel)}">${cols}</div>`;
}

// Where the conversations' files are: path patterns below the folder they all share
function activityPlacesHtml(places, conv) {
  if (!places.length) return '';
  const split = places.map((pl) => pl.place.split('/'));
  let common = 0;
  while (split.every((parts) => parts.length - 1 > common && parts[common] === split[0][common])) common += 1;
  const base = split[0].slice(0, common).join('/');
  return `<div class="insight-subtitle">Where they are${base ? ` · in ~/${escapeHtml(base)}/` : ''}</div>${rankedBarsHtml(
    places.map((pl, i) => ({ name: split[i].slice(common).join('/'), value: pl.bytes, figure: formatBytes(pl.bytes), note: `${pluralize(pl.files, 'file')} · ${conv(pl.sessions)}` })),
    { unit: 'bytes', stacked: true }
  )}`;
}

export function wrappedActivityHtml(w, { withTop = true } = {}) {
  const a = w.activity;
  const app = w.application?.name || 'This app';
  const conv = (n) => pluralize(n, 'conversation');
  const stats = [
    wrappedStatCount(a.sessionCount, a.sessionCount === 1 ? 'conversation' : 'conversations'),
    wrappedStatCount(a.activeDays, a.activeDays === 1 ? 'day with one' : 'days with one'),
    wrappedStatCount(a.longestStreak.days, a.longestStreak.days === 1 ? 'day in a row, at most' : 'days in a row, at most'),
    wrappedStat(formatBytes(a.files.bytes), `in ${pluralize(a.files.count, 'file')} kept for them`)
  ].join('');
  const busiestWeekday = a.weekdays.indexOf(Math.max(...a.weekdays));
  const hourPeak = a.hours.indexOf(Math.max(...a.hours));
  const lede = [
    a.encodedOnly === a.sessionCount
      ? `${app} keeps each conversation encoded, and none of these has a transcript beside it, so no prompt can be read here. What the files say: `
      : 'No prompt was found in the transcripts of these conversations. What the files say: ',
    `${conv(a.sessionCount)} on ${pluralize(a.activeDays, 'day')}`,
    a.busiestDay ? `, the busiest ${shortDate(a.busiestDay.day)} with ${a.busiestDay.sessions}` : '',
    a.longestStreak.days > 1 ? `; the longest run was ${a.longestStreak.days} days in a row, ending ${shortDate(a.longestStreak.to)}` : '',
    `. Most started on a ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][busiestWeekday]}, around ${String(hourPeak).padStart(2, '0')}:00.`
  ].join('');
  const top = insightCard(
    `${app} in ${wrappedPeriodLabel(w)}`,
    `${wrappedFilterBarHtml(w)}
     <div class="wrapped-stats wrapped-stats-key">${stats}</div>
     <p class="wrapped-lede">${escapeHtml(lede)}</p>
     ${wrappedTimelineHtml(w)}`,
    { wide: true }
  );
  const when = insightCard(
    'When conversations started',
    `<div class="insight-meta">By day of the week</div>
     ${staticColumnsHtml(a.weekdays, { labels: WEEKDAY_NAMES, tipOf: (v, i) => `${WEEKDAY_NAMES[i]}: ${conv(v)}`, ariaLabel: 'Conversations by day of the week' })}
     <div class="insight-meta">By hour of the day</div>
     ${staticColumnsHtml(a.hours, { labels: a.hours.map((_, h) => String(h).padStart(2, '0')), tipOf: (v, h) => `${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59: ${conv(v)}`, ariaLabel: 'Conversations by hour of the day', every: 3 })}
     ${a.spans.medianMs ? `<p class="insight-quiet">A conversation's file was written over ${escapeHtml(formatDuration(a.spans.medianMs))} for half of them (first to last save), at most ${escapeHtml(formatSpan(a.spans.longestMs))}. That is when the file changed, not time spent.</p>` : ''}
     ${vizTableHtml(['Day', 'Conversations'], a.weekdays.map((v, i) => [WEEKDAY_NAMES[i], v]))}`
  );
  const kinds = a.files.kinds;
  const parts = foldParts(kinds, (k) => k.bytes, (k) => formatArtifactTypeLabelClient(k.kind));
  const files = a.files.count
    ? insightCard(
        'What they left',
        `<div class="insight-meta">${formatBytes(a.files.bytes)} in ${pluralize(a.files.count, 'file')}, linked to ${conv(a.files.withFiles)} by the ID in their path</div>
         ${segmentedBarHtml(parts, { label: `Space by kind: ${parts.map((p) => p.name).join(', ')}`, unit: 'bytes' })}
         ${vizTableHtml(['Kind', 'Files', 'Size'], kinds.map((k) => [formatArtifactTypeLabelClient(k.kind), k.files, formatBytes(k.bytes)]))}
         ${activityPlacesHtml(a.files.places || [], conv)}
         ${a.files.names.length ? `<div class="insight-subtitle">Files most conversations have</div>${rankedBarsHtml(a.files.names.map((n) => ({ name: n.name, value: n.sessions, figure: conv(n.sessions) })), { unit: 'conversations' })}` : ''}
         <p class="insight-quiet">Linked by the conversation's ID in their folder or file name, so the links are likely, not verified. Names only; no file is opened.</p>`
      )
    : '';
  const largest = a.conversations.length
    ? insightCard(
        'Largest conversations',
        `${rankedBarsHtml(
          a.conversations.map((c) => ({ name: c.label, value: c.bytes, figure: formatBytes(c.bytes), note: `${pluralize(c.files, 'file')} · started ${shortDate(c.startedAt)}` })),
          { unit: 'bytes' }
        )}
         <p class="insight-quiet">By the size of the files linked to each. Search the map for its ID to see or clean up its files.</p>`
      )
    : '';
  const cards = `<div class="wrapped-charts">${[when, files, largest].filter(Boolean).join('')}</div>`;
  if (withTop) return top + cards;
  const note = a.encodedOnly
    ? `${conv(a.sessionCount)} in ${wrappedPeriodLabel(w)}. ${a.encodedOnly} of them ${a.encodedOnly === 1 ? 'is' : 'are'} kept encoded only, with no transcript beside ${a.encodedOnly === 1 ? 'it' : 'them'}: counted here, but not in the prompts above.`
    : `${conv(a.sessionCount)} in ${wrappedPeriodLabel(w)}.`;
  return `<h3 class="wrapped-section-title">All conversations and their files</h3><p class="insight-quiet">${escapeHtml(note)}</p>${cards}`;
}

/* A chart for each sentence that has one */
function wrappedStoryVizHtml(item, w) {
  const n = w.numbers;
  switch (item.id) {
    case 'projects': {
      const rows = w.projects.filter((p) => p.prompts > 0).slice(0, 5);
      const max = Math.max(...rows.map((p) => p.prompts), 1);
      return `<div class="viz-ranked">${rows
        .map((p, i) => {
          const tip = `${p.name || 'No project'}: ${pluralize(p.prompts, 'prompt')} in ${pluralize(p.sessions, 'session')}${p.id && p.id !== w.projectId ? '. Click to see only this project.' : ''}`;
          const tag = p.id && p.id !== w.projectId ? 'button type="button"' : 'div';
          return `<${tag} class="viz-ranked-row${p.id && p.id !== w.projectId ? ' viz-clickable' : ''}" ${p.id ? `data-wrapped-project="${escapeHtml(p.id)}"` : ''} data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-ranked-name">${escapeHtml(p.name || 'No project')}</span>
            <span class="viz-ranked-track"><span class="viz-ranked-bar viz-s-${p.slot || 'other'}" style="width:${Math.max(1, Math.round((p.prompts / max) * 100))}%;--i:${i}"></span></span>
            <span class="insight-num">${formatCount(p.prompts)}</span>
          </${tag.split(' ')[0]}>`;
        })
        .join('')}</div>`;
    }
    case 'requests': {
      const bins = w.requestSizes || [];
      const max = Math.max(...bins.map((b) => b.requests), 1);
      const cols = bins
        .map((b, i) => {
          const clean = b.requests - b.corrected;
          const tip = `${b.label} ${b.label === '1' ? 'prompt' : 'prompts'}: ${pluralize(b.requests, 'request')}${b.corrected ? `, ${b.corrected} with a correction` : ''}`;
          return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-col-value">${b.requests || ''}</span>
            <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.requests ? Math.max(4, Math.round((b.requests / max) * 100)) : 0}%">${b.corrected ? `<span class="viz-col-seg viz-s-2" style="flex-grow:${b.corrected}"></span>` : ''}${clean ? `<span class="viz-col-seg viz-s-1" style="flex-grow:${clean}"></span>` : ''}</span></span>
            <span class="viz-col-label">${escapeHtml(b.label)}</span>
          </div>`;
        })
        .join('');
      return `<div class="viz-columns viz-columns-small" role="img" aria-label="Requests by the number of prompts they took">${cols}</div>
        <div class="viz-axis-note">prompts per request</div>
        <div class="viz-legend"><span class="viz-legend-item"><span class="viz-swatch viz-s-1"></span>No correction</span><span class="viz-legend-item"><span class="viz-swatch viz-s-2"></span>With a correction</span></div>`;
    }
    case 'files':
      return segmentedBarHtml(
        [
          { name: 'Still as last left', value: n.filesKept, slot: 3 },
          { name: 'Rewritten in a later session', value: n.filesRewrittenLater, slot: 1 },
          { name: 'Changed while a session ran', value: (n.filesChangedInSession || 0) + (n.filesChangedInOtherSession || 0), slot: 1, striped: true },
          { name: 'Rewritten by another app', value: n.filesRewrittenByOtherApp || 0, slot: 4, striped: true },
          { name: 'Changed outside sessions', value: n.filesChangedOutside, slot: 4 },
          { name: 'Changed later', value: n.filesChangedLater - (n.filesChangedInSession || 0) - (n.filesChangedInOtherSession || 0) - (n.filesChangedOutside || 0), slot: 4 },
          { name: 'Gone', value: n.filesGone, slot: 'other' },
          { name: 'Project folder moved or deleted', value: n.filesFolderGone, slot: 'other', striped: true }
        ].filter((p) => p.value > 0),
        { label: 'Files it wrote by what became of them', unit: 'files' }
      );
    case 'errors':
      return segmentedBarHtml(
        [
          { name: 'Worked', value: n.toolCalls - n.toolErrors, slot: 1 },
          { name: 'Failed', value: n.toolErrors, slot: 2 }
        ].filter((p) => p.value > 0),
        { label: 'Tool calls that worked and failed', unit: 'calls' }
      );
    case 'tokens':
      return segmentedBarHtml(
        [
          { name: 'Read from cache', value: n.tokens.cacheRead, slot: 1 },
          { name: 'Read new', value: n.tokens.input, slot: 2 },
          { name: 'Written to cache', value: n.tokens.cacheWrite, slot: 3 },
          { name: 'Written by the model', value: n.tokens.output, slot: 4 }
        ].filter((p) => p.value > 0),
        { label: 'Tokens by kind', unit: 'tokens' }
      );
    case 'context': {
      const c = n.context;
      if (!c?.columns.length) return '';
      const size = (x) => (x >= 1e6 ? `${x / 1e6}M` : `${x / 1000}K`);
      const name = (b) => (b.to === null ? `${size(b.from)}+` : b.from ? `${b.from / 1000}–${size(b.to)}` : `< ${size(b.to)}`);
      const max = Math.max(...c.columns.map((b) => b.prompts), 1);
      const cols = c.columns
        .map((b, i) => {
          const tip = `${name(b)} tokens: ${pluralize(b.prompts, 'prompt')}`;
          return `<div class="viz-col viz-col-static" style="--i:${i}" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
            <span class="viz-col-value">${b.prompts || ''}</span>
            <span class="viz-col-track"><span class="viz-col-stack" style="height:${b.prompts ? Math.max(4, Math.round((b.prompts / max) * 100)) : 0}%">${b.prompts ? `<span class="viz-col-seg viz-s-1" style="flex-grow:1"></span>` : ''}</span></span>
            <span class="viz-col-label">${escapeHtml(name(b))}</span>
          </div>`;
        })
        .join('');
      return `<div class="viz-columns viz-columns-small" role="img" aria-label="Prompts by the size of the context">${cols}</div>
        <div class="viz-axis-note">prompts by tokens in the context</div>`;
    }
    case 'languages': {
      const parts = foldParts(w.languages || [], (l) => l.lines, (l) => l.language);
      for (const p of parts) p.logo = p.other ? null : logoFor('forLanguage', p.name);
      return segmentedBarHtml(parts, { label: 'Lines written by language', unit: 'lines' });
    }
    case 'words': {
      const words = (w.addedWords || []).filter((x) => x.steps > 1).slice(0, 8);
      return `<div class="word-chips">${words.map((x) => `<span class="word-chip">${escapeHtml(x.word)} <span class="chip-count">· ${x.steps}</span></span>`).join('')}</div>`;
    }
    case 'skills': {
      const rows = (w.skills || []).slice(0, 3).map((s) => ({ name: s.name, value: s.calls, figure: `${s.calls}×` }));
      return rankedBarsHtml(rows, { unit: 'uses' });
    }
    case 'stuck':
      return '<button type="button" class="link-btn" data-wrapped-jump="wrapped-stuck">See how it went ↓</button>';
    default:
      return '';
  }
}

export function wrappedSummaryHtml(w) {
  const n = w.numbers;
  const app = w.application?.name || 'the app';
  const keyStats = [
    wrappedStatCount(n.sessionCount, n.sessionCount === 1 ? 'session' : 'sessions'),
    wrappedStatCount(n.promptCount, n.promptCount === 1 ? 'prompt' : 'prompts'),
    wrappedStatCount(n.activeMs, 'active time', { format: formatDuration }),
    n.keptShare !== null && n.keptShare !== undefined ? wrappedStatCount(n.keptShare, 'of the files it wrote still as last left', { format: formatShare }) : wrappedStat('–', 'of the files it wrote still as last left')
  ].join('');
  const overall = (w.story || []).find((s) => s.id === 'overall');
  const glossary = (w.glossary || []).map((g) => `<dt>${escapeHtml(g.term)}</dt><dd>${escapeHtml(g.text)}</dd>`).join('');
  return insightCard(
    `${app} in ${wrappedPeriodLabel(w)}`,
    `${wrappedFilterBarHtml(w)}
     <div class="wrapped-stats wrapped-stats-key">${keyStats}</div>
     ${overall ? `<p class="wrapped-lede">${escapeHtml(overall.text)}</p>` : ''}
     ${wrappedTimelineHtml(w)}
     ${glossary ? `<details class="wrapped-details"><summary>What the words mean</summary><dl class="wrapped-glossary">${glossary}</dl></details>` : ''}
     <details class="wrapped-details"><summary>All the numbers</summary>${wrappedAllNumbersHtml(w)}</details>
     ${w.card && !w.card.reason ? '<button type="button" class="link-btn" data-wrapped-jump="wrapped-share">Make a picture to share ↓</button>' : ''}`,
    { wide: true }
  );
}

export function wrappedStoryCardsHtml(w) {
  const items = (w.story || []).filter((s) => s.id !== 'overall');
  if (!items.length) return '';
  const cards = items
    .map((s, i) => `<section class="wrapped-story-card" style="--i:${i}"><div class="wrapped-story-title">${escapeHtml(s.title)}</div><p class="wrapped-story-text">${escapeHtml(s.text)}</p>${wrappedStoryVizHtml(s, w)}</section>`)
    .join('');
  return `<h3 class="wrapped-section-title">In short</h3>
    <div class="wrapped-story-grid">${cards}</div>
    <p class="insight-quiet wrapped-signals">Requests, corrections and added words are read from the wording of your prompts and the files each one touched: signals, not verdicts.</p>`;
}
