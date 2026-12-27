import path from 'node:path';
import { linuxPathMapper } from '../platform/wsl.js';
import { ROLLOUT_FILE, isCompressedRollout } from '../provenance/codex-rollout.js';
import { RecordAdapter, RecordCollector, filesBelow, fullPathOf, widenDates, withFoldersIn } from './record-adapter.js';
import { readRolloutStructure } from './rollout-structure.js';

/** Live sessions, and the ones Codex archived (the same rollout files). */
const SESSION_FOLDERS = ['sessions', 'archived_sessions'];

/** Codex's session files, plain or compressed where they are; of a session in both, the plain one. */
function rolloutsBelow(root) {
  const files = filesBelow(root, { maxDepth: 5, accept: (name) => ROLLOUT_FILE.test(name) });
  const plain = new Set(files.filter((f) => !isCompressedRollout(f)));
  return files.filter((f) => plain.has(f) || !plain.has(f.replace(/\.zst$/i, '')));
}

function addRollout(all, filePath, { records, fileSessionId }) {
  const sourcePath = all.real(filePath);
  // A rollout written inside WSL names Linux paths (see the Claude Code reader)
  const fromLinux = linuxPathMapper(filePath);
  const local = fromLinux || ((p) => p);
  // The folder a session is in at that line: a later turn can be in another one
  const folders = new Map();

  for (const { lineIdx, rec } of records) {
    const sessionId = String(rec.sessionId || fileSessionId);
    const cwd = rec.cwd ? all.real(local(rec.cwd)) : null;
    if (cwd) folders.set(sessionId, cwd);
    const session = all.session(sessionId, all.workspace(cwd), () => ({ title: rec.title || `Codex Rollout ${sessionId.slice(0, 8)}`, sourcePath }));
    if (rec.startedByAgent) session.startedByAgent = true;
    widenDates(session, rec.timestamp);

    const at = { timestamp: rec.timestamp, sourceRecordRef: `${sourcePath}#L${lineIdx + 1}` };
    for (const { toolName, operationType, target: named } of rec.ops) {
      const target = fullPathOf(local(named), folders.get(sessionId));
      if (target) all.call(session, { ...at, toolName, operationType, target });
    }
    if (!fromLinux && rec.shellOutputs.length) all.shellOutputs(session, rec.shellOutputs, { ...at, toolName: rec.shellTool, sequence: all.nextSequence(session) });
  }
}

/**
 * Codex: the command-line tool and the Codex view of the ChatGPT desktop app, which replaced the
 * separate Codex app in July 2026. Both keep their records in ~/.codex.
 */
export class CodexAdapter extends RecordAdapter {
  constructor() {
    super({ id: 'codex-cli', displayName: 'Codex (CLI and the ChatGPT app)', names: ['codex'], bundles: ['openai.codex'] });
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const home = platformServices.homeDir;
    // The person's own skills (the older place is skills/ in Codex's folder)
    const skills = { role: 'SKILLS', path: path.join(home, '.agents', 'skills') };
    if (platformServices.isWindowsLayout) return [...platformServices.codexHomes().map((dir) => ({ role: 'CODEX_HOME', path: dir })), skills];
    const library = path.join(home, 'Library');
    return [
      { role: 'CODEX_HOME', path: platformServices.appHome('codex') },
      skills,
      // The ChatGPT desktop app's own data; the one named by its bundle ID is found by that
      { role: 'APP_SUPPORT', path: path.join(library, 'Application Support', 'OpenAI', 'Codex') },
      { role: 'APP_SUPPORT', path: path.join(library, 'Application Support', 'Codex') },
      { role: 'CACHES', path: path.join(library, 'Caches', bundleId || 'com.openai.codex') }
    ];
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    const all = new RecordCollector({ application, platformServices, adapterId: this.id });
    // Codex's own folder, then its folder in each WSL home the user added
    const own = platformServices.codexHomes().flatMap((dir) => SESSION_FOLDERS.map((name) => path.join(dir, name)));
    const roots = withFoldersIn(own, authorizedRoots, ...SESSION_FOLDERS.map((name) => ['.codex', name]));
    for (const filePath of roots.flatMap(rolloutsBelow)) {
      const read = all.read(filePath, readRolloutStructure);
      if (!read) continue;
      addRollout(all, filePath, read);
      yield all.progress();
    }
    return all.result();
  }
}
