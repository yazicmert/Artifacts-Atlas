/**
 * Wrapped as the window shows it: the result of ArtifactAtlasService.wrappedView cut down to
 * what one screen needs. Paths become names relative to their project; prompt excerpts and
 * words stay display-only (AGENTS.md rule 6): this goes to the local window with the response
 * and is kept nowhere.
 */
import path from 'node:path';
import { promptExcerpt } from '../provenance/session-prompt.js';
import { IMAGE_ONLY_PROMPT } from '../provenance/picture-prompt.js';
import { findingText, wrappedStory, WRAPPED_GLOSSARY } from './wrapped-story.js';

export const WRAPPED_DAY_CHOICES = [7, 30, 90, 365];

function sessionLabel(flow) {
  if (flow.title) return flow.title;
  // Named by words where there are some: a session can start with a picture alone
  const first = flow.steps.find((s) => s.display.firstPrompt && s.display.firstPrompt !== IMAGE_ONLY_PROMPT) || flow.steps[0];
  return first && first.display.firstPrompt ? promptExcerpt(first.display.firstPrompt, 60) : 'Session';
}

function fileName(filePath, projectPath) {
  if (projectPath && filePath.startsWith(projectPath + path.sep)) return path.relative(projectPath, filePath);
  return path.basename(filePath);
}

function stepForWindow(flow, step) {
  const projectPath = flow.project ? flow.project.path : null;
  return {
    sessionId: flow.sessionId,
    sessionLabel: sessionLabel(flow),
    project: flow.project ? flow.project.name : null,
    index: step.index,
    numbers: step.numbers,
    // What was asked, next to what happened
    firstPrompt: step.display.firstPrompt,
    correctionPrompts: step.display.correctionPrompts,
    addedWords: step.display.addedWords.slice(0, 10),
    files: step.files.slice(0, 6).map((f) => ({ name: fileName(f.path, projectPath), edits: f.edits, status: f.status })),
    moreFiles: Math.max(0, step.files.length - 6)
  };
}

/** Requests by the number of prompts they took. */
export const REQUEST_SIZE_BINS = Object.freeze([
  { label: '1', min: 1, max: 1 },
  { label: '2', min: 2, max: 2 },
  { label: '3', min: 3, max: 3 },
  { label: '4–5', min: 4, max: 5 },
  { label: '6+', min: 6, max: Infinity }
]);

export function requestSizes(flows) {
  const bins = REQUEST_SIZE_BINS.map((b) => ({ label: b.label, requests: 0, corrected: 0 }));
  for (const f of flows || []) {
    for (const s of f.steps || []) {
      const i = REQUEST_SIZE_BINS.findIndex((b) => s.numbers.prompts >= b.min && s.numbers.prompts <= b.max);
      if (i < 0) continue;
      bins[i].requests += 1;
      if (s.numbers.corrections > 0) bins[i].corrected += 1;
    }
  }
  return bins;
}

/**
 * The hardest requests, at most two from one project, so the project worked on most (often the
 * latest) does not fill the list on its own.
 */
export function hardestAcrossProjects(wrapped, max, perProject = 2) {
  const projectOf = new Map((wrapped.sessions || []).map((f) => [f.sessionId, f.workspaceId || '']));
  const taken = new Map();
  const out = [];
  for (const h of wrapped.hardestSteps || []) {
    const key = projectOf.get(h.sessionId) ?? '';
    if ((taken.get(key) || 0) >= perProject) continue;
    taken.set(key, (taken.get(key) || 0) + 1);
    out.push(h);
    if (out.length >= max) break;
  }
  return out;
}

