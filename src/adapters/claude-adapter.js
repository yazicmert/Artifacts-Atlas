import path from 'node:path';
import { claudeConfigLocations } from '../discovery/claude-config.js';
import { claudeTempLocations } from '../discovery/claude-temp.js';
import { linuxPathMapper } from '../platform/wsl.js';
import { RecordAdapter, RecordCollector, filesBelow, fullPathOf, widenDates, withFoldersIn } from './record-adapter.js';
import { addToolCall, operationTable, settled } from './tool-calls.js';
import { readTranscriptStructure } from './transcript-structure.js';

const operationOf = operationTable({
  WRITE: ['write', 'create_file', 'write_to_file'],
  EDIT: ['edit', 'multiedit', 'str_replace_editor', 'notebookedit'],
  SHELL: ['bash', 'powershell', 'run_command']
});
const TARGET_KEYS = ['file_path', 'path', 'target_file', 'notebook_path', 'output_file'];

const isSubagentTranscript = (p) => path.basename(path.dirname(p)) === 'subagents';

/**
 * Transcripts of a projects folder. A session's subagents write their own under
 * <session>/subagents/, and their records carry the parent's session ID. Main transcripts come
 * first, so a session's record is its own file.
 */
function transcriptsBelow(projectsRoot) {
  return filesBelow(projectsRoot, { maxDepth: 4 }).sort((a, b) => Number(isSubagentTranscript(a)) - Number(isSubagentTranscript(b)) || a.localeCompare(b));
}

function addTranscript(all, filePath, records) {
  const ownId = path.basename(filePath, '.jsonl');
  const sourcePath = all.real(filePath);
  // A transcript written inside WSL names Linux paths: read as the Windows paths that reach
  // the same files. Its commands' outputs are not derived (the parser reads Windows paths).
  const fromLinux = linuxPathMapper(filePath);
  const local = fromLinux || ((p) => p);

  for (const { lineIdx, record } of records) {
    const { timestamp } = record;
    const cwd = record.cwd ? all.real(local(record.cwd)) : null;
    const sessionId = String(record.sessionId || ownId);
    const session = all.session(sessionId, all.workspace(cwd), () => ({ title: record.summary || record.sessionTitle || `Claude Session ${sessionId.slice(0, 8)}`, sourcePath }));
    // The file named after the session is its main transcript
    if (ownId === sessionId && !isSubagentTranscript(filePath)) session.sourcePath = sourcePath;
    widenDates(session, timestamp);

    const at = { timestamp, sourceRecordRef: `${sourcePath}#L${lineIdx + 1}` };
    for (const call of record.message.content) {
      addToolCall(all, session, call, { ...at, operation: operationOf(String(call.name).toLowerCase()), keys: TARGET_KEYS, cwd, local, readsOutputs: !fromLinux });
      // A call can hold edits of several files
      for (const file of call.input.editedFiles || []) {
        const target = fullPathOf(local(file), cwd);
        if (target) all.call(session, { ...at, toolName: String(call.name || 'unknown_tool'), operationType: settled('EDIT', call.failed), target });
      }
    }
  }
}

/** Claude Code: the command-line tool and the Code view of the Claude desktop app. */
export class ClaudeCodeAdapter extends RecordAdapter {
  constructor() {
    super({ id: 'claude-code', displayName: 'Claude Code (CLI and the Claude app)', names: ['claude'], bundles: ['anthropic.claude'] });
  }

  getCandidateDataDirectories({ bundleId, platformServices }) {
    const own = { role: 'CLAUDE_CLI_HOME', path: platformServices.appHome('claude') };
    // Other accounts' config folders (~/.claude-<name>), copies of ~/.claude.json, and its temp folder
    const others = [...claudeConfigLocations(platformServices), ...claudeTempLocations(platformServices)];
    if (platformServices.isWindowsLayout) {
      const appData = platformServices.getWindowsAppDataDirs();
      return [own, { role: 'APP_SUPPORT', path: path.join(appData.roaming, 'Claude') }, { role: 'CLI_CACHE', path: path.join(appData.local, 'claude-cli-nodejs') }, ...others];
    }
    const home = platformServices.homeDir;
    const library = path.join(home, 'Library');
    return [
      own,
      { role: 'APP_SUPPORT', path: path.join(library, 'Application Support', 'Claude') },
      { role: 'LOGS', path: path.join(library, 'Logs', 'Claude') },
      { role: 'CACHES', path: path.join(library, 'Caches', bundleId || 'com.anthropic.claudefordesktop') },
      // The command-line tool's own cache (MCP server logs), on macOS and on Linux
      { role: 'CLI_CACHE', path: path.join(library, 'Caches', 'claude-cli-nodejs') },
      { role: 'CLI_CACHE', path: path.join(home, '.cache', 'claude-cli-nodejs') },
      ...others
    ];
  }

  *parseProvenanceSteps({ application, authorizedRoots, platformServices }) {
    const all = new RecordCollector({ application, platformServices, adapterId: this.id });
    // Its own config folder first, then other accounts' folders
    const own = platformServices.claudeConfigHomes().map((dir) => path.join(dir, 'projects'));
    for (const filePath of withFoldersIn(own, authorizedRoots, ['.claude', 'projects']).flatMap(transcriptsBelow)) {
      const read = all.read(filePath, readTranscriptStructure);
      if (!read) continue;
      addTranscript(all, filePath, read.records);
      yield all.progress();
    }
    return all.result();
  }
}
