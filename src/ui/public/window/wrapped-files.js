/** What Wrapped says of files and skills: languages, Markdown, the skills and documents used. */
import { foldParts, rankedBarsHtml, segmentedBarHtml, vizTableHtml } from '/window/charts.js';
import { insightCard } from '/window/insights-cards.js';
import { logoFor } from '/window/marks.js';
import { escapeHtml, formatCount, pluralize } from '/window/words.js';

export function wrappedLanguagesHtml(w) {
  const langs = w.languages || [];
  if (!langs.length) return '';
  const totalLines = langs.reduce((n, l) => n + l.lines, 0);
  const totalFiles = langs.reduce((n, l) => n + l.files, 0);
  const parts = foldParts(langs, (l) => l.lines, (l) => l.language);
  for (const p of parts) p.logo = p.other ? null : logoFor('forLanguage', p.name);
  return insightCard(
    'Languages written',
    `<div class="insight-meta">${formatCount(totalLines)} lines in ${pluralize(totalFiles, 'file')}, by language</div>
     ${segmentedBarHtml(parts, { label: `Lines written by language: ${parts.map((p) => `${p.name} ${Math.round((p.value / totalLines) * 100)}%`).join(', ')}`, unit: 'lines' })}
     ${vizTableHtml(['Language', 'Files', 'Writes', 'Lines'], langs.map((l) => [l.language, l.files, l.writes, l.lines]), undefined, { logos: langs.map((l) => logoFor('forLanguage', l.language)) })}
     <p class="insight-quiet">Lines carried by the app's write and edit tool calls, by file name; a file rewritten counts again. Files made by commands are not counted.</p>`
  );
}

const MARKDOWN_ELEMENT_LABELS = {
  headings: 'Headings',
  listItems: 'List items',
  tasks: 'Checklist items',
  tableRows: 'Table rows',
  codeBlocks: 'Code blocks',
  links: 'Links',
  paragraphs: 'Paragraphs'
};

export function wrappedMarkdownHtml(w) {
  const md = w.markdown || {};
  const kinds = md.kinds || [];
  if (!kinds.length) return '';
  const totalLines = kinds.reduce((n, k) => n + k.lines, 0);
  const parts = foldParts(kinds, (k) => k.lines, (k) => k.kind);
  const elements = Object.entries(MARKDOWN_ELEMENT_LABELS)
    .map(([key, name]) => ({ name, value: Number(md.elements?.[key] || 0) }))
    .filter((e) => e.value > 0)
    .sort((a, b) => b.value - a.value);
  const headings = (md.headings || [])
    .map((h) => `<span class="word-chip">${escapeHtml(h.text)}${h.files > 1 ? ` <span class="chip-count" title="In ${h.files} files">· ${h.files}</span>` : ''}</span>`)
    .join('');
  return insightCard(
    'Markdown written',
    `<div class="insight-meta">${formatCount(totalLines)} lines in ${pluralize(kinds.reduce((n, k) => n + k.files, 0), 'Markdown file')}, by kind of document</div>
     ${segmentedBarHtml(parts, { label: `Markdown lines by kind: ${parts.map((p) => `${p.name} ${Math.round((p.value / totalLines) * 100)}%`).join(', ')}`, unit: 'lines' })}
     ${vizTableHtml(['Kind', 'Files', 'Writes', 'Lines'], kinds.map((k) => [k.kind, k.files, k.writes, k.lines]))}
     ${elements.length ? `<div class="insight-subtitle">What it was made of</div>${rankedBarsHtml(elements, { unit: '' })}` : ''}
     ${headings ? `<div class="insight-subtitle">Headings written most</div><div class="word-chips">${headings}</div>` : ''}
     <p class="insight-quiet">The kind comes from the file's name and folder. Headings are shown here only and kept nowhere.</p>`
  );
}

const SKILL_SOURCE_KIND_LABELS = { github: 'GitHub', git: 'Git', local: 'Local folder', linked: 'Linked', own: 'Skills folder', url: 'Address', builtin: 'Built in', project: 'Project', unknown: 'Unknown', none: 'Not found' };

/* Ways a skill or a document came into a session. Each keeps its color slot whatever the
   counts, so a color always means the same way. */
