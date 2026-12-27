/** What an AI app's own folder holds that nobody makes again: conversations, and what people set up there. */
import { ArtifactType, RiskCategory } from '../../models/entities.js';
import { isAppHomeTopLevelFile, keptFolderDescription, keptFolderInAppHome, PLUGIN_FOLDER_RX } from '../app-folders.js';
import { isJobRecord } from '../job-folders.js';
import { label } from '../labels.js';

const { USER_CONTENT, SESSION_HISTORY } = ArtifactType;
const { PROTECTED, HIGH } = RiskCategory;

/** Folders whose .jsonl files are session records. */
const SESSION_FOLDERS = ['/.claude/projects/', '/.codex/sessions/', '/.codex/archived_sessions/', '/workspacestorage/'];

/** Records an app keeps of its conversations, known by where they are and never by their text. */
const SESSION_STORES = [
  /\/composerdata\.json$/,
  // Gemini CLI's saved chats and logs, one folder per project
  /\/\.gemini\/tmp\/(?:.*\/)?(?:chats\/|checkpoints\/|logs\.json$)/,
  // Antigravity (the app, its IDE and CLI, and the folder an update leaves): the conversations,
  // the plans and notes its agent wrote for them, and the user's notes on them
  /\/\.gemini\/antigravity(-ide|-cli|-backup)?\/(conversations|brain|annotations)\//,
  // ChatGPT Classic's copies of conversations, and drafts that exist nowhere else
  /\/com\.openai\.chat\/(conversations|drafts)[^/]*\//,
  // Codex's thread databases and prompt history
  /\/\.codex\/(?:.*\/)?(?:(state|thread_history|turn_metadata)(_\d+)?\.sqlite(-wal|-shm|-journal)?|history\.jsonl|session_index\.jsonl)$/,
  // Claude Code's prompt history: what is left of a session after its record was deleted
  /\/\.claude(-[^/]+)?\/history\.jsonl$/,
  // Cursor's agent transcripts and chat databases
  /\/\.cursor\/projects\/(?:.*\/)?agent-transcripts\//,
  /\/cursor\/user\/(globalstorage|workspacestorage)\/(?:.*\/)?state\.vscdb(\.backup)?(-wal|-shm|-journal)?$/
];

/** What the scan itself found to be a session's record, verified or only recognised by its shape. */
const RECORD_EVIDENCE = new Set(['provenance.verified.session_transcript', 'provenance.inferred.session_record']);

export function sessionRecord({ file, path, name }) {
  const isTranscript = /\.jsonl(\.zst)?$/.test(name) && (SESSION_FOLDERS.some((folder) => path.includes(folder)) || name.includes('chat.history'));
  const ofJob = isJobRecord(path);
  if (!isTranscript && !ofJob && !SESSION_STORES.some((rx) => rx.test(path)) && !file.evidence.some((e) => RECORD_EVIDENCE.has(e.ruleId))) return null;
  return label(SESSION_HISTORY, HIGH,
    ofJob
      ? 'The record of a Claude Code background job (claude agents): its state and the conversation it started from.'
      : 'Authoritative AI conversation history and tool operation ledger. Contains irreplaceable local session records and provenance ground truth.',
    'Quarantining this file removes local conversation history and breaks verified provenance links for files created in this session.');
}

/** Skills, agents, commands, memory and the app's backups of their settings are the person's. */
export function keptByPerson({ path }) {
  const folder = keptFolderInAppHome(path);
  if (!folder) return null;
  return label(USER_CONTENT, PROTECTED,
    `${keptFolderDescription(folder)}. Kept by you, not made again by the app.`,
    'Removing it loses what you set up; the app does not make it again.');
}

/** Plug-ins can be installed again, but only by the person. */
export function plugin({ path }) {
  if (!PLUGIN_FOLDER_RX.test(path)) return null;
  return label(USER_CONTENT, HIGH,
    'A plug-in or extension you installed in the app.',
    'Removing it uninstalls part of a plug-in; you would have to install it again.');
}

/** Images made in a Codex or ChatGPT chat stay here until the person moves them. */
export function generatedImage({ path }) {
  if (!path.includes('/.codex/generated_images/')) return null;
  return label(USER_CONTENT, HIGH,
    'An image made for you in a chat. This may be its only copy.',
    'Removing it loses the image; the app does not make it again.');
}

export function appState({ path }) {
  if (!isAppHomeTopLevelFile(path)) return null;
  return label(USER_CONTENT, HIGH,
    'A settings or state file directly in the app\'s own folder.',
    'Removing it can reset the app\'s settings or sign you out.');
}
