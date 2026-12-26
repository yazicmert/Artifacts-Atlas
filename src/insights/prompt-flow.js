/**
 * How a piece of work went, read from a session's transcript: its prompts in order, the tool
 * calls each led to, the steps they form, where it got stuck, and the words that had to be
 * added later. For the Wrapped view.
 *
 * Privacy (AGENTS.md rule 6): the transcript is read when the user opens Wrapped, in memory,
 * from inside the folders of the active scan. What comes out is split in two:
 *   - `numbers`: counts, times, token totals and the paths a session's tool calls named.
 *     These may be kept (numbersOnly()).
 *   - `display`: prompt excerpts, the words added later and the headings written into
 *     Markdown files. They go to the local window with the response and nowhere else: never
 *     into SQLite, the scan state, a log or a file.
 * The command text of shell calls is never kept; only the fact that a call ran and the paths of
 * the files it clearly reads (inferred): Markdown (shellMarkdownReads), and for the network of
 * prompts and files (`withLinks`) any file in Claude Code's records (shellFileReads), where the
 * app's own list of the files a command changed is read too, paths and line counts only. The text a
 * write or edit call carries is only counted (lines, Markdown elements), and only the headings
 * of Markdown files are taken from it, for display (written-content.js).
 *
 * Nothing here judges what the user wanted. A step's first prompt is put next to what
 * happened (files written, errors, what is left of them now) for the user to judge. Steps,
 * corrections and added words are signals from wording and file overlap, not facts.
 *
 * The parts are in flow/: words.js (wording), read-turns.js with the parts of the reading beside it
 * (a record into turns), steps.js, file-outcomes.js (what became of a file), session-flow.js (one
 * session), wrapped.js and wrapped-totals.js (several).
 */
export { contentWords, fold, isCorrectionPrompt, isStopword } from './flow/words.js';
export { readTurns } from './flow/read-turns.js';
export { groupSteps, STEP_GAP_MS } from './flow/steps.js';
export { CHANGED_STATUSES, fileStatus, filesOver, writeHistory } from './flow/file-outcomes.js';
export { analyzeSessionFlow, numbersOnly } from './flow/session-flow.js';
export { buildWrapped } from './flow/wrapped.js';