const SKILL_HOW = [
  ['tool', 'Called by the app'],
  ['typed', 'Chosen in a prompt'],
  ['read', 'SKILL.md read'],
  ['shell', 'Read by a command']
];
const DOC_HOW = [
  ['loaded', 'Loaded as instructions'],
  ['read', 'Read by a tool'],
  ['shell', 'Read by a command'],
  ['written', 'Written']
];

function howParts(counts, hows) {
  return hows
    .map(([key, name], i) => ({ name, value: Number(counts?.[key] || 0), slot: i + 1, other: false }))
    .filter((p) => p.value > 0);
}

function howText(counts, hows) {
  return hows
    .filter(([key]) => counts?.[key] > 0)
    .map(([key, name]) => `${name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())} ${formatCount(counts[key])}`)
    .join(' · ');
}

/* The projects a skill was used in, by name: "garden-shop 3×, docs 1×" */
function skillPlaces(u) {
  const places = (u.places || []).filter((p) => p.name);
  const shown = places.slice(0, 3).map((p) => `${p.name}${places.length > 1 ? ` ${p.calls}×` : ''}`);
  return `${shown.join(', ')}${places.length > shown.length ? ` and ${pluralize(places.length - shown.length, 'more project')}` : ''}`;
}

export function wrappedSkillsHtml(w) {
  const sources = w.skillSources || [];
  const used = w.skills || [];
  if (!sources.length && !used.length) return '';
  const sourceRows = sources.map((s) => ({
    name: s.label,
    logo: logoFor('forSkillSource', s),
    value: s.skills || s.calls,
    figure: s.kind === 'none' ? `used ${s.calls}×` : `${pluralize(s.skills, 'skill')}${s.calls ? ` · used ${s.calls}×` : ''}`,
    note: [SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind, s.plugins ? pluralize(s.plugins, 'plugin') : ''].filter(Boolean).join(' · '),
    sub: s.skillNames.length ? `${s.skillNames.map(escapeHtml).join(', ')}${s.moreSkills ? ` and ${s.moreSkills} more` : ''}` : ''
  }));
  const usedRows = used.map((u) => ({
    name: u.name,
    value: u.calls,
    figure: `${u.calls}×`,
    note: howText(u.via, SKILL_HOW),
    sub: escapeHtml(
      [`in ${pluralize(u.sessions || 1, 'session')}`, skillPlaces(u), howText(u.via, SKILL_HOW), u.subagent ? `${formatCount(u.subagent)} by subagents` : ''].filter(Boolean).join(' · ')
    )
  }));
  const how = howParts(w.skillsByHow, SKILL_HOW);
  const howTotal = how.reduce((n, p) => n + p.value, 0);
  // Installed but named by no use in this period (only said when the period has sessions)
  const unusedSources = (w.numbers?.sessionCount || 0) > 0 ? sources.filter((s) => s.unused > 0) : [];
  const unusedRows = unusedSources.map((s) => ({
    name: s.label,
    logo: logoFor('forSkillSource', s),
    value: s.unused,
    figure: `${formatCount(s.unused)} of ${formatCount(s.skills)}`,
    note: SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind,
    sub: `${s.unusedNames.map(escapeHtml).join(', ')}${s.moreUnused ? ` and ${formatCount(s.moreUnused)} more` : ''}`
  }));
  const unusedHtml = unusedRows.length
    ? `<div class="insight-subtitle">Installed, not used in this period</div>
       <div class="insight-meta">${pluralize(w.skillsUnused || unusedRows.reduce((n, r) => n + r.value, 0), 'installed skill')} no session of this period used</div>
       ${rankedBarsHtml(unusedRows, { unit: 'skills', stacked: true })}
       ${vizTableHtml(['Source', 'Not used', 'Installed'], unusedSources.map((s) => [s.label, s.unused, s.skills]), 'Show as a table', { logos: unusedSources.map((s) => logoFor('forSkillSource', s)) })}
       <p class="insight-quiet">From the session records still on disk. Apps delete old records (Claude Code after cleanupPeriodDays), so a skill used before that, or typed as a /command in a session known only from the prompt history, shows here too. A skill counts as used when a use names it as the app calls it.</p>`
    : '';
  return insightCard(
    'Skills',
    `${how.length ? `<div class="insight-subtitle">How they were started</div>${segmentedBarHtml(how, { label: `Skill uses by how they started: ${how.map((p) => `${p.name} ${Math.round((p.value / howTotal) * 100)}%`).join(', ')}`, unit: 'uses' })}` : ''}
     ${usedRows.length ? `<div class="insight-subtitle">Used most in this period</div>${rankedBarsHtml(usedRows, { unit: 'uses', stacked: true })}<button type="button" class="chip-btn wrapped-to-skills" data-wrapped-skills>Show Their Prompts in Network</button>` : '<p class="insight-quiet">No skill was used in this period.</p>'}
     ${sources.length ? `<div class="insight-subtitle">Where they came from</div>${rankedBarsHtml(sourceRows, { unit: 'skills', stacked: true })}` : '<p class="insight-quiet">No installed skills or plugins were found in the folders this scan read.</p>'}
     ${(w.skillsLooked || []).length ? `<p class="insight-quiet">Only the SKILL.md was read, which is no use of it: ${escapeHtml(w.skillsLooked.slice(0, 8).join(', '))}${w.skillsLooked.length > 8 ? ` and ${w.skillsLooked.length - 8} more` : ''}.</p>` : ''}
     ${unusedHtml}
     ${vizTableHtml(['Skill', 'Uses', 'Sessions', ...SKILL_HOW.map(([, name]) => name)], used.map((u) => [u.name, u.calls, u.sessions || 1, ...SKILL_HOW.map(([key]) => u.via?.[key] || 0)]), 'Show uses as a table')}
     ${vizTableHtml(['Source', 'Kind', 'Plugins', 'Skills', 'Used'], sources.map((s) => [s.label, SKILL_SOURCE_KIND_LABELS[s.kind] || s.kind, s.plugins, s.skills, s.calls]), 'Show sources as a table', { logos: sources.map((s) => logoFor('forSkillSource', s)) })}
     <p class="insight-quiet">A use is a call of the Skill tool, a skill typed as a /command (or chosen with $ in Codex and ChatGPT), or, in apps that start skills that way, its SKILL.md read by a tool or named by a command (inferred from the command, which is read here and kept nowhere). Claude Code has the Skill tool, so a SKILL.md read there is not a use, nor is one read in a session that wrote it. Sources come from the app's plugin lists, each skill folder's Git address, the path the app loaded a skill from, and a project's own skills folder (.claude/skills, or .agents/skills for Codex) when project folders are scanned; nothing is fetched.</p>`
  );
}