export function wrappedForWindow(wrapped, { maxSessions = 25, maxSteps = 8, maxWords = 24 } = {}) {
  const n = wrapped.numbers;
  const known = n.filesWritten - (n.filesFolderGone || 0) - (n.filesUnknown || 0);
  const sessions = [...wrapped.sessions]
    .sort((a, b) => b.numbers.promptCount - a.numbers.promptCount)
    .slice(0, maxSessions)
    .map((flow) => {
      const stuck = flow.numbers.stuckStepIndex !== null ? flow.steps[flow.numbers.stuckStepIndex] : null;
      return {
        id: flow.sessionId,
        label: sessionLabel(flow),
        project: flow.project ? flow.project.name : null,
        extension: flow.extension || null,
        // Known only from the prompt history: prompts and times, no tool calls or files
        fromPromptHistory: Boolean(flow.fromPromptHistory),
        startedAt: flow.numbers.startedAt,
        prompts: flow.numbers.promptCount,
        steps: flow.numbers.stepCount,
        corrections: flow.numbers.corrections,
        interrupts: flow.numbers.interrupts,
        toolErrors: flow.numbers.toolErrors,
        filesWritten: flow.numbers.filesWritten,
        filesKept: flow.numbers.filesKept,
        filesFolderGone: flow.numbers.filesFolderGone || 0,
        activeMs: flow.numbers.activeMs,
        tokens: flow.numbers.tokens.input + flow.numbers.tokens.output + flow.numbers.tokens.cacheRead + flow.numbers.tokens.cacheWrite,
        helperTokens: Object.values(flow.numbers.subagentTokens || {}).reduce((a, b) => a + b, 0),
        compactions: flow.numbers.context ? flow.numbers.context.compactions : 0,
        stuckStep: stuck ? stepForWindow(flow, stuck) : null
      };
    });
  const view = {
    application: wrapped.application,
    period: wrapped.period,
    numbers: {
      ...n,
      languages: undefined,
      markdown: undefined,
      skills: undefined,
      docs: undefined,
      // Of the files that can be looked for: a project folder that moved says nothing about them,
      // nor does a file whose write has no time in the record
      keptShare: known > 0 ? n.filesKept / known : null,
      correctedStepShare: n.stepCount ? n.stepsWithCorrections / n.stepCount : null
    },
    // Each project keeps the color the timeline gave it
    projects: wrapped.projects.slice(0, 12).map((p) => {
      const t = wrapped.timeline ? wrapped.timeline.projects.find((x) => (x.id || null) === (p.id || null)) : null;
      return { ...p, path: undefined, slot: t ? t.slot : 'other' };
    }),
    // The AI extensions of a scanned editor: those with sessions, and how each one's went
    extensions: wrapped.extensions || null,
    projectCount: wrapped.projects.filter((p) => p.prompts > 0).length,
    sessions,
    sessionCount: wrapped.sessions.length,
    hardestSteps: hardestAcrossProjects(wrapped, maxSteps).map((h) => stepForWindow(wrapped.sessions.find((f) => f.sessionId === h.sessionId), h.step)),
    // How many prompts each request took: 1, 2, 3, 4–5, 6 or more
    requestSizes: requestSizes(wrapped.sessions),
    timeline: wrapped.timeline || null,
    // What the traces show when they are compared: numbers, and the first prompts of examples
    results: wrapped.results && wrapped.results.totals.changes > 0
      ? { ...wrapped.results, findings: wrapped.results.findings.map((f) => ({ ...f, ...findingText(f) })) }
      : null,
    // Conversations whose records cannot be read: when and what files, never a prompt
    activity: wrapped.activity || null,
    retention: wrapped.retention || null,
    addedWords: wrapped.display.addedWords.slice(0, maxWords),
    // What the write and edit tool calls wrote: languages, Markdown, and the skills used
    languages: (n.languages || []).slice(0, 20),
    markdown: {
      kinds: n.markdown ? n.markdown.kinds : [],
      elements: n.markdown ? n.markdown.elements : {},
      headings: (wrapped.display.markdownHeadings || []).slice(0, 20)
    },
    // Skills by how often they were used, with how each use started (never where from: a path)
    // and in which projects, by their names
    skills: (n.skills || []).filter((k) => k.calls > 0).slice(0, 15).map((k) => ({ name: k.name, calls: k.calls, sessions: k.sessions, via: k.via, subagent: k.subagent, places: (k.places || []).map((p) => ({ name: p.name || null, calls: p.calls })) })),
    // Skills whose file was only read, which is no use of them
    skillsLooked: (n.skills || []).filter((k) => !k.calls && k.looked > 0).map((k) => k.name),
    skillsByHow: (n.skills || []).reduce((acc, k) => {
      for (const [v, c] of Object.entries(k.via || {})) acc[v] = (acc[v] || 0) + c;
      return acc;
    }, {}),
    // Instructions and other Markdown files: shown by name (wrappedView), never by full path
    docs: {
      byHow: n.docs ? n.docs.byHow : {},
      fileCount: n.docs ? n.docs.files.length : 0,
      files: (n.docs ? n.docs.files : []).slice(0, 15).map((d) => ({
        name: d.name || path.basename(d.path),
        kind: d.kind,
        sessions: d.sessions,
        loaded: d.loaded,
        read: d.read,
        shell: d.shell,
        written: d.written,
        reads: d.reads,
        writes: d.writes
      }))
    },
    skillSources: (wrapped.skillSources || [])
      .filter((s) => s.skills > 0 || s.plugins > 0 || s.calls > 0)
      .sort((a, b) => b.skills - a.skills || b.calls - a.calls)
      .slice(0, 12)
      .map((s) => ({
        id: s.id, kind: s.kind, label: s.label, skills: s.skills, plugins: s.plugins, calls: s.calls,
        skillNames: s.skillNames.slice(0, 8), moreSkills: Math.max(0, Math.max(s.skills, s.skillNames.length) - 8),
        unused: s.unused || 0, unusedNames: (s.unusedNames || []).slice(0, 12), moreUnused: Math.max(0, (s.unused || 0) - 12)
      })),
    // Installed skills that no use in this period names, over every source
    skillsUnused: (wrapped.skillSources || []).reduce((n, s) => n + (s.unused || 0), 0),
    dayChoices: WRAPPED_DAY_CHOICES
  };
  // What the numbers say, in a few plain sentences, and what the words mean
  view.story = wrappedStory(view);
  view.glossary = WRAPPED_GLOSSARY;
  return view;
}
