/** VS Code and the editors built on it, where the place in their data folder says what a file is. */
import { ArtifactType, RiskCategory } from '../../models/entities.js';
import { label } from '../labels.js';

const { USER_CONTENT, SESSION_HISTORY, CHECKPOINT, REGENERABLE_CACHE, DERIVED_DATA } = ArtifactType;
const { PROTECTED, HIGH, REVIEW } = RiskCategory;

const CONVERSATION = label(SESSION_HISTORY, HIGH, 'A conversation with an AI extension, or what it keeps to list and resume one.', 'Removing it loses that conversation in the extension\'s history.');

/** By the kind editorFileKind (editor-paths.js) gives. The kinds not here are for the other rules. */
const BY_KIND = {
  unsaved: label(USER_CONTENT, PROTECTED, 'Where the editor keeps files you have not saved yet, so it can bring them back.', 'Removing it loses unsaved work that exists nowhere else.'),
  history: label(USER_CONTENT, HIGH, 'The editor\'s local history: earlier versions of files you saved.', 'Removing it loses those earlier versions; Git may not have them.'),
  settings: label(USER_CONTENT, PROTECTED, 'Your settings of the editor: preferences, keyboard shortcuts, snippets, prompts and profiles.', 'Removing it loses what you set up; the editor does not make it again.'),
  'extension-settings': label(USER_CONTENT, PROTECTED, 'Settings an AI extension keeps, such as its MCP servers. They can hold keys.', 'Removing it loses what you set up in the extension.'),
  state: label(USER_CONTENT, HIGH, 'The editor\'s state database: open files and layout, what extensions remember, sign-ins, and the list of chats.', 'Removing it resets the editor and its extensions, and can hide chats that are still on disk.'),
  chat: CONVERSATION,
  task: CONVERSATION,
  'chat-edits': label(CHECKPOINT, HIGH, 'Copies of files from before and after a chat changed them, which the editor keeps to undo the chat\'s edits.', 'Removing it means the edits of that chat can no longer be undone from the editor.'),
  package: label(REGENERABLE_CACHE, REVIEW, 'The package an extension was installed from. The editor downloads it again when it needs it.', 'Installing the same version again downloads it once more.')
};

export function editorFile({ editorKind, path }) {
  // Cursor's state databases hold its chats: the rule for session records names them
  if (editorKind === 'state' && path.includes('/cursor/user/')) return null;
  const found = Object.hasOwn(BY_KIND, editorKind) ? BY_KIND[editorKind] : null;
  return found && { ...found };
}

/** An earlier version of an extension, by the editor's own list (discovery/editor-extensions.js). */
export function replacedExtension({ file, replacedExtensionFolders }) {
  const isInside = (folder) => file.canonicalPath.startsWith(folder) && /[\\/]/.test(file.canonicalPath[folder.length] || '');
  if (!replacedExtensionFolders.some(isInside)) return null;
  return label(DERIVED_DATA, REVIEW,
    'An earlier version of an extension. The editor\'s own list names a newer folder for it, and no profile uses this one.',
    'The editor runs the version in its list. A window that has been open since before the update may need a reload.');
}