export function wrappedDocsHtml(w) {
  const docs = w.docs || {};
  const files = docs.files || [];
  if (!files.length) return '';
  const how = howParts(docs.byHow, DOC_HOW);
  const howTotal = how.reduce((n, p) => n + p.value, 0);
  const rows = files.map((d) => ({
    name: d.name,
    logo: logoFor('forInstructionFile', d.name),
    value: d.sessions,
    figure: pluralize(d.sessions, 'session'),
    note: d.kind,
    sub: escapeHtml(
      [
        d.kind,
        d.loaded ? `loaded in ${formatCount(d.loaded)}` : '',
        d.reads ? `read ${formatCount(d.reads)}×` : '',
        d.writes ? `written ${formatCount(d.writes)}×` : ''
      ]
        .filter(Boolean)
        .join(' · ')
    )
  }));
  return insightCard(
    'Instructions & docs',
    `<div class="insight-meta">${pluralize(docs.fileCount || files.length, 'Markdown file')} the app loaded, read or wrote</div>
     ${how.length ? `${segmentedBarHtml(how, { label: `Markdown files by how they were used, counted once per session: ${how.map((p) => `${p.name} ${Math.round((p.value / howTotal) * 100)}%`).join(', ')}`, unit: 'session files' })}` : ''}
     <div class="insight-subtitle">In the most sessions</div>
     ${rankedBarsHtml(rows, { unit: 'sessions', stacked: true })}
     ${vizTableHtml(['File', 'Kind', 'Sessions', 'Loaded', 'Read', 'By command', 'Written'], files.map((d) => [d.name, d.kind, d.sessions, d.loaded, d.read, d.shell, d.written]), undefined, { logos: files.map((d) => logoFor('forInstructionFile', d.name)) })}
     <p class="insight-quiet">From the paths in the session records: instructions the app put in context, files its tools read or wrote, and files a command names (inferred). Each way counts once per session. What the files say is never read.</p>`
  );
}
