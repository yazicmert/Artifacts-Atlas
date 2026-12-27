/**
 * Readers for session records that a definition cannot describe field by field: a database
 * holding many sessions, or a log of changes to one object. A definition names one of these by
 * its name (`container: "reader"`, `reader: "<name>"`) and says only where the files are; what
 * is read is fixed here, in code (AGENTS.md rules 3 and 6).
 *
 * Every reader gives Claude-shaped records, as record-formats.js does for definitions: the
 * person's text (only with `withText`), and tool calls by name with only the arguments
 * genericToolCall keeps (a path, the text a write carries, a command). Tool results are never
 * read, and the AI's own text and thinking only when asked for with `withNotes` (ai-notes.js: the
 * one prompt the user opens, for display): from a database, SQL takes out only the fields
 * named there (`json_extract`), so the rest of a row never reaches this process. Where a row can
 * only be read whole (Zed's packed threads, OpenClaw's event lines) it is parsed in memory, like a
 * line of a log, and these fields are taken from it at once (record-readers-tools.js).
 *
 * Databases are opened read-only and closed before the reader returns.
 */
import { readOpencode } from './readers/opencode.js';
import { readGooseDb, readGooseJsonl } from './readers/goose.js';
import { readAntigravityTranscript } from './readers/antigravity.js';
import { readVscodeChat } from './readers/vscode-chat.js';
import { TOOL_READERS } from './record-readers-tools.js';

/**
 * The readers a definition can name. `many`: one file holds many sessions, told apart by the
 * records' session IDs (a database); otherwise a file is one session.
 */
export const RECORD_READERS = Object.freeze({
  'opencode-db': Object.freeze({ many: true, read: readOpencode }),
  'goose-db': Object.freeze({ many: true, read: readGooseDb }),
  'goose-jsonl': Object.freeze({ many: false, read: readGooseJsonl }),
  'vscode-chat': Object.freeze({ many: false, read: readVscodeChat }),
  // The app, its IDE and its CLI may each hold a copy: the one changed last is read
  'antigravity-transcript': Object.freeze({ many: false, newestFirst: true, read: readAntigravityTranscript }),
  ...TOOL_READERS
});
