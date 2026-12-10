/**
 * Wrapped as the window shows it: the result of ArtifactAtlasService.wrappedView cut down to
 * what one screen needs. Paths become names relative to their project; prompt excerpts and
 * words stay display-only (AGENTS.md rule 6): this goes to the local window with the response
 * and is kept nowhere.
 */
import path from 'node:path';
import { promptExcerpt } from '../provenance/session-prompt.js';

export const WRAPPED_DAY_CHOICES = [7, 30, 90, 365];

function sessionLabel(flow) {
  if (flow.title) return flow.title;
  const first = flow.steps[0];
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

export function wrappedForWindow(wrapped, { maxSessions = 25, maxSteps = 8, maxWords = 24 } = {}) {
  const n = wrapped.numbers;
  const sessions = [...wrapped.sessions]
    .sort((a, b) => b.numbers.promptCount - a.numbers.promptCount)
    .slice(0, maxSessions)
    .map((flow) => {
      const stuck = flow.numbers.stuckStepIndex !== null ? flow.steps[flow.numbers.stuckStepIndex] : null;
      return {
        id: flow.sessionId,
        label: sessionLabel(flow),
        project: flow.project ? flow.project.name : null,
        startedAt: flow.numbers.startedAt,
        prompts: flow.numbers.promptCount,
        steps: flow.numbers.stepCount,
        corrections: flow.numbers.corrections,
        interrupts: flow.numbers.interrupts,
        toolErrors: flow.numbers.toolErrors,
        filesWritten: flow.numbers.filesWritten,
        filesKept: flow.numbers.filesKept,
        activeMs: flow.numbers.activeMs,
        tokens: flow.numbers.tokens.input + flow.numbers.tokens.output + flow.numbers.tokens.cacheRead + flow.numbers.tokens.cacheWrite,
        stuckStep: stuck ? stepForWindow(flow, stuck) : null
      };
    });
  return {
    application: wrapped.application,
    period: wrapped.period,
    numbers: {
      ...n,
      languages: undefined,
      markdown: undefined,
      skills: undefined,
      keptShare: n.filesWritten ? n.filesKept / n.filesWritten : null,
      correctedStepShare: n.stepCount ? n.stepsWithCorrections / n.stepCount : null
    },
    projects: wrapped.projects.slice(0, 12).map((p) => ({ ...p, path: undefined })),
    sessions,
    sessionCount: wrapped.sessions.length,
    hardestSteps: wrapped.hardestSteps.slice(0, maxSteps).map((h) => stepForWindow(wrapped.sessions.find((f) => f.sessionId === h.sessionId), h.step)),
    addedWords: wrapped.display.addedWords.slice(0, maxWords),
    // What the write and edit tool calls wrote: languages, Markdown, and the skills used
    languages: (n.languages || []).slice(0, 20),
    markdown: {
      kinds: n.markdown ? n.markdown.kinds : [],
      elements: n.markdown ? n.markdown.elements : {},
      headings: (wrapped.display.markdownHeadings || []).slice(0, 20)
    },
    skills: (n.skills || []).slice(0, 15),
    skillSources: (wrapped.skillSources || [])
      .filter((s) => s.skills > 0 || s.plugins > 0 || s.calls > 0)
      .sort((a, b) => b.skills - a.skills || b.calls - a.calls)
      .slice(0, 12)
      .map((s) => ({ id: s.id, kind: s.kind, label: s.label, skills: s.skills, plugins: s.plugins, calls: s.calls, skillNames: s.skillNames.slice(0, 8), moreSkills: Math.max(0, s.skillNames.length - 8) })),
    dayChoices: WRAPPED_DAY_CHOICES
  };
}
