/**
 * Wrapped over several sessions: totals, the files each once, languages, Markdown, skills, the
 * hardest steps and the words most often added after a first prompt. Pure, from the flows
 * session-flow.js gives.
 */
import { filesOver } from './file-outcomes.js';
import { entryOf, noVias, SKILL_VIAS } from './session-flow.js';
import { addTokens, noTokens } from './token-use.js';
import { fold } from './words.js';

const DOC_VIAS = ['loaded', 'read', 'shell', 'written'];
const CONTEXT_STEPS = [50e3, 100e3, 200e3, 400e3, 700e3];

const sumOf = (list, valueOf) => list.reduce((n, x) => n + (Number(valueOf(x)) || 0), 0);
const maxOf = (list) => list.reduce((n, x) => Math.max(n, x || 0), 0);

function medianOf(list) {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
}
const wholeMedian = (list) => (list.length ? Math.round(medianOf(list)) : null);

/** How many prompts began with a context of each size; the empty columns at the end are left out. */
function columnsOf(sizes) {
  const columns = [0, ...CONTEXT_STEPS].map((from, i) => ({ from, to: CONTEXT_STEPS[i] ?? null, prompts: 0 }));
  for (const n of sizes) columns[CONTEXT_STEPS.filter((s) => n >= s).length].prompts += 1;
  return columns.slice(0, columns.findLastIndex((c) => c.prompts) + 1);
}

/** How full the context was over several sessions, with the prompts in columns by its size. */
function contextOver(flows) {
  const told = flows.map((f) => f.numbers.context).filter(Boolean);
  if (!told.length) return null;
  const sizes = told.flatMap((c) => c.sizes);
  const shares = told.flatMap((c) => c.shares);
  return {
    prompts: sizes.length,
    typical: wholeMedian(sizes),
    peak: maxOf(told.map((c) => c.peak)) || null,
    // Only when every one of these prompts has a limit recorded
    typicalShare: shares.length && shares.length === sizes.length ? medianOf(shares) : null,
    atEnd: told.some((c) => c.atEnd),
    columns: columnsOf(sizes),
    compactions: sumOf(told, (c) => c.compactions),
    asked: sumOf(told, (c) => c.asked),
    sessionsCompacted: told.filter((c) => c.compactions).length,
    compactedAt: wholeMedian(told.flatMap((c) => c.compactedAt))
  };
}

function tokensOver(flows) {
  const out = { tokens: noTokens(), subagentTokens: noTokens(), models: {} };
  for (const { numbers } of flows) {
    addTokens(out.tokens, numbers.tokens);
    addTokens(out.subagentTokens, numbers.subagentTokens);
    for (const [m, n] of Object.entries(numbers.models)) out.models[m] = (out.models[m] || 0) + n;
  }
  return out;
}

/** The files more than one session wrote: by the scan's recorded writes, else by these sessions'. */
function filesInManySessions(writers, history) {
  return [...writers].filter(([p, ids]) => new Set([...ids, ...(history ? history.sessionsWriting(p) : [])]).size > 1).length;
}

/** Files written, by a name each has (`nameOf`; without one it is left out), the most lines first. */
function writtenBy(files, key, nameOf) {
  const groups = new Map();
  for (const file of files) {
    const name = nameOf(file);
    if (key === 'kind' && !name) continue;
    const g = entryOf(groups, name, () => ({ [key]: name, files: new Set(), writes: 0, lines: 0 }));
    g.files.add(file.path);
    g.writes += file.writes;
    g.lines += file.lines;
  }
  return [...groups.values()].map((g) => ({ ...g, files: g.files.size })).sort((a, b) => b.lines - a.lines || b.files - a.files);
}

function markdownOver(files) {
  const elements = {};
  for (const file of files) {
    if (!file.markdownKind) continue;
    for (const [k, n] of Object.entries(file.markdown || {})) elements[k] = (elements[k] || 0) + n;
  }
  return { kinds: writtenBy(files, 'kind', (f) => f.markdownKind), elements };
}

