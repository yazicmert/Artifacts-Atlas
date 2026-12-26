/**
 * One change or one prompt of the network the window shows, read from its record because the
 * user opened it, and kept nowhere (AGENTS.md rule 6). The window names the session, the prompt
 * and the file as the network does, never by a path; another app's only while the user allows its
 * prompts (`peerPrompts`).
 */
import path from 'node:path';
import { holdsSecrets } from '../classification/classification-engine.js';
import { previewOfText } from '../insights/change-text.js';
import { buildWrapped } from '../insights/prompt-flow.js';
import { promptReasoning as reasoningOf } from '../insights/prompt-reasoning.js';

/** The network shown and the session named, or an error: `unknown` for one the network does not have. */
function openedSession(service, { sessionId, turn, peerPrompts = [] }, unknown) {
  const { openedNetwork: opened, activeState: state } = service;
  if (opened?.state !== state) throw new Error('NETWORK_NOT_OPEN');
  const session = opened.sessions.get(sessionId);
  const isAllowed = !session?.peer || (peerPrompts.includes(session.peer) && (state.peers || []).some((p) => p.key === session.peer));
  if (!session || !isAllowed || !Number.isSafeInteger(turn) || turn < 0) throw new Error(unknown);
  return { opened, source: session.source };
}

async function readOne(service, source, options) {
  const { sessions } = await buildWrapped([source], { platformServices: service.platformServices, withLinks: true, ...options });
  return sessions[0];
}

/**
 * What one prompt changed in one file, as its record has it (change-text.js). Never of a file for
 * keys, passwords or sign-ins, nor of a protected place.
 */
export async function promptChange(service, { file, ...asked } = {}) {
  const { opened, source } = openedSession(service, asked, 'UNKNOWN_CHANGE');
  const { keyOf } = opened;
  const target = opened.files.get(file);
  if (!target) throw new Error('UNKNOWN_CHANGE');
  if (holdsSecrets(target) || service.platformServices.isProtectedSystemPath(target)) return { withheld: true, changes: [] };
  const isTarget = (p) => keyOf(p) === keyOf(target);
  const flow = await readOne(service, source, { textOf: isTarget });
  const changes = (flow?.links || []).filter((l) => l.kind === 'changed' && l.turn === asked.turn && isTarget(l.path));
  return {
    withheld: false,
    changes: changes.map((l) => ({ at: l.time, by: l.how, subagent: Boolean(l.subagent), copy: keyOf.copy(l.path), text: l.text ? previewOfText(l.text) : null }))
  };
}

/**
 * How the AI worked its way from one prompt to what it did: what it looked at, wrote, thought
 * and did, in order (prompt-reasoning.js). The only place where what an AI wrote is read: now,
 * of the one prompt the user opened.
 */
export async function promptReasoning(service, asked = {}) {
  const { opened, source } = openedSession(service, asked, 'UNKNOWN_PROMPT');
  const { turn } = asked;
  const flow = await readOne(service, source, { notesOf: turn });
  const prompt = flow?.prompts?.[turn];
  if (!prompt) throw new Error('UNKNOWN_PROMPT');
  // A file is named by its name only, and by its key where the window has it already
  const known = new Map([...opened.files].map(([key, p]) => [opened.keyOf(p), key]));
  const nameOf = (p) => ({ name: path.basename(p), key: known.get(opened.keyOf(p)) || null });
  const ofPrompt = (list) => list.filter((x) => x.turn === turn);
  const { text, time, interrupted } = prompt;
  return reasoningOf(
    {
      text,
      time,
      interrupted,
      notes: flow.notes,
      calls: ofPrompt(flow.calls),
      skills: ofPrompt(flow.skillUses).filter((s) => !s.subagent && !s.looked),
      changed: ofPrompt(flow.links).filter((l) => l.kind === 'changed').map((l) => l.path)
    },
    nameOf
  );
}
