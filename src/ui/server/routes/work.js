import fs from 'node:fs';
import { refuse } from '../http.js';
import { extensionsWithSessions, hasAiExtensions } from '../../../graph/editor-extensions.js';
import { HISTORY_PROJECT_KEY } from '../../../insights/prompt-history.js';
import { cardPng, shareCard } from '../../../insights/share-card.js';
import { WRAPPED_DAY_CHOICES, wrappedForWindow } from '../../../insights/wrapped-view.js';

const DAY_MS = 86400000;

/** The last so many days, one of the offered choices, or null for everything. */
const daysAsked = (ask) => {
  const days = Number(ask.get('days'));
  return WRAPPED_DAY_CHOICES.includes(days) ? days : null;
};
const daysBack = (days) => (days ? Date.now() - days * DAY_MS : null);

/** A week or month picked on the timeline: its first and last millisecond. */
function rangeAsked(ask) {
  if (!ask.has('from') || !ask.has('to')) return null;
  const from = Number(ask.get('from'));
  const to = Number(ask.get('to'));
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from < to ? { from, to } : null;
}

/** Wrapped and Network: what is read from the sessions' records when the user opens it. */
export function workRoutes(atlas) {
  const { activeService, currentMode, jobs, editorExtensionsNow, peerAppsNow, peerPromptsAllowed, exportPath, showInFolder } = atlas;

  /** Reads for the newest request only: one that is still reading for an older one is stopped. */
  const newestOnly = async (view, read) => {
    jobs[view]?.abort();
    const abort = (jobs[view] = new AbortController());
    try {
      return await read(abort.signal);
    } catch (err) {
      if (err?.message === 'WRAPPED_CANCELLED') return refuse(409, 'WRAPPED_CANCELLED');
      throw err;
    } finally {
      if (jobs[view] === abort) jobs[view] = null;
    }
  };

  /** Reads one thing of the network the window shows; `unknown` is the code when it is not in it. */
  const openedNow = async (unknown, read) => {
    try {
      return await read();
    } catch (err) {
      if (err?.message === 'NETWORK_NOT_OPEN') return refuse(409, err.message);
      if (err?.message === unknown) return refuse(404, unknown);
      throw err;
    }
  };

  /**
   * The editor's other AI extensions: their sessions are in a folder of their own, which the
   * user has not added to this scan, or are not in a record Atlas can read.
   */
  const addExtensionsNotRead = (extensions) => {
    const shown = new Set(extensions.choices.map((e) => e.key));
    const inEditor = editorExtensionsNow().extensions;
    extensions.elsewhere = inEditor.filter((e) => e.elsewhere && !e.elsewhere.included).map((e) => ({ key: e.key, name: e.name, folder: e.elsewhere.folder, here: shown.has(e.key) }));
    extensions.unreadable = inEditor.filter((e) => !e.elsewhere && !shown.has(e.key)).map((e) => e.name);
  };

  return {
    // Wrapped: how the work in the scanned sessions went. Prompts are read from the
    // transcripts now and sent to this window only (AGENTS.md rule 6)
    'GET /api/wrapped': async ({ url }) => {
      const service = activeService();
      const state = service.activeState;
      if (!state?.scan) return refuse(409, 'NO_SCAN');
      const ask = url.searchParams;
      const range = rangeAsked(ask);
      const days = range ? null : daysAsked(ask);
      const projectId = ask.get('project') || null;
      // A project folder named only by the prompt history has a key made from its path
      const historyKey = projectId && HISTORY_PROJECT_KEY.test(projectId) ? projectId : null;
      const project = projectId && !historyKey ? (state.workspaces || []).find((w) => w.id === projectId) : null;
      if (projectId && !project && !historyKey) return refuse(404, 'UNKNOWN_PROJECT');
      // One AI extension of a scanned editor
      const extensionKey = ask.get('extension') || null;
      if (extensionKey && !extensionsWithSessions(state.sessions).some((e) => e.key === extensionKey)) return refuse(404, 'UNKNOWN_EXTENSION');
      return newestOnly('wrapped', async (signal) => {
        const wrapped = await service.wrappedView({
          from: range ? range.from : daysBack(days),
          to: range ? range.to : null,
          projectPath: project ? project.canonicalPath : null,
          projectKey: historyKey,
          extensionKey,
          signal
        });
        const view = wrappedForWindow(wrapped);
        if (!extensionKey && view.extensions && hasAiExtensions(service.activeState)) addExtensionsNotRead(view.extensions);
        return { wrapped: { ...view, card: shareCard(service.activeState, { sample: currentMode() === 'demo' }), days, range, projectId: project ? project.id : historyKey } };
      });
    },

    // The picture to share, as the window drew it: written to the data folder and shown there.
    // Only a PNG of its size is taken, under a name made here; it is sent nowhere
    'POST /api/share-card': async ({ readBody }) => {
      const card = shareCard(activeService().activeState);
      if (card.reason) return refuse(409, card.reason);
      const png = cardPng((await readBody()).png);
      if (!png) return refuse(400, 'NOT_A_CARD');
      const file = `${exportPath('pictures', card.app, 'Artifact-Atlas-')}.png`;
      fs.writeFileSync(file, png);
      return { path: file, shown: (await showInFolder(file)).ok };
    },

    // One change of the network the window shows, read from its record because the user opened it
    'POST /api/prompt-network/change': async ({ readBody }) => {
      const { sessionId, turn, file } = await readBody();
      return openedNow('UNKNOWN_CHANGE', async () => ({ change: await activeService().promptChange({ sessionId, turn, file, peerPrompts: peerPromptsAllowed() }) }));
    },

    // What the AI wrote and thought for the one prompt the user opened, read from its record now
    'POST /api/prompt-network/reasoning': async ({ readBody }) => {
      const { sessionId, turn } = await readBody();
      return openedNow('UNKNOWN_PROMPT', async () => ({ reasoning: await activeService().promptReasoning({ sessionId, turn, peerPrompts: peerPromptsAllowed() }) }));
    },

    // The network of prompts and files, under Wrapped's rules: read now, for this window only
    'GET /api/prompt-network': async ({ url }) => {
      const service = activeService();
      const state = service.activeState;
      if (!state?.scan) return refuse(409, 'NO_SCAN');
      const days = daysAsked(url.searchParams);
      const asked = url.searchParams.get('project');
      const isKnown = !asked || asked === 'all' || HISTORY_PROJECT_KEY.test(asked) || (state.workspaces || []).some((w) => w.id === asked);
      if (!isKnown) return refuse(404, 'UNKNOWN_PROJECT');
      return newestOnly('network', async (signal) => {
        const network = await service.promptNetwork({
          // A file of the scan whose story is asked for, by its id: its project is shown
          artifactId: url.searchParams.get('file'),
          from: daysBack(days),
          projectKey: asked === 'all' ? null : asked || 'latest',
          peerPrompts: peerPromptsAllowed(),
          signal
        });
        return { network: { ...network, peers: currentMode() === 'demo' ? [] : peerAppsNow(service.activeState), days, dayChoices: WRAPPED_DAY_CHOICES } };
      });
    }
  };
}
