/**
 * The command that opens a session again in the tool that made it, for the user to copy into a
 * terminal. Pure: made from the session's ID, the tool and the place of its record; no record is
 * read for it, and Artifact Atlas never runs it.
 *
 * Each command was found in the tool's own documentation or in the help its published package
 * prints. A tool without one here gives none, and the window says so: Cursor, for one, does not
 * open an editor chat from its command line. An ID is taken only in the plain form these tools
 * give, so nothing in a record can become part of a command.
 */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/;

/** `anywhere`: the tool finds the session from any folder; the others look in the current one first. */
const TOOLS = {
  'claude-code': { command: (id) => `claude --resume ${id}`, anywhere: true },
  codex: { command: (id) => `codex resume ${id}`, anywhere: true },
  'gemini-cli': { command: (id) => `gemini --resume ${id}` },
  'qwen-code': { command: (id) => `qwen --resume ${id}` },
  'copilot-cli': { command: (id) => `copilot --resume=${id}` },
  antigravity: { command: (id) => `agy --conversation ${id}`, only: /[\\/]antigravity-cli[\\/]/ },
  opencode: { command: (id) => `opencode -s ${id}`, id: /^ses_/ },
  goose: { command: (id) => `goose session --resume --session-id ${id}`, id: /^\d{8}_\d+$/ },
  amp: { command: (id) => `amp threads continue ${id}`, id: /^T-/ },
  cline: { command: (id) => `cline --id ${id}`, only: /[\\/]\.cline[\\/]data[\\/]sessions[\\/]/ },
  codebuddy: { command: (id) => `codebuddy --resume ${id}` },
  'factory-droid': { command: (id) => `droid --resume ${id}` },
  grok: { command: (id) => `grok --resume ${id}` },
  hermes: { command: (id) => `hermes --resume ${id}` },
  kimi: { command: (id) => `kimi -r ${id}` },
  kiro: { command: (id) => `kiro-cli chat --resume-id ${id}`, only: /[\\/]\.kiro[\\/]sessions[\\/]cli[\\/]/ },
  'mistral-vibe': { command: (id) => `vibe --resume ${id}` },
  openhands: { command: (id) => `openhands --resume ${id}` },
  pi: { command: (id) => `pi --session ${id}` }
};

const ADAPTER_TOOLS = { 'claude-code': 'claude-code', 'codex-cli': 'codex', 'cursor-ide': 'cursor' };

/** The tool whose records a session is from: an adapter's, or the definition that read it; null when not known. */
export function toolOfSession(session) {
  if (session?.recordSource) return session.recordSource.kind === 'definition' && !session.recordSource.user ? session.recordSource.definitionId : null;
  return ADAPTER_TOOLS[session?.adapterId] || null;
}

const WSL = /^[\\/]{2}wsl(?:\.localhost|\$)[\\/]([^\\/]+)[\\/]/i;

/**
 * Claude Code finds a session only in the config folder it runs with. For another account's
 * folder (`~/.claude-<name>`) the command names it; for a record anywhere else there is none.
 */
function claudeFolder(sourcePath, powershell) {
  const name = /[\\/](\.claude(?:-[A-Za-z0-9._-]+)?)[\\/]projects[\\/]/.exec(sourcePath)?.[1];
  if (!name) return null;
  if (name === '.claude') return '';
  return powershell ? `$env:CLAUDE_CONFIG_DIR="$HOME\\${name}"; ` : `CLAUDE_CONFIG_DIR="$HOME/${name}" `;
}

/**
 * @param {object} session a session model
 * @param {{platform?: string}} options the system whose terminal it is for
 * @returns {{command: string, anywhere: boolean, powershell?: boolean, wsl?: string}|{none: 'deleted'|'archived'|'unknown'}}
 */
export function resumeCommand(session, { platform = process.platform } = {}) {
  if (session?.fromPromptHistory) return { none: 'deleted' };
  const tool = toolOfSession(session);
  const spec = Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : null;
  const id = String(session?.externalSessionId || '');
  const source = String(session?.sourcePath || '');
  if (!spec || !PLAIN_ID.test(id) || (spec.id && !spec.id.test(id)) || (spec.only && !spec.only.test(source))) return { none: 'unknown' };
  if (tool === 'codex' && /[\\/]archived_sessions[\\/]/.test(source)) return { none: 'archived' };
  const wsl = WSL.exec(source)?.[1] || null;
  let before = '';
  const powershell = platform === 'win32' && !wsl;
  if (tool === 'claude-code') {
    before = claudeFolder(source, powershell);
    if (before === null) return { none: 'unknown' };
  }
  return { command: `${before}${spec.command(id)}`, anywhere: Boolean(spec.anywhere), ...(powershell && before ? { powershell: true } : {}), ...(wsl ? { wsl } : {}) };
}