/** Skills: uses, the sessions and projects that used each, and how they were started. */
function skillsOver(flows) {
  const skills = new Map();
  for (const { workspaceId, numbers } of flows) {
    for (const s of numbers.skills || []) {
      const e = entryOf(skills, s.name, () => ({ name: s.name, calls: 0, sessions: 0, via: noVias(), subagent: 0, looked: 0, where: null, places: new Map() }));
      e.calls += s.calls;
      e.looked += s.looked || 0;
      e.subagent += s.subagent || 0;
      e.where ||= s.where || null;
      for (const v of SKILL_VIAS) e.via[v] += s.via[v] || 0;
      if (!s.calls) continue;
      e.sessions += 1;
      entryOf(e.places, workspaceId, () => ({ workspaceId, calls: 0 })).calls += s.calls;
    }
  }
  return [...skills.values()].map((e) => ({ ...e, places: [...e.places.values()] })).sort((a, b) => b.calls - a.calls || b.sessions - a.sessions || a.name.localeCompare(b.name));
}

/**
 * Markdown files the app loaded, read or wrote: per file, the sessions for each, and how many
 * (session, file) pairs each way counts.
 */
function docsOver(flows) {
  const docs = new Map();
  for (const d of flows.flatMap((f) => f.numbers.docs || [])) {
    const e = entryOf(docs, d.path, () => ({ path: d.path, kind: d.kind, sessions: 0, loaded: 0, read: 0, shell: 0, written: 0, reads: 0, writes: 0 }));
    e.sessions += 1;
    for (const v of DOC_VIAS) if (d[v] > 0) e[v] += 1;
    e.reads += d.read + d.shell;
    e.writes += d.written;
  }
  const files = [...docs.values()].sort((a, b) => b.sessions - a.sessions || b.reads + b.writes - (a.reads + a.writes) || a.path.localeCompare(b.path));
  return { files, byHow: Object.fromEntries(DOC_VIAS.map((v) => [v, sumOf(files, (d) => d[v])])) };
}

/** The words most often added after a step's first prompt. Display only. */
function addedWordsOver(flows) {
  const words = new Map();
  for (const { display } of flows.flatMap((f) => f.steps)) {
    display.addedWordKeys.forEach((key, i) => {
      entryOf(words, key, () => ({ word: display.addedWords[i], steps: 0 })).steps += 1;
    });
  }
  return [...words.values()].sort((a, b) => b.steps - a.steps).slice(0, 25);
}

/** The headings most files have. Display only. */
function headingsOver(flows) {
  const headings = new Map();
  for (const text of flows.flatMap((f) => f.display.headings)) entryOf(headings, fold(text), () => ({ text, files: 0 })).files += 1;
  return [...headings.values()].sort((a, b) => b.files - a.files || a.text.localeCompare(b.text)).slice(0, 30);
}

/** Wrapped for the flows of a set of sessions; `agentSessions` had no prompt of the person. */
export function wrappedOf(flows, { history = null, agentSessions = 0 } = {}) {
  const total = (key) => sumOf(flows, (f) => f.numbers[key]);
  const steps = flows.flatMap((f) => f.steps.map((step) => ({ sessionId: f.sessionId, title: f.title, step })));
  const written = flows.flatMap((f) => f.written);
  const { outcomes, writers } = filesOver(flows);
  const promptCount = total('promptCount');
  const stepCount = total('stepCount');
  return {
    numbers: {
      sessionCount: flows.length,
      promptCount,
      stepCount,
      promptsPerStep: stepCount ? promptCount / stepCount : 0,
      stepsWithCorrections: steps.filter((s) => s.step.numbers.corrections > 0).length,
      corrections: total('corrections'),
      interrupts: total('interrupts'),
      toolCalls: total('toolCalls'),
      toolErrors: total('toolErrors'),
      // Files across sessions: each once, as the last session that wrote it left it
      ...outcomes,
      filesInManySessions: filesInManySessions(writers, history),
      activeMs: total('activeMs'),
      ...tokensOver(flows),
      agentSessions,
      context: contextOver(flows),
      // From what the write and edit tool calls carried
      languages: writtenBy(written, 'language', (f) => f.language),
      markdown: markdownOver(written),
      skills: skillsOver(flows),
      docs: docsOver(flows)
    },
    sessions: flows,
    hardestSteps: steps.filter((s) => s.step.numbers.stuckScore > 0).sort((a, b) => b.step.numbers.stuckScore - a.step.numbers.stuckScore),
    display: { addedWords: addedWordsOver(flows), markdownHeadings: headingsOver(flows) }
  };
}
