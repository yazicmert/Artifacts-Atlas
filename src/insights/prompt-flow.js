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
 */
import fs from 'node:fs';
import path from 'node:path';
import { queuedTextOfRecord, userTextOfRecord, promptExcerpt, textOfContent } from '../provenance/session-prompt.js';
import { codexShellCommand, codexShellPatch, CODEX_SHELL_TOOLS, isPowerShellTool, shellCommandRuns, shellFileReads, shellMarkdownReads, gitPlaces, shellMovesVersions } from '../provenance/shell-outputs.js';
import { openCursorStore, cursorTranscriptRecord, isCursorAgentTranscript } from './cursor-records.js';
import { writtenContentOf, skillOfToolCall, skillOfSkillFile, isMarkdownPath, markdownKindOf } from './written-content.js';
import { changesOf, promptsWithCommandsOnly } from './work-results.js';
import { linuxPathMapper } from '../platform/wsl.js';
import { codexCallEnd, codexRunningSession, codexChosenSkill, codexCompletedItem, codexNotes, isCodexInterruption, isCodexSubagentMeta, patchOfChanges, ROLLOUT_FILE, rolloutStem } from '../provenance/codex-rollout.js';
import { recordLines } from '../provenance/record-lines.js';
import { hunksOfDiff, placeOfDiff, placeOfHunks, withoutWorktree } from './line-origins.js';
import { notesIn } from '../adapters/ai-notes.js';
import { textOfCall, textOfHunks, textOfNewFile, textOfRemovedFile } from './change-text.js';

/** A line longer than this is a tool's output or pasted data: only its error flag is read. */
const MAX_PARSED_LINE = 4 * 1024 * 1024;
/** Gaps longer than this between two records are not counted as active time. */
const ACTIVE_GAP_MS = 5 * 60 * 1000;
/** A written file whose time is this much later than the session's last write was changed later. */
const CHANGED_LATER_SLACK_MS = 2 * 60 * 1000;
const EXCERPT_CHARS = 280;
/** Unchanged lines Claude Code keeps on each side of a change it records. */
const DIFF_CONTEXT = 3;

const WRITE_TOOLS = new Set(['write', 'create_file', 'write_to_file']);
const EDIT_TOOLS = new Set(['edit', 'multiedit', 'str_replace_editor', 'notebookedit', 'apply_patch']);
const READ_TOOLS = new Set(['read', 'view', 'read_file', 'notebookread']);
const SHELL_TOOLS = new Set(['bash', 'run_command', 'shell', 'shell_command', 'local_shell', 'exec_command', 'container.exec', 'powershell']);
// For the path of a prompt in the network: calls that look for something, and those on the web
const SEARCH_TOOLS = new Set(['grep', 'glob', 'ls', 'list_dir', 'list_directory', 'search', 'codebase_search', 'grep_search', 'file_search', 'glob_file_search', 'ripgrep', 'search_files', 'list_files', 'find']);
const WEB_TOOLS = new Set(['websearch', 'webfetch', 'web_search', 'web_fetch', 'web_search_call', 'fetch']);
/** Subagent transcripts read per session, at most. */
const MAX_SUBAGENT_FILES = 200;

/** Text a client writes in place of a prompt when the user stopped a reply. */
const INTERRUPT_TEXT = /^\[Request interrupted by user/;

/**
 * Lower case without Turkish and other accents, so "Hâlâ", "HALA" and "hala" match, and an
 * English word in capitals is not lowered to a dotless ı.
 */
export function fold(text) {
  return String(text || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i');
}

/**
 * Wording that says the previous reply did not do what was asked. Only clear markers: words
 * like "fix" or "error" also start new work, so they do not count on their own.
 */
const CORRECTION_PHRASES = [
  // Turkish (folded)
  'olmadi', 'olmamis', 'olmuyor', 'calismiyor', 'calismadi', 'calismiyo', 'tekrar dene', 'yanlis',
  'geri al', 'bozuldu', 'bozdun', 'bozulmus', 'istemedim', 'boyle degil', 'oyle degil', 'ayni hata',
  'duzelmedi', 'degismedi', 'gorunmuyor', 'kayboldu', 'hic olmamis', 'eskisi gibi',
  // English
  "doesn't work", 'does not work', "didn't work", 'did not work', 'not working', "isn't working",
  'broken', 'wrong', 'revert', 'undo', "that's not", 'that is not', 'same error', 'no change',
  'nothing changed', 'not what i'
];
/**
 * Words that say it only next to a failure: "still crashes", "yine hata veriyor" are
 * corrections; "run the tests again", "yine şunu da ekle", "still need a dark mode" are not.
 */
const WEAK_CORRECTION_MARKERS = ['hala', 'yine', 'gene', 'hayir', 'still', 'again', "didn't", 'did not'];
const FAILURE_CUE =
  /(^|[^a-z0-9])([a-z]+(miyor|muyor|miyo|muyo|madi|medi|mamis|memis)[a-z]*|degil|yok|hata[a-z]*|sorun[a-z]*|ayni|not|no|never|nothing|fail[a-z]*|crash[a-z]*|error[a-z]*|broke[a-z]*|wrong|same|bug[a-z]*|blank|empty|slow[a-z]*|yavas[a-z]*|missing|eksik[a-z]*|ignor[a-z]*|stuck|takil[a-z]*|hangs|hanging|hung|bozuk[a-z]*|kotu)([^a-z0-9]|$)|n't([^a-z0-9]|$)/;

/** Short replies that carry on with the same work. */
const CONTINUE_PHRASES = new Set([
  'devam', 'devam et', 'evet', 'tamam', 'olur', 'peki', 'baslayalim', 'basla', 'onayliyorum',
  'continue', 'go on', 'go ahead', 'yes', 'ok', 'okay', 'sure', 'proceed', 'do it'
]);

/** Words that say little about what was wanted (folded). */
const STOPWORDS = new Set(
  (
    // Turkish
    've veya ile ama fakat ancak de da ki mi mu mı mü bu su o bir iki her hic cok az daha en ise icin gibi kadar ' +
    'sonra once simdi artik zaten hem ya ne neden nasil nerede hangi kim bana beni benim sana seni senin onu onun ' +
    'bunu bunun sunu biz siz onlar bizim sizin olan olarak oldu olsun olmasi olmali olabilir var yok mi misin musun ' +
    'mısın lutfen sadece bile bunlari sunlari seyi sey seyler sekilde gore yap yapar yapalim yapmak yaptin yapsin ' +
    'et eder etmek etti edelim istiyorum isterim istedim gerek gerekiyor lazim tum butun hepsi icinde uzerinde ' +
    'altinda yeni eski ayni baska diger kendi boyle soyle oyle iste hadi bak bakalim tane kez defa '
    // English
    + 'the and or but for with from into onto this that these those there here then than when what which who why ' +
    'how where you your yours me my mine we our they their them it its is are was were be been being do does did ' +
    'done have has had can could should would will shall may might must not no yes please just also only some any ' +
    'all each every more most other such own same so too very about above after again against before below ' +
    'between both during out over under until while use using make made need needs want like now new get got let ' +
    'add added keep put set change try see show thing things way ekle ekledim koy gozuksun olsun sey ' +
    // Short answers and connecting words, in both
    'devam peki yani eger cunku ben buna bunda bundan buraya burada burasi suraya surada ona onda ondan orada senden benden bizden ' +
    'istedigim istedigin istiyorsan istersen edebilirsin yapabilirsin gecebilirsin baslayabilirsin yazabilirsin verebilirsin olabilirsin ' +
    'edebilir yapabilir miyiz misiniz birde tamam evet tabi tabii bence mesela ornegin acaba suan halen kisim kismi kisminda kisimda ' +
    'siradaki sirada kaldigin yerden adim adima ettim yaptim attim verdim soyle sekli haline halde olan oluyor olsa olursa ' +
    'because okay continue please going want lets let’s could maybe also really image '
  )
    .split(/\s+/)
    .filter(Boolean)
    .map(fold)
);

for (const phrase of [...CORRECTION_PHRASES, ...WEAK_CORRECTION_MARKERS]) {
  if (!phrase.includes(' ')) STOPWORDS.add(fold(phrase));
}

/** Whether a folded word says little about what was wanted. */
export const isStopword = (folded) => STOPWORDS.has(folded);

/** The phrase as whole words (folded text). */
function hasPhrase(foldedText, phrase) {
  for (let i = foldedText.indexOf(phrase); i >= 0; i = foldedText.indexOf(phrase, i + 1)) {
    const before = i === 0 ? ' ' : foldedText[i - 1];
    const after = foldedText[i + phrase.length] || ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}

/** The person's own lines: a quoted one ("> …") repeats what someone else wrote. */
function withoutQuotes(text) {
  return String(text || '').replace(/^[ \t]*>.*$/gm, ' ');
}

/** Whether a prompt says the previous reply missed. */
export function isCorrectionPrompt(text) {
  const folded = ` ${fold(withoutQuotes(text))} `;
  if (CORRECTION_PHRASES.some((p) => hasPhrase(folded, fold(p)))) return true;
  return WEAK_CORRECTION_MARKERS.some((p) => hasPhrase(folded, fold(p))) && FAILURE_CUE.test(folded);
}

function isContinuePrompt(text) {
  const folded = fold(text).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return folded.length > 0 && folded.length <= 40 && (CONTINUE_PHRASES.has(folded) || [...CONTINUE_PHRASES].some((p) => folded.startsWith(`${p} `) && folded.length <= p.length + 12));
}

/** Web addresses, and the paths of pictures dropped into a prompt (they may hold spaces). */
const PASTED_ADDRESS = /\b(?:https?|file):\/\/\S+/gi;
const PASTED_PICTURE = /(?:~|\/)[^\n"'`<>]{0,1024}?\.(?:png|jpe?g|heic|gif|webp|tiff?|mov|mp4)\b/gi;

/**
 * The words of a prompt that may say what was wanted: no stopwords, no correction markers,
 * three letters or more. File names and paths are kept whole. Returns Map(folded -> shown).
 */
export function contentWords(text) {
  const out = new Map();
  let raw = String(text || '').replace(PASTED_ADDRESS, ' ').replace(PASTED_PICTURE, ' ');
  // File names and paths first, whole: a folder's name on the way to a file is not a word
  raw = raw.replace(/[\w.\-/~]+/g, (run) => {
    // Up to its last ending. Looked for by itself: one pattern for the whole name takes minutes
    // on a long text without spaces (a pasted key or picture)
    let end = 0;
    for (const m of run.matchAll(/(?<=[\w-])\.[a-z0-9]{1,6}(?!\w)/gi)) end = m.index + m[0].length;
    if (!end) return run;
    const file = run.slice(0, end);
    const name = path.basename(file);
    if (/[a-z]/i.test(name) && name.length >= 3) out.set(fold(name), name);
    return (file.includes('/') ? ' ' : file) + run.slice(end);
  });
  raw = raw.replace(/(^|[\s"'`(])~?(?:\/[^\s/"'`)]+){2,}\/?/g, '$1 ');
  for (const m of raw.matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu)) {
    const word = m[0];
    const key = fold(word);
    if (key.length < 3 || /^\d+$/.test(key) || STOPWORDS.has(key)) continue;
    if (key.length >= 16 && /\d/.test(key) && !/[-_]/.test(key)) continue; // An ID
    // Turkish lowering only where the word shows it is Turkish: "Image" has no dotless ı
    if (!out.has(key)) out.set(key, /[çğışöüİ]/i.test(word.replace(/I/g, '')) ? word.toLocaleLowerCase('tr') : word.toLowerCase());
  }
  return out;
}

/* ---------- reading a transcript ---------- */

function toolKind(name) {
  const lower = String(name || '').toLowerCase();
  if (WRITE_TOOLS.has(lower)) return 'write';
  if (EDIT_TOOLS.has(lower)) return 'edit';
  if (READ_TOOLS.has(lower)) return 'read';
  if (SHELL_TOOLS.has(lower)) return 'shell';
  return 'other';
}

/** Tools that say how the app went about the work: another agent, or a list of steps. */
function helperOf(name) {
  const n = String(name || '').toLowerCase();
  if (n === 'task' || n === 'agent' || n === 'spawn_agent') return 'agent';
  if (n === 'todowrite' || n === 'todo_write' || n === 'taskcreate' || n === 'update_plan') return 'plan';
  return null;
}

/**
 * Whether a picture came with a prompt: true or false where the record keeps the parts of the
 * message, null where it only has the text. The picture itself is never read.
 */
function hasPicture(message) {
  const isPicture = (part) => Boolean(part && typeof part.type === 'string' && /image/.test(part.type));
  if (Array.isArray(message.images) || Array.isArray(message.local_images)) {
    return Boolean((message.images || []).length || (message.local_images || []).length);
  }
  if (Array.isArray(message.content)) return message.content.some(isPicture);
  return typeof message.content === 'string' && message.role === 'user' ? false : null;
}

const noTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** A reply's token use as Claude Code records it, by kind. */
function tokensOfUsage(u) {
  const n = (v) => Number(v) || 0;
  return { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) };
}

function resolveTarget(p, cwd) {
  if (typeof p !== 'string' || !p) return null;
  let s = p.startsWith('file://') ? decodeURIComponent(p.slice(7)) : p;
  if (!path.isAbsolute(s)) {
    if (!cwd) return null;
    s = path.join(cwd, s);
  }
  return path.resolve(s);
}

/** Paths a tool call names as its target (never the content it writes). */
function targetsOf(input, cwd, local = (p) => p) {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const key of ['file_path', 'path', 'target_file', 'notebook_path', 'output_file']) {
    const t = resolveTarget(local(input[key]), cwd);
    if (t) out.push(t);
  }
  // Several files read by one call
  if (Array.isArray(input.file_paths)) for (const p of input.file_paths) if (resolveTarget(local(p), cwd)) out.push(resolveTarget(local(p), cwd));
  // apply_patch: only the header lines that name a file
  const patch = typeof input.input === 'string' ? input.input : typeof input.patch === 'string' ? input.patch : null;
  if (patch) {
    // Run through the shell, in a folder of its own
    const base = typeof input.workdir === 'string' ? resolveTarget(local(input.workdir), cwd) || cwd : cwd;
    // A file that is moved is known by its new name from then on
    for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)(?:\r?\n\*\*\* Move to: (.+))?$/gm)) {
      const t = resolveTarget(local((m[2] || m[1]).trim()), base);
      if (t) out.push(t);
    }
  }
  return [...new Set(out)];
}

/** Files a patch only takes away: it wrote nothing in them. */
function removedBy(input, cwd, local = (p) => p) {
  const patch = typeof input?.input === 'string' ? input.input : typeof input?.patch === 'string' ? input.patch : null;
  if (!patch) return null;
  const base = typeof input.workdir === 'string' ? resolveTarget(local(input.workdir), cwd) || cwd : cwd;
  const out = [...patch.matchAll(/^\*\*\* Delete File: (.+)$/gm)].map((m) => resolveTarget(local(m[1].trim()), base)).filter(Boolean);
  return out.length ? new Set(out) : null;
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { input: raw };
  }
}

function timeOf(record) {
  const t = Date.parse(record.timestamp || record.createdAt || '');
  return Number.isFinite(t) ? t : null;
}

/** A slash command the user typed: `<command-name>/name</command-name>` (Claude Code). */
const COMMAND_NAME = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;

/** The name and arguments of a typed slash command in a user record, or null. */
function typedCommandOf(record) {
  if (!record || record.isMeta || record.isSidechain || record.isCompactSummary) return null;
  const message = record.message;
  if (!message || message.role !== 'user' || record.type === 'assistant') return null;
  const text = textOfContent(message.content).trim();
  if (!text.startsWith('<command-')) return null;
  const name = COMMAND_NAME.exec(text)?.[1];
  if (!name) return null;
  const args = (COMMAND_ARGS.exec(text)?.[1] || '').trim();
  return { name: name.slice(0, 120), args };
}

/** A transcript's subagent transcripts (`<session>/subagents/*.jsonl`): real files in real folders only. */
function subagentFiles(transcriptPath) {
  const stem = path.basename(transcriptPath, path.extname(transcriptPath));
  // Claude Code: <session>.jsonl and <session>/subagents/; Cursor: <id>/<id>.jsonl and <id>/subagents/
  const parent = path.basename(path.dirname(transcriptPath)) === stem ? path.dirname(transcriptPath) : path.join(path.dirname(transcriptPath), stem);
  const dir = path.join(parent, 'subagents');
  for (const d of [parent, dir]) {
    const st = fs.lstatSync(d, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) return [];
  }
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /\.jsonl$/i.test(n)).sort().slice(0, MAX_SUBAGENT_FILES);
  } catch {
    return [];
  }
  return names.map((n) => path.join(dir, n)).filter((p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isFile());
}

/**
 * Reads one transcript into turns: each prompt with the tool calls that followed it. Text
 * stays in memory on the turn (`text`) for the caller to turn into display fields.
 *
 * Also the skills and Markdown files the session used, as events without any text:
 *   { kind: 'skill', name, via, time, subagent, where?, looked? }
 *     via 'tool'   the Skill tool (or SlashCommand)
 *         'typed'  a slash command the user typed, confirmed by the skill body the app added
 *                  after it or by the app's list of skills
 *         'read'   a read tool call on `skills/<name>/SKILL.md`
 *         'shell'  a shell command that reads that file (inferred from the command's text)
 *     `looked`     a SKILL.md read that is no use of the skill: in Claude Code, which starts
 *                  skills with its own tool, or of a file this session wrote itself
 *   { kind: 'doc', path, via, time, subagent }
 *     via 'loaded' an instructions file the app put in context (CLAUDE.md and the like; its
 *                  path only, never its content), once per session
 *         'read'   a read tool call; 'shell' a shell command that reads it (inferred)
 * `skillPaths` maps a skill to where the app loaded it from (`bundled` for one built into the
 * app), from the list the app re-adds after a compaction; it is not counted as a use.
 * Subagent transcripts add their events and writes, never prompts, tool counts or tokens.
 *
 * `textOf` (with `withLinks`) says for which file the changes carry their text too (change-text.js):
 * only for the one change the user opened, for display. Without it no text of a file leaves here.
 *
 * `seenRecords` holds the names of the records other chats already gave: a chat continued as another
 * begins with a copy of them, and what was counted once is not counted again.
 *
 * `notesOf` (with `withLinks`) is the one prompt, by its place in the session, whose notes and
 * thinking are given too (prompt-reasoning.js): only the prompt the user opened, for display.
 * Without it nothing the AI wrote leaves here.
 */
export function readTurns(transcriptPath, { sessionId = null, homeDir = null, subagents = true, records = null, transform = null, cwd: startCwd = null, withLinks = false, textOf = null, notesOf = null, seenRecords = null } = {}) {
  const turns = [];
  const toolById = new Map();
  const seenUsage = new Set();
  const tokens = noTokens();
  // The agents a session started work beside it: their tokens are counted, and apart
  const subagentTokens = noTokens();
  const models = {};
  // The same by the time each was recorded, for a part of the session (inPeriodOf)
  const uses = [];
  const times = [];
  // A transcript written inside WSL names Linux paths: read as the Windows paths that reach the
  // same files (wsl.js). Its commands are not read for Markdown files (the parser reads Windows paths).
  const fromLinux = typeof transcriptPath === 'string' ? linuxPathMapper(transcriptPath) : null;
  const local = fromLinux || ((p) => p);
  let cwd = typeof startCwd === 'string' ? local(startCwd) : null;
  let current = null;
  let toolCalls = 0;
  // How much the model had in front of it (its context), per prompt, and when the app compacted
  // it (put a summary in the place of older messages). Numbers and times the app recorded
  const compactions = [];
  let compactedSincePrompt = false;
  let compactedSinceReply = false;
  let lastContext = null;
  let codexTotal = null;
  const noteContext = (size, { limit = null, atEnd = false } = {}) => {
    if (!(size > 0)) return;
    lastContext = size;
    compactedSinceReply = false;
    if (!current) return;
    const c = (current.context ||= { first: atEnd ? null : size, last: size, peak: size, limit: null });
    c.last = size;
    c.peak = Math.max(c.peak, size);
    if (limit > 0) c.limit = limit;
  };
  const noteCompaction = (time, trigger, before) => {
    // One compaction may be written twice (Codex: the new history, and an event)
    if (compactedSinceReply) return;
    compactedSinceReply = true;
    compactedSincePrompt = true;
    compactions.push({ time, trigger, before: before > 0 ? before : lastContext });
    // That it happened stands among the steps of the prompt that is read; what the summary says is not read
    if (notesOf !== null && current && turns[notesOf] === current) notes.push({ kind: 'summary', text: '', time, order: ++order });
    if (current && trigger === 'auto') current.compactions = (current.compactions || 0) + 1;
  };
  // Codex names when it begins and ends to work: what the person writes in between is one more
  // prompt of the same turn. `null` while it is not at work
  let codexPrompts = null;
  const startTurn = (turn) => {
    current = { ...turn, afterCompaction: compactedSincePrompt };
    compactedSincePrompt = false;
    compactedSinceReply = false;
    turns.push(current);
  };
  // Records turned into this shape from another app's keep a prompt's text only
  const keepsParts = !records && !transform;

  // Since when the app lists the files its commands changed: earlier ones are not known
  let listsChangesFrom = null;
  const allWrites = [];
  const allEvents = [];
  const skillPaths = {};
  const listedSkills = new Set();
  const loadedDocs = new Set();
  let pendingCommand = null;

  // Claude Code starts a skill with its Skill tool; the other apps have the model read its file
  let hasSkillTool = false;
  const addSkill = (name, via, time, subagent, where = null, call = null) => {
    if (!name) return;
    const e = { kind: 'skill', name, via, time, subagent };
    // A SKILL.md read in pages, or by several commands for one prompt, is one use
    if (via === 'read' || via === 'shell') e.once = `${name}|${turns.length}|${subagent ? 1 : 0}`;
    if (call) e.call = call;
    if (where) e.where = where;
    if (hasSkillTool && (via === 'read' || via === 'shell')) e.looked = true;
    // For the network: the prompt it belongs to, and what came before it
    if (withLinks) Object.assign(e, { turn: via === 'typed' ? current : at, order: ++order });
    allEvents.push(e);
  };
  const addDoc = (p, via, time, subagent, call = null) => {
    if (!p) return;
    if (via === 'loaded') {
      if (loadedDocs.has(p)) return;
      loadedDocs.add(p);
    }
    allEvents.push({ kind: 'doc', path: p, via, time, subagent, ...(call ? { call } : {}) });
  };
  const addReadPath = (p, via, time, subagent, call = null) => {
    const skill = skillOfSkillFile(p);
    if (skill) addSkill(skill, via, time, subagent, p, call);
    else if (isMarkdownPath(p)) addDoc(p, via, time, subagent, call);
  };
  const shellReads = (shell, time, subagent) => {
    // The command is read here, in memory, for the Markdown files it reads; only paths leave
    if (fromLinux || !shell || typeof shell.script !== 'string') return;
    const base = typeof shell.workdir === 'string' && path.isAbsolute(shell.workdir) ? shell.workdir : shell.workdir && cwd ? path.resolve(cwd, shell.workdir) : cwd;
    for (const p of shellMarkdownReads(shell.script, base, { homeDir, powershell: shell.powershell })) addReadPath(p, 'shell', time, subagent);
  };

  // The files each prompt looked at and changed, for the network (prompt-network.js), only when
  // asked for: paths, line counts and times. `at` is the prompt the record at hand belongs to:
  // the app writes its id on what a prompt led to, also on a subagent's records; without one
  // it is the prompt before it
  const linked = [];
  // Files Git put in place for a command (`git merge`): changed on the disk, and by no prompt
  const gitPlaced = [];
  const gitOf = new Map();
  // What the AI wrote for the one prompt that was asked for, each text once
  const notes = [];
  const seenNotes = new Map();
  const addNote = ({ kind, text, summary }, time, again = false) => {
    const key = text ? `${kind}|${text}` : null;
    // Recorded twice is written once: at the same moment, or with nothing in between. The same
    // words again after another step were written again
    const before = key ? seenNotes.get(key) : null;
    if (before && (before.order === order || before.time === time)) return;
    // Codex writes a thought's parts, then all of them again: only notes stand in between
    if (before && again && order - before.order === notes.length - before.count) return;
    notes.push({ kind, text, time, order: ++order, ...(summary ? { summary } : {}) });
    if (key) seenNotes.set(key, { order, time, count: notes.length });
  };
  // The order things stand in the record, for those of the same moment
  let order = 0;
  const failedCalls = new Set();
  // What each prompt did, call by call in order (a subagent's apart, by its id, under the call
  // that started it): what kind of call, the files it names and whether the app says it failed
  const calls = [];
  const agentCalls = new Map();
  const agentOf = new Map();
  let subagentId = null;
  const callById = new Map();
  // Whether the record says how the command of the call at hand ended. Another app's often says
  // only that the call worked, which a command that failed can also do
  let endTold = true;
  const addCall = (kind, name, tool, id, time, shell, background, list = calls) => {
    if (!at) return;
    // Of a command only whether it runs tests, a build or a check leaves here, and whether the
    // record would say that one of them ended with an error
    const { kinds, untold, unclear } = kind === 'shell' && shell && typeof shell.script === 'string' ? shellCommandRuns(shell.script, { powershell: shell.powershell }) : { kinds: [], untold: [], unclear: [] };
    const n = String(name || '').toLowerCase();
    const c = {
      turn: at,
      order: ++order,
      kind: kind === 'write' || kind === 'edit' ? 'change' : kind === 'read' || SEARCH_TOOLS.has(n) ? 'look' : kind === 'shell' ? 'command' : tool.helper === 'agent' ? 'agent' : WEB_TOOLS.has(n) ? 'web' : 'other',
      labels: kinds,
      // One left running in the background is answered before it ends
      untold: background ? kinds : untold,
      unclear,
      ...(endTold ? {} : { endUntold: true }),
      read: kind === 'read' ? [...tool.targets] : [],
      changed: kind === 'write' || kind === 'edit' ? [...tool.targets] : [],
      ...(tool.helper === 'skill' ? { skill: true } : {}),
      id: id || null,
      time
    };
    // An agent that began with a copy of the conversation can repeat a call of it
    if (list !== calls && id && callById.has(id)) return;
    list.push(c);
    if (id) callById.set(id, c);
  };
  const turnOfPrompt = new Map();
  // The prompt a subagent was started for: the app writes the id of the prompt it had begun with,
  // also when the person typed another one before the subagent was started
  const startOfAgent = new Map();
  const roundOf = (turn) => {
    let i = turns.indexOf(turn);
    while (i > 0 && turns[i].during) i -= 1;
    return i;
  };
  const callTurn = new Map();
  let at = null;
  let subagentTurn = null;
  let inSubagentFile = false;
  const turnBefore = (time) => {
    if (time === null) return null;
    let found = null;
    for (const t of turns) if (t.time !== null && t.time <= time) found = t;
    return found;
  };
  const placeRecord = (record, time, subagent) => {
    const id = typeof record.promptId === 'string' ? record.promptId : null;
    if (!subagent) {
      at = current;
      if (id && at && !pendingCommand && !turnOfPrompt.has(id)) turnOfPrompt.set(id, at);
      return;
    }
    if (id && turnOfPrompt.has(id)) {
      const asked = turnOfPrompt.get(id);
      const start = startOfAgent.get(record.agentId);
      subagentTurn = start && start !== asked && roundOf(start) === roundOf(asked) ? start : asked;
    }
    at = record.isSidechain && !inSubagentFile ? current : subagentTurn || turnBefore(time);
  };
  // `change` says where a change was in the file (line-origins.js) and when it was done; a change
  // to a file in a worktree is made to another copy of it, and says nothing about this one
  const addLink = (p, kind, how, id, time, subagent, lines = null, turn = at, place = null) => {
    if (!turn || !p) return;
    const change = kind === 'changed' ? { change: withoutWorktree(p) === p ? { place, at: time, call: id || null } : null } : {};
    const link = { turn, path: p, kind, how, id: how === 'command' && kind === 'changed' ? null : id || null, time, subagent, lines, order: ++order, ...change };
    linked.push(link);
    return link;
  };
  const setText = (link, read) => {
    if (textOf && link && textOf(link.path)) link.text = read() || link.text || null;
  };
  /** Where a finished write or edit call was, told by the app after it. */
  const addPlace = (id, time, placeOf, file = null) => {
    if (!id) return;
    const own = linked.filter((l) => l.id === id && l.change && (file === null || l.path === file));
    if (own.length !== 1) return;
    own[0].change.place = placeOf(own[0]);
    own[0].change.at = time ?? own[0].change.at;
  };
  const addEditPlace = (result, id, time) => {
    if (!result || typeof result !== 'object' || !Array.isArray(result.structuredPatch)) return;
    // A new file has no lines before the call: all of them are its own
    addPlace(id, time, (l) => (result.type === 'create' && l.lines !== null ? { whole: l.lines } : placeOfHunks(result.structuredPatch, { context: DIFF_CONTEXT })));
    if (textOf) for (const l of linked) if (l.id === id && l.kind === 'changed') setText(l, () => (result.type === 'create' && typeof result.content === 'string' ? textOfNewFile(result.content) : textOfHunks(result.structuredPatch)));
  };
  /** The files a finished command changed, as the app lists them: paths, line counts and places only. */
  const addChangedFiles = (result, id, time, subagent) => {
    const diff = result && typeof result === 'object' ? result.bashEditDiff : null;
    if (!diff || !Array.isArray(diff.changedFiles)) return;
    const hunksOf = new Map((Array.isArray(diff.files) ? diff.files : []).map((f) => [f?.filePath, f?.hunks]));
    const made = new Set(Array.isArray(diff.createdFiles) ? diff.createdFiles : []);
    diff.changedFiles.forEach((p, i) => {
      if (typeof p !== 'string' || !p) return;
      const n = Array.isArray(diff.changedLines) ? diff.changedLines[i] : null;
      const lines = n && Number.isFinite(n.added) && Number.isFinite(n.removed) ? n.added + n.removed : null;
      const target = resolveTarget(local(p), cwd);
      const place = lines === null ? null : made.has(p) ? { whole: n.added } : placeOfHunks(hunksOf.get(p), { context: DIFF_CONTEXT, counts: n });
      const turn = callTurn.get(id) || at;
      const git = gitOf.get(id);
      if (git === 'only') {
        if (target && turn) gitPlaced.push({ turn, path: target, time, change: { place, at: time, call: id || null } });
        return;
      }
      // Something else in the command may have written it, or Git; or another command that was
      // at work at the same time (`shared`), also a subagent's: which one is not recorded, nor how
      // many of the lines
      const whose = git ? 'git' : diff.shared === true ? 'other' : null;
      const link = addLink(target, 'changed', 'command', id, time, subagent, whose ? null : lines, turn, place);
      if (link && whose) Object.assign(link, { likely: true, whose });
      setText(link, () => {
        const text = textOfHunks(hunksOf.get(p));
        return text && made.has(p) ? { ...text, before: 'new' } : text;
      });
      if (target) callById.get(id)?.changed.push(target);
    });
  };
  /** The same for Wrapped's results: paths only, and not what Git put in place (`git merge`). */
  const addCommandChanges = (tool, result, time) => {
    const files = result && typeof result === 'object' ? result.bashEditDiff?.changedFiles : null;
    if (!keepsParts || !Array.isArray(files)) return;
    if (time !== null && (listsChangesFrom === null || time < listsChangesFrom)) listsChangesFrom = time;
    if (tool.moves) return;
    tool.changed = files.filter((p) => typeof p === 'string' && p).map((p) => resolveTarget(local(p), cwd)).filter(Boolean);
    tool.changedAt = time ?? tool.time;
  };
  /** A call's command with the shell it is for; other apps' records carry the name `Bash` for any shell. */
  const commandOf = (name, input) => (input && typeof input.command === 'string'
    ? { script: input.command, workdir: typeof input.workdir === 'string' ? input.workdir : null, powershell: isPowerShellTool(keepsParts ? name : name === 'PowerShell' ? name : 'shell') }
    : null);
  const linkTool = (kind, name, tool, input, id, time, subagent, shell, until, places) => {
    if (id) callTurn.set(id, at);
    if (kind === 'write' || kind === 'edit') {
      const lines = new Map(writtenContentOf(name, input, tool.targets).map((w) => [w.path, w.lines]));
      // `until`: the change was made between `time` and then; the app does not say when
      for (const t of tool.targets) {
        const link = addLink(t, 'changed', 'tool', id, time, subagent, lines.get(t) ?? null);
        if (link && until !== null) link.until = until;
        // Where in the file, when the record says so with the call: numbers only
        const where = link?.change && places?.find((x) => resolveTarget(local(x.path), cwd) === t);
        if (where) link.change = { ...link.change, place: where.place, ...(where.after ? { after: timeOf({ timestamp: where.after }) } : {}) };
        setText(link, () => textOfCall(input, (named) => t === named || t.endsWith(path.sep + path.normalize(named))));
      }
    } else if (kind === 'read') {
      for (const t of tool.targets) addLink(t, 'read', 'tool', id, time, subagent);
    } else if (kind === 'shell' && !fromLinux) {
      const sh = shell || commandOf(name, input);
      if (!sh || typeof sh.script !== 'string') return;
      if (id && keepsParts && !shell) gitOf.set(id, gitPlaces(sh.script, { powershell: sh.powershell }));
      const base = typeof sh.workdir === 'string' && path.isAbsolute(sh.workdir) ? sh.workdir : sh.workdir && cwd ? path.resolve(cwd, sh.workdir) : cwd;
      // Any file a command reads in Claude Code's own records; Markdown only in other apps'
      const reads = shell || !keepsParts ? shellMarkdownReads : shellFileReads;
      for (const p of reads(sh.script, base, { homeDir, powershell: sh.powershell })) {
        addLink(p, 'read', 'command', id, time, subagent);
        callById.get(id)?.read.push(p);
      }
    }
  };

  const addTool = (name, input, id, time, subagent, shell = null, until = null, places = null) => {
    const kind = toolKind(name);
    const tool = { kind, targets: kind === 'shell' ? [] : targetsOf(input, cwd, local), isError: false, time };
    const helper = helperOf(name);
    if (helper) tool.helper = helper;
    if (kind === 'write' || kind === 'edit') {
      const removed = removedBy(input, cwd, local);
      if (removed) tool.removed = removed;
      // Counted from the text the call carries, in memory; only numbers and headings leave here
      for (const w of writtenContentOf(name, input, tool.targets)) allWrites.push({ ...w, time, subagent, ...(id ? { call: id } : {}) });
    }
    if (kind === 'read') for (const t of tool.targets) addReadPath(t, 'read', time, subagent, id);
    if (kind === 'shell') shellReads(shell || commandOf(name, input), time, subagent);
    const skill = skillOfToolCall(name, input);
    if (skill) {
      addSkill(skill, 'tool', time, subagent, null, id);
      tool.helper = 'skill';
    }
    if (withLinks) {
      const list = !subagent ? calls : subagentId ? agentCalls.get(subagentId) || agentCalls.set(subagentId, []).get(subagentId) : null;
      if (list) addCall(kind, name, tool, id, time, kind === 'shell' ? shell || commandOf(name, input) : null, input?.run_in_background === true, list);
      linkTool(kind, name, tool, input, id, time, subagent, shell, until, places);
    }
    if (subagent) return;
    if (kind === 'shell' && keepsParts) {
      const sh = shell || commandOf(name, input);
      tool.moves = shellMovesVersions(sh?.script, { powershell: sh?.powershell });
    }
    toolCalls += 1;
    if (id) toolById.set(id, tool);
    if (current) current.tools.push(tool);
  };

  // Codex: a script that calls tools (`exec`), until what it did is recorded beside it. A script
  // whose version recorded nothing counts by the patch written in it, else as one call
  const scripts = new Map();
  // Commands that were still at work when they were answered, by the number Codex gave them, and
  // the later calls that ask how they went
  const running = new Map();
  const polls = new Map();
  const endOfRun = (id, failed) => {
    if (failed && toolById.has(id)) toolById.get(id).isError = true;
    const call = callById.get(id);
    if (call && 'untoldAtFirst' in call) {
      call.untold = call.untoldAtFirst;
      delete call.untoldAtFirst;
    }
  };
  let codexChild = null;
  let codexModel = null;
  const closeScripts = (callId = null) => {
    for (const [id, s] of scripts) {
      if (callId !== null && id !== callId) continue;
      scripts.delete(id);
      if (s.recorded) continue;
      const patch = /^\*\*\* Begin Patch/m.test(s.script) || /[`"']\*\*\* Begin Patch\n/.test(s.script);
      addTool(patch ? 'apply_patch' : 'exec', patch ? { input: s.script } : {}, id, s.time, false);
    }
  };
  const addItemPlaces = (item, time) => {
    if (!withLinks) return;
    // A file moved while it was changed was at its old name before: its place is left out
    for (const c of item.changes) {
      const file = resolveTarget(local(c.movedTo || c.path), cwd);
      if (textOf) for (const l of linked) if (l.id === item.id && l.kind === 'changed' && l.path === file) setText(l, () => (c.type === 'update' ? textOfHunks(hunksOfDiff(c.text)) : c.type === 'add' ? textOfNewFile(c.text) : textOfRemovedFile(c.text)));
      if (!c.movedTo) addPlace(item.id, time, (l) => (c.type === 'update' ? placeOfDiff(c.text) : { whole: c.type === 'add' ? l.lines : 0 }), file);
    }
  };
  const addCompletedItem = (item, time) => {
    // A call of its own already counted: only whether it failed
    const known = item.id ? toolById.get(item.id) : null;
    if (known) {
      if (item.kind === 'command') endOfRun(item.id, item.failed);
      else if (item.failed) known.isError = true;
      else if (item.kind === 'files') addItemPlaces(item, time);
      return;
    }
    for (const s of scripts.values()) s.recorded = true;
    if (item.kind === 'command') {
      addTool('exec_command', {}, item.id, time, false, codexShellCommand(null, { command: item.command, workdir: item.workdir }));
    } else {
      const patch = patchOfChanges(item.changes.map((c) => ({ ...c, path: local(c.path), movedTo: c.movedTo ? local(c.movedTo) : null })));
      // A change that failed wrote nothing
      if (item.failed) addTool('apply_patch', {}, item.id, time, false);
      else {
        addTool('apply_patch', { input: patch }, item.id, time, false);
        addItemPlaces(item, time);
      }
    }
    if (item.failed && item.id && toolById.has(item.id)) toolById.get(item.id).isError = true;
  };

  const confirmCommand = () => {
    const c = pendingCommand;
    pendingCommand = null;
    startTurn({ text: `/${c.name}${c.args ? ` ${c.args}` : ''}`, time: c.time, tools: [], interrupted: false, picture: false, outputTokens: 0, model: null });
    if (c.promptId) turnOfPrompt.set(c.promptId, current);
    addSkill(c.name, 'typed', c.time, false);
  };

  const readAttachment = (a, time, subagent) => {
    if (!a || typeof a !== 'object') return;
    // Paths and names only: the `content` these carry is never read
    if (a.type === 'instructions' && Array.isArray(a.files)) {
      for (const f of a.files) if (f && typeof f.path === 'string') addDoc(resolveTarget(local(f.path), cwd), 'loaded', time, subagent);
    } else if (a.type === 'nested_memory' && typeof a.path === 'string') {
      addDoc(resolveTarget(local(a.path), cwd), 'loaded', time, subagent);
    } else if (a.type === 'invoked_skills' && Array.isArray(a.skills)) {
      for (const sk of a.skills) {
        if (!sk || typeof sk.name !== 'string' || skillPaths[sk.name]) continue;
        if (typeof sk.path === 'string') skillPaths[sk.name] = sk.path.startsWith('bundled:') ? 'bundled' : resolveTarget(local(sk.path), cwd) || null;
      }
    } else if (a.type === 'skill_listing' && Array.isArray(a.names)) {
      for (const n of a.names) if (typeof n === 'string') listedSkills.add(n.replace(/^\//, ''));
    }
  };

  const handle = (record, subagent) => {
    if (typeof record.cwd === 'string') cwd = local(record.cwd);
    // A finished command names its own folder too, which is not where the session is
    if ((record.type === 'session_meta' || record.type === 'turn_context') && typeof record.payload?.cwd === 'string') cwd = local(record.payload.cwd);
    const time = timeOf(record);
    const message = record.message;
    const payload = record.payload;
    hasSkillTool = keepsParts && Boolean(message) && !payload;

    if (record.attachment) readAttachment(record.attachment, time, subagent);

    if (!subagent) {
      if (time !== null) times.push(time);
      // A typed slash command is a prompt once the app shows it ran a skill: the skill's body
      // follows as a meta record (never read), or the name is one of the app's skills
      if (pendingCommand) {
        if (record.isMeta && message && message.role === 'user' && !record.sourceToolUseID) confirmCommand();
        else if (record.type === 'user' || record.type === 'assistant' || payload) pendingCommand = null;
      }
      const command = typedCommandOf(record);
      if (command) {
        pendingCommand = { ...command, time, promptId: typeof record.promptId === 'string' ? record.promptId : null };
        if (listedSkills.has(command.name)) confirmCommand();
      }

      // The user's prompt (or an interruption)
      if (record.type === 'session_meta' && codexChild === null) codexChild = isCodexSubagentMeta(payload);
      const text = codexChild ? '' : userTextOfRecord(record);
      if (payload && isCodexInterruption(payload) && current) current.interrupted = true;
      if (payload?.type === 'task_started' || payload?.type === 'turn_started') codexPrompts = 0;
      else if (payload?.type === 'task_complete' || payload?.type === 'turn_complete' || payload?.type === 'turn_aborted') codexPrompts = null;
      if (text && payload) closeScripts();
      if (text) {
        if (INTERRUPT_TEXT.test(text)) {
          if (current) current.interrupted = true;
        } else if (payload && current && current.codexKind && current.codexKind !== payload.type && current.text === text && current.tools.length === 0) {
          // Codex writes one prompt twice, as a message and as an event: counted once
          if (keepsParts && hasPicture(payload)) current.picture = true;
        } else if (payload) {
          startTurn({ text, time, tools: [], interrupted: false, codexKind: payload.type, picture: keepsParts ? hasPicture(payload) : null, outputTokens: 0, model: codexModel, ...(codexPrompts ? { during: true } : {}) });
          if (codexPrompts !== null) codexPrompts += 1;
        } else {
          startTurn({ text, time, tools: [], interrupted: false, picture: keepsParts ? hasPicture(record.message || record) : null, outputTokens: 0, model: null });
        }
      }
      // Typed while the AI was at work: its own prompt from where the AI got it. What the AI does
      // from there on can still be for the earlier one, which the record does not tell
      const queued = withLinks && keepsParts ? queuedTextOfRecord(record) : '';
      if (queued) startTurn({ text: queued, time, tools: [], interrupted: false, picture: hasPicture({ content: record.attachment.prompt }), outputTokens: 0, model: null, ...(current ? { during: true } : {}) });
    }

    if (withLinks) placeRecord(record, time, subagent);
    subagentId = subagent && typeof record.agentId === 'string' ? record.agentId : null;
    // A reply the app made up itself (an error, an empty one) is not the AI's
    const asked = notesOf !== null && withLinks && !subagent && !codexChild && at !== null && turns[notesOf] === at && record.isApiErrorMessage !== true && message?.model !== '<synthetic>';
    const askedReply = asked && message && record.type === 'assistant';
    if (askedReply && typeof message.content === 'string') for (const n of notesIn(message.content)) addNote(n, time);
    if (asked && payload) for (const n of codexNotes(payload)) addNote(n, time, true);

    // Claude Code: tool calls and token use on assistant records, results on user records
    if (message && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!block || typeof block !== 'object') continue;
        if (askedReply && block.type !== 'tool_use') for (const n of notesIn([block])) addNote(n, time);
        if (block.type === 'tool_use') {
          endTold = keepsParts || block.ended === true;
          // Some apps date the whole reply by its request; the call's own time is told apart then
          const own = timeOf({ timestamp: block.time });
          if (own !== null) times.push(own);
          addTool(block.name, block.input, block.id, own ?? time, subagent, null, timeOf({ timestamp: block.until }), Array.isArray(block.places) ? block.places : null);
          endTold = true;
        }
        if (block.type === 'tool_result' && block.tool_use_id && block.is_error === true) failedCalls.add(block.tool_use_id);
        if (withLinks && block.type === 'tool_result' && block.tool_use_id) {
          addChangedFiles(record.toolUseResult, block.tool_use_id, time, subagent);
          addEditPlace(record.toolUseResult, block.tool_use_id, time);
          const agent = record.toolUseResult?.agentId;
          if (typeof agent === 'string') {
            agentOf.set(block.tool_use_id, agent);
            if (!startOfAgent.has(agent) && callTurn.get(block.tool_use_id)) startOfAgent.set(agent, callTurn.get(block.tool_use_id));
          }
        }
        if (!subagent && block.type === 'tool_result' && block.tool_use_id) {
          const tool = toolById.get(block.tool_use_id);
          if (tool && block.is_error === true) tool.isError = true;
          if (tool && tool.kind === 'shell') addCommandChanges(tool, record.toolUseResult, time);
        }
      }
    }
    if (message && message.usage && typeof message.usage === 'object') {
      // One reply is written as several records that repeat its usage: count it once
      const key = message.id || record.requestId || null;
      if (!key || !seenUsage.has(key)) {
        if (key) seenUsage.add(key);
        const used = tokensOfUsage(message.usage);
        const sum = subagent ? subagentTokens : tokens;
        for (const k of Object.keys(sum)) sum[k] += used[k];
        const use = { time, subagent, tokens: used, model: null };
        uses.push(use);
        if (subagent) return;
        if (current) current.outputTokens += used.output;
        // What the model was given for this reply. Of a reply in several rounds, the last one
        if (keepsParts) {
          const rounds = Array.isArray(message.usage.iterations) ? message.usage.iterations : [];
          const last = rounds.length > 1 && rounds.at(-1) && typeof rounds.at(-1) === 'object' ? tokensOfUsage(rounds.at(-1)) : used;
          noteContext(last.input + last.cacheRead + last.cacheWrite);
        }
        if (typeof message.model === 'string' && !message.model.startsWith('<')) {
          models[message.model] = (models[message.model] || 0) + 1;
          use.model = message.model;
          if (current && !current.model) current.model = message.model;
        }
      }
    }

    if (subagent) return;
    // Another app's records that say how full the context was after the reply
    if (message && message.context) noteContext(message.context.tokens, { limit: message.context.limit, atEnd: true });
    if (record.type === 'system' && record.subtype === 'compact_boundary') {
      const c = record.compactMetadata || {};
      noteCompaction(time, c.trigger === 'auto' || c.trigger === 'manual' ? c.trigger : null, Number(c.preTokens) || null);
    }

    // Codex: tool calls and their outputs are response items
    if (payload && typeof payload === 'object') {
      if (record.type === 'compacted' || payload.type === 'context_compacted') noteCompaction(time, null, null);
      const chosen = codexChosenSkill(payload);
      if (chosen && !codexChild) addSkill(chosen.name, 'typed', time, false, resolveTarget(local(chosen.path), cwd));
      if (record.type === 'turn_context' && typeof payload.model === 'string' && payload.model) {
        models[payload.model] = (models[payload.model] || 0) + 1;
        uses.push({ time, subagent: false, tokens: noTokens(), model: payload.model });
        codexModel = payload.model;
        // Written before the prompt in one version, after it in another
        if (current && !current.model) current.model = codexModel;
      }
      const item = codexCompletedItem(payload);
      if (item) addCompletedItem(item, time);
      if (payload.type === 'custom_tool_call' && payload.name === 'exec' && typeof payload.input === 'string') {
        scripts.set(String(payload.call_id), { script: payload.input, time, recorded: false });
      } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        const args = parseArgs(payload.arguments ?? payload.input);
        const isShell = CODEX_SHELL_TOOLS.has(String(payload.name || ''));
        if (payload.name === 'write_stdin' && running.has(String(args.session_id))) polls.set(payload.call_id, running.get(String(args.session_id)));
        const patch = isShell ? codexShellPatch(payload, args) : null;
        if (patch) addTool('apply_patch', { input: patch.patch, workdir: patch.workdir }, payload.call_id, time, false);
        else addTool(payload.name, args, payload.call_id, time, false, isShell ? codexShellCommand(payload, args) : null);
      } else if (payload.type === 'local_shell_call') {
        const patch = codexShellPatch(payload, null);
        if (patch) addTool('apply_patch', { input: patch.patch, workdir: patch.workdir }, payload.call_id, time, false);
        else addTool('local_shell', {}, payload.call_id, time, false, codexShellCommand(payload, null));
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        closeScripts(String(payload.call_id));
        const tool = toolById.get(payload.call_id);
        const end = codexCallEnd(payload.output);
        // The answer of a call that only waits for an earlier command tells how that one ended
        const waited = polls.get(payload.call_id);
        if (waited && (end === 'ok' || end === 'failed')) endOfRun(waited, end === 'failed');
        else if (tool && end === 'failed') tool.isError = true;
        else if (end === 'running' && !waited) {
          // Answered before it ended: how it ended may come with a later call, or not at all
          const run = codexRunningSession(payload.output);
          if (run) running.set(run, payload.call_id);
          const call = callById.get(payload.call_id);
          if (call) Object.assign(call, { untoldAtFirst: call.untold, untold: call.labels });
        }
      } else if (payload.type === 'token_count' && payload.info && payload.info.total_token_usage) {
        // Codex keeps a running total: the last one is the session's
        const u = payload.info.total_token_usage;
        const before = { ...tokens };
        // Its input count holds what came from the cache and what went into it
        const cached = Number(u.cached_input_tokens) || 0;
        const stored = Number(u.cache_write_input_tokens) || 0;
        if (Number(u.input_tokens)) {
          tokens.input = Math.max(0, Number(u.input_tokens) - cached - stored);
          tokens.cacheRead = cached;
          tokens.cacheWrite = stored;
        }
        // The count comes again with other news: only a new total is a new reply
        const total = Number(u.total_tokens) || (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0);
        if (total !== codexTotal) noteContext(Number(payload.info.last_token_usage?.input_tokens) || 0, { limit: Number(payload.info.model_context_window) || null });
        codexTotal = total;
        const written = Number(u.output_tokens) || tokens.output;
        if (current && written > tokens.output) current.outputTokens += written - tokens.output;
        tokens.output = written;
        uses.push({ time, subagent: false, tokens: Object.fromEntries(Object.keys(tokens).map((k) => [k, Math.max(0, tokens[k] - before[k])])), model: null });
      }
    }
  };

  const ownRecords = new Set();
  const readFile = (filePath, subagentFile) => {
    for (const buf of recordLines(filePath, { maxLine: MAX_PARSED_LINE })) {
      if (buf.length === 0) continue;
      if (buf.length > MAX_PARSED_LINE) {
        if (subagentFile) continue;
        // A tool's output: only whether it reported an error
        const head = buf.subarray(0, 4096).toString('utf8');
        const id = /"tool_use_id"\s*:\s*"([^"]+)"/.exec(head)?.[1];
        if (id && toolById.has(id) && /"is_error"\s*:\s*true/.test(head)) toolById.get(id).isError = true;
        continue;
      }
      let record;
      try {
        record = JSON.parse(buf.toString('utf8'));
      } catch {
        continue;
      }
      // Another app's transcript lines, read into the same shape (Cursor's agent transcripts)
      if (transform && record) record = transform(record);
      if (!record || typeof record !== 'object') continue;
      const recordSession = record.sessionId || record.session_id;
      if (sessionId && recordSession && String(recordSession) !== String(sessionId)) continue;
      if (seenRecords && typeof record.uuid === 'string') {
        if (seenRecords.has(record.uuid)) {
          if (!subagentFile && typeof record.cwd === 'string') cwd = local(record.cwd);
          continue;
        }
        ownRecords.add(record.uuid);
      }
      // A subagent's records (in its own file, or in the main one in older transcripts) add
      // skills, Markdown files and writes, never prompts
      if (!subagentFile && record.isSidechain) {
        const mainCwd = cwd;
        handle(record, true);
        cwd = mainCwd;
      } else handle(record, subagentFile);
    }
  };

  if (records) {
    // Records already read from a store (Cursor's database): handled like a transcript's
    for (const record of records) {
      if (record && typeof record === 'object') handle(record, false);
    }
  } else readFile(transcriptPath, false);
  closeScripts();
  pendingCommand = null;
  if (subagents && !records) {
    const mainCwd = cwd;
    inSubagentFile = true;
    for (const file of subagentFiles(transcriptPath)) {
      cwd = mainCwd;
      subagentTurn = null;
      readFile(file, true);
    }
  }

  for (const id of ownRecords) seenRecords.add(id);

  // A call that failed, or that the user refused, wrote, read and started nothing. What a failed
  // command names it may still have read
  const failed = (id) => Boolean(id && (failedCalls.has(id) || toolById.get(id)?.isError));
  const done = ({ call }) => !failed(call);
  const writes = allWrites.filter(done).map(({ call: _call, ...w }) => w);
  const seenOnce = new Set();
  const events = allEvents.filter(done).filter((e) => !e.once || (!seenOnce.has(e.once) && seenOnce.add(e.once))).map(({ call: _call, once: _once, ...e }) => e);

  // A skill the session wrote or changed is read to work on it
  const written = new Set(writes.map((w) => w.path));
  for (const e of events) if (e.kind === 'skill' && (e.via === 'read' || e.via === 'shell') && written.has(e.where)) e.looked = true;

  times.sort((a, b) => a - b);
  const indexOfTurn = withLinks ? new Map(turns.map((t, i) => [t, i])) : null;
  const toldCall = ({ turn, id, ...c }, depth = 0) => {
    // What the agent a call started did for the same prompt; one can be given more work later.
    // The agents it started itself are not told apart
    const its = c.kind === 'agent' && depth === 0 ? (agentCalls.get(agentOf.get(id)) || []).filter((x) => x.turn === turn) : [];
    return { ...c, turn: indexOfTurn.get(turn), failed: failed(id), ...(its.length ? { agent: its.map((x) => toldCall(x, 1)) } : {}) };
  };
  return {
    turns,
    // What a call that failed named was not read or written; a change a failed command still
    // made is in the app's own list
    links: linked
      .filter((l) => !failed(l.id))
      .map(({ turn, id: _id, ...l }) => ({ ...l, turn: indexOfTurn.get(turn) })),
    // A change in a worktree is one to another copy of the file
    gitPlaced: gitPlaced.filter((g) => withoutWorktree(g.path) === g.path).map((g) => ({ ...g, turn: indexOfTurn.get(g.turn) })),
    calls: calls.map((c) => toldCall(c)),
    notes,
    // Each skill used, with the prompt it was used for
    skillUses: withLinks ? events.filter((e) => e.kind === 'skill' && e.turn).map(({ kind: _kind, where: _where, turn, ...e }) => ({ ...e, turn: indexOfTurn.get(turn) })) : [],
    toolCalls,
    writes,
    events,
    listsChangesFrom,
    skillPaths,
    tokens,
    subagentTokens,
    // A Codex session an agent worked in for another one
    agentSession: codexChild === true,
    compactions,
    models,
    startedAt: times.length ? times[0] : null,
    endedAt: times.length ? times[times.length - 1] : null,
    activeMs: activeTimeOf(times),
    times,
    uses
  };
}

/** Time between records, without the gaps longer than ACTIVE_GAP_MS. `times` in order. */
function activeTimeOf(times) {
  let ms = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > 0 && gap <= ACTIVE_GAP_MS) ms += gap;
  }
  return ms;
}

/**
 * The part of a session inside a period. A session can go on for weeks: only the prompts given in
 * the period count, with all they led to, and the time, tokens and replies recorded in it. A
 * prompt without a time stands with the one before it (else the next one); a record without any
 * times is left whole, since its dates are the session's.
 */
function inPeriodOf(read, isIn) {
  const kept = new Set();
  let time = read.turns.find((t) => t.time !== null)?.time ?? null;
  for (const t of read.turns) {
    time = t.time ?? time;
    if (isIn(time)) kept.add(t);
  }
  const turns = read.turns.filter((t) => kept.has(t));
  const tokens = noTokens();
  const subagentTokens = noTokens();
  const models = {};
  for (const u of read.uses) {
    if (!isIn(u.time)) continue;
    const sum = u.subagent ? subagentTokens : tokens;
    for (const k of Object.keys(sum)) sum[k] += u.tokens[k];
    if (u.model) models[u.model] = (models[u.model] || 0) + 1;
  }
  return {
    kept,
    turns,
    tokens,
    subagentTokens,
    models,
    toolCalls: turns.reduce((n, t) => n + t.tools.length, 0),
    compactions: read.compactions.filter((c) => isIn(c.time)),
    activeMs: activeTimeOf(read.times.filter(isIn))
  };
}

/* ---------- steps ---------- */

function touchedFiles(turn) {
  const set = new Set();
  for (const tool of turn.tools) if (tool.kind !== 'shell' && tool.kind !== 'other') for (const t of tool.targets) set.add(t);
  return set;
}

/** After a pause this long, a prompt starts a new request unless it corrects the last reply. */
export const STEP_GAP_MS = 30 * 60 * 1000;

function turnEnd(turn) {
  let end = turn.time;
  for (const t of turn.tools) if (t.time !== null && t.time !== undefined && (end === null || t.time > end)) end = t.time;
  return end;
}

/**
 * Groups turns into steps (requests). A prompt continues the current step when it corrects the
 * last reply or follows an interruption; or, within half an hour of the last reply, when it is
 * a short "go on" or its reply works on a file the step's latest reply worked on. A file most
 * of the session works on (one in nearly every request, such as a main stylesheet) says
 * nothing about which request a prompt belongs to and is left out of that check.
 * `alsoTouched` adds files a turn changed that its tool calls do not name (the network only).
 */
export function groupSteps(turns, alsoTouched = null) {
  const touched = turns.map((t) => new Set([...touchedFiles(t), ...(alsoTouched?.get(t) || [])]));
  const turnsPerFile = new Map();
  for (const files of touched) for (const f of files) turnsPerFile.set(f, (turnsPerFile.get(f) || 0) + 1);
  const hub = new Set([...turnsPerFile].filter(([, n]) => n >= 4 && n >= turns.length * 0.3).map(([f]) => f));
  const steps = [];
  let step = null;
  turns.forEach((turn, i) => {
    turn.isCorrection = isCorrectionPrompt(turn.text);
    const files = touched[i];
    const previous = step ? step.turns[step.turns.length - 1] : null;
    const end = previous ? turnEnd(previous) : null;
    const recent = !previous || turn.time === null || end === null || turn.time - end <= STEP_GAP_MS;
    const overlaps = Boolean(step && recent && [...files].some((f) => !hub.has(f) && step.lastFiles.has(f)));
    const continues =
      step && (turn.isCorrection || (previous && previous.interrupted) || (recent && isContinuePrompt(turn.text)) || overlaps);
    if (!continues) {
      step = { turns: [], files: new Set(), lastFiles: new Set() };
      steps.push(step);
    }
    step.turns.push(turn);
    for (const f of files) step.files.add(f);
    const own = [...files].filter((f) => !hub.has(f));
    if (own.length) step.lastFiles = new Set(own);
  });
  return steps;
}

/**
 * What became of a file after a session last wrote it. Only the file's last save time is known
 * (no earlier ones), so this compares that time with the writes every session of the scan
 * recorded and with the hours each session ran (`history`, writeHistory()):
 *   kept                       its time is the session's last write: as the session left it
 *   rewritten-later            a later session wrote it again (recorded)
 *   rewritten-by-other-app     another app the user added wrote it later (recorded; peer-links.js)
 *   changed-in-session         saved again while this session still ran, by no write it
 *                              recorded: a command it ran (a formatter, a build), or you
 *   changed-in-other-session   saved again while another session ran, which recorded no write
 *   changed-outside            saved again when no session ran: by you or another program
 *   changed-later              saved again, with no history to tell when
 *   gone                       the file is not there; its project folder is
 *   folder-gone                the whole project folder is not where it was: moved, renamed,
 *                              deleted or on a disk that is not connected
 *   unknown
 */
export function fileStatus(filePath, lastWriteAt, platformServices, { history = null, sessionKey = null, missingFolders = [] } = {}) {
  if (platformServices && platformServices.isProtectedSystemPath(filePath)) return 'unknown';
  let st;
  try {
    st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  } catch {
    return 'unknown';
  }
  if (!st) return missingFolders.some((dir) => filePath.startsWith(dir + path.sep)) ? 'folder-gone' : 'gone';
  if (!st.isFile()) return 'unknown';
  if (lastWriteAt === null) return 'kept';
  if (history && history.writtenLaterBy(filePath, lastWriteAt + CHANGED_LATER_SLACK_MS, sessionKey)) return 'rewritten-later';
  if (history && history.otherAppWroteLater(filePath, lastWriteAt + CHANGED_LATER_SLACK_MS)) return 'rewritten-by-other-app';
  if (st.mtimeMs <= lastWriteAt + CHANGED_LATER_SLACK_MS) return 'kept';
  if (!history) return 'changed-later';
  const running = history.sessionsAt(st.mtimeMs, filePath);
  if (running.includes(sessionKey)) return 'changed-in-session';
  return running.length ? 'changed-in-other-session' : 'changed-outside';
}

export const CHANGED_STATUSES = new Set(['changed-later', 'changed-in-session', 'changed-in-other-session', 'changed-outside']);

/**
 * The writes every session of a scan recorded (WRITE / EDIT / PATCH operations with a time)
 * and the hours each ran, for fileStatus(). `operations` and `sessions` are the scan's models:
 * numbers, paths and times only. `peers` are other apps the user added (peerWriteHistory()): what
 * they wrote, and when they ran in the project a file is in.
 */
export function writeHistory(operations, sessions, { writeTypes = new Set(['WRITE', 'EDIT', 'PATCH']), peers = [] } = {}) {
  const byPath = new Map();
  for (const op of operations || []) {
    if (!op || !writeTypes.has(op.operationType) || !op.targetPath) continue;
    const time = Date.parse(op.timestamp || '');
    if (!Number.isFinite(time)) continue;
    const list = byPath.get(op.targetPath) || [];
    list.push({ sessionKey: op.sessionId, time });
    byPath.set(op.targetPath, list);
  }
  const windows = [];
  for (const s of sessions || []) {
    const from = Date.parse(s.startedAt || '');
    const to = Date.parse(s.endedAt || s.startedAt || '');
    if (Number.isFinite(from) && Number.isFinite(to)) windows.push({ sessionKey: s.id, from: from - 60000, to: to + CHANGED_LATER_SLACK_MS });
  }
  for (const s of peers.flatMap((p) => p.sessions)) {
    const from = Date.parse(s.startedAt || '');
    const to = Date.parse(s.endedAt || s.startedAt || '');
    if (s.folder && Number.isFinite(from) && Number.isFinite(to)) windows.push({ sessionKey: `other-app:${s.id}`, folder: s.folder, from: from - 60000, to: to + CHANGED_LATER_SLACK_MS });
  }
  const peerTimes = (filePath) => peers.flatMap((p) => p.writeTimes.get(filePath) || []);
  const writesOf = (filePath) => {
    const direct = byPath.get(filePath);
    if (direct) return direct;
    try {
      return byPath.get(fs.realpathSync(filePath)) || [];
    } catch {
      return [];
    }
  };
  return {
    /** The times any session recorded a write to the file. */
    writeTimes: (filePath) => [...writesOf(filePath).map((w) => w.time), ...peerTimes(filePath)],
    otherAppWroteLater: (filePath, after) => peerTimes(filePath).some((time) => time > after),
    writtenLaterBy: (filePath, after, sessionKey) => writesOf(filePath).some((w) => w.sessionKey !== sessionKey && w.time > after),
    sessionsWriting: (filePath) => new Set(writesOf(filePath).map((w) => w.sessionKey)),
    sessionsAt: (time, filePath = '') =>
      windows.filter((w) => time >= w.from && time <= w.to && (!w.folder || filePath.startsWith(w.folder + path.sep))).map((w) => w.sessionKey)
  };
}

function countOutcomes(files) {
  const is = (status) => files.filter((f) => f.status === status).length;
  return {
    filesWritten: files.length,
    filesKept: is('kept'),
    filesRewrittenLater: is('rewritten-later'),
    filesRewrittenByOtherApp: is('rewritten-by-other-app'),
    filesChangedLater: files.filter((f) => CHANGED_STATUSES.has(f.status)).length,
    filesChangedInSession: is('changed-in-session'),
    filesChangedInOtherSession: is('changed-in-other-session'),
    filesChangedOutside: is('changed-outside'),
    filesGone: is('gone'),
    filesFolderGone: is('folder-gone'),
    filesUnknown: is('unknown')
  };
}

/**
 * Files over several sessions: each once, as the last session that wrote it left it, and how many
 * sessions wrote each.
 */
export function filesOver(flows) {
  const last = new Map();
  const writers = new Map();
  for (const f of flows) {
    for (const file of f.files || []) {
      const prev = last.get(file.path);
      if (!prev || (file.lastWrite ?? -Infinity) > (prev.lastWrite ?? -Infinity)) last.set(file.path, file);
      writers.set(file.path, (writers.get(file.path) || new Set()).add(f.sessionId));
    }
  }
  return { outcomes: countOutcomes([...last.values()]), writers };
}

/** A request in numbers; with `kept`, only its prompts among those (a part of the session). */
function summarizeStep(step, index, kept = null) {
  const first = step.turns[0];
  const turns = kept ? step.turns.filter((t) => kept.has(t)) : step.turns;
  const later = turns.filter((t) => t !== first);
  const tools = turns.flatMap((t) => t.tools);
  // A write that failed wrote nothing
  const writes = tools.filter((t) => (t.kind === 'write' || t.kind === 'edit') && !t.isError);
  const editsByFile = new Map();
  const lastWrite = new Map();
  for (const tool of writes) {
    for (const target of tool.targets) {
      if (tool.removed?.has(target)) continue;
      editsByFile.set(target, (editsByFile.get(target) || 0) + 1);
      if (tool.time !== null) lastWrite.set(target, Math.max(lastWrite.get(target) || 0, tool.time));
    }
  }
  const repeatEdits = [...editsByFile.values()].reduce((n, c) => n + Math.max(0, c - 1), 0);
  const corrections = later.filter((t) => t.isCorrection).length;
  const interrupts = turns.filter((t) => t.interrupted).length;
  const toolErrors = tools.filter((t) => t.isError).length;
  // What became of each file is worked out for the whole session (analyzeSessionFlow)
  const files = [...editsByFile.keys()].map((p) => ({ path: p, edits: editsByFile.get(p), lastWrite: lastWrite.has(p) ? lastWrite.get(p) : null, status: 'unknown' }));
  const times = turns.map((t) => t.time).concat(tools.map((t) => t.time)).filter((t) => t !== null);

  // Words that came only after the step's first prompt: what had to be said again or added
  const firstWords = contentWords(first.text);
  const added = new Map();
  for (const turn of later) {
    for (const [key, shown] of contentWords(turn.text)) {
      if (!firstWords.has(key) && !added.has(key)) added.set(key, shown);
    }
  }

  return {
    index,
    numbers: {
      prompts: turns.length,
      corrections,
      interrupts,
      toolCalls: tools.length,
      toolErrors,
      shellCalls: tools.filter((t) => t.kind === 'shell').length,
      filesWritten: files.length,
      repeatEdits,
      startedAt: times.length ? Math.min(...times) : null,
      endedAt: times.length ? Math.max(...times) : null,
      // Where it was hard going: prompts beyond the first, corrections and interruptions come
      // first; failed tool calls and files written over and over only among those alike in that
      stuckScore: later.length + corrections * 2 + interrupts * 2 + Math.min(0.999, (toolErrors + repeatEdits) / 1000)
    },
    files,
    display: {
      firstPrompt: promptExcerpt(first.text, EXCERPT_CHARS),
      correctionPrompts: later.filter((t) => t.isCorrection).map((t) => promptExcerpt(t.text, 160)).slice(0, 5),
      addedWords: [...added.values()].slice(0, 20),
      addedWordKeys: [...added.keys()].slice(0, 20)
    }
  };
}

/**
 * The flow of one session. `fileOutcome` can be replaced in tests; it reads only the files the
 * session's write tool calls named (lstat), like the scan does.
 */
export function analyzeSessionFlow(transcriptPath, { sessionId = null, sessionKey = null, history = null, missingFolders = [], platformServices = null, fileOutcome = fileStatus, from = null, to = null, sessionEnd = null, records = null, transform = null, cwd = null, withLinks = false, textOf = null, notesOf = null, seenRecords = null } = {}) {
  const read = readTurns(transcriptPath, { sessionId, homeDir: platformServices ? platformServices.homeDir : null, records, transform, cwd, withLinks, textOf, notesOf, seenRecords });
  const grouped = groupSteps(read.turns);
  // For the network also by the files commands changed, which the app lists itself
  const workOf = new Map();
  if (withLinks) {
    const byCommand = new Map();
    for (const l of read.links) if (l.kind === 'changed' && l.how === 'command') byCommand.set(read.turns[l.turn], (byCommand.get(read.turns[l.turn]) || new Set()).add(l.path));
    groupSteps(read.turns, byCommand).forEach((s, i) => s.turns.forEach((t) => workOf.set(t, i)));
  }
  const inPeriod = (e) => e.time === null || e.time === undefined || ((from === null || e.time >= from) && (to === null || e.time <= to));
  const whole = grouped.map((s, i) => summarizeStep(s, i));
  // The network cuts by itself: a prompt is asked for there by its place in the whole session
  const part = !withLinks && (from !== null || to !== null) ? inPeriodOf(read, (time) => inPeriod({ time })) : null;
  const shown = part || read;
  const steps = part ? grouped.map((s, i) => (s.turns.some((t) => part.kept.has(t)) ? summarizeStep(s, i, part.kept) : null)).filter(Boolean) : whole;
  const changes = changesOf(read.turns);
  // Each file once for the session: what became of it after the session's last write, also when
  // that came after the period. Without a time the session's end stands in; without either it
  // is not known whether the file is as it was left
  const lastWrites = new Map();
  for (const st of whole) for (const f of st.files) if (!lastWrites.has(f.path) || (f.lastWrite ?? -Infinity) > (lastWrites.get(f.path) ?? -Infinity)) lastWrites.set(f.path, f.lastWrite);
  const inSteps = new Set(steps.flatMap((st) => st.files.map((f) => f.path)));
  const files = [...lastWrites].filter(([p]) => inSteps.has(p)).map(([p, lastWrite]) => {
    const when = lastWrite ?? sessionEnd;
    const status = fileOutcome(p, when, platformServices, { history, sessionKey, missingFolders });
    return { path: p, lastWrite, status: when === null && status === 'kept' ? 'unknown' : status };
  });
  const statusOf = new Map(files.map((f) => [f.path, f.status]));
  // In a request, a file a later request of the same session wrote again was reworked
  const lastStep = new Map();
  for (const st of whole) for (const f of st.files) lastStep.set(f.path, st.index);
  steps.forEach((st) => {
    for (const f of st.files) {
      f.status = lastStep.get(f.path) > st.index ? 'reworked' : statusOf.get(f.path);
    }
    const outcome = countOutcomes(st.files);
    st.numbers.filesKept = outcome.filesKept;
  });
  const sum = (key) => steps.reduce((n, s) => n + s.numbers[key], 0);
  // Writes and skill and document events count in the period they happened in
  const writes = read.writes.filter(inPeriod);
  const events = read.events.filter(inPeriod);
  const written = summarizeWrites(writes);
  let stuck = null;
  steps.forEach((s, i) => {
    if (s.numbers.stuckScore > 0 && (stuck === null || s.numbers.stuckScore > steps[stuck].numbers.stuckScore)) stuck = i;
  });
  return {
    numbers: {
      promptCount: shown.turns.length,
      stepCount: steps.length,
      corrections: sum('corrections'),
      interrupts: sum('interrupts'),
      toolCalls: shown.toolCalls,
      toolErrors: sum('toolErrors'),
      ...countOutcomes(files),
      repeatEdits: sum('repeatEdits'),
      startedAt: read.startedAt,
      endedAt: read.endedAt,
      activeMs: shown.activeMs,
      tokens: shown.tokens,
      subagentTokens: shown.subagentTokens,
      agentSession: read.agentSession,
      context: contextNumbers(shown),
      models: shown.models,
      stuckStepIndex: stuck,
      commandsOnly: promptsWithCommandsOnly(shown.turns),
      skills: summarizeSkills(events, read.skillPaths),
      docs: summarizeDocs(events, writes)
    },
    written: written.files,
    // Each file the session wrote, once, with what became of it
    files,
    display: { headings: written.headings },
    steps,
    // One row per change, for the results (work-results.js)
    changes,
    listsChangesFrom: read.listsChangesFrom,
    // For the network of prompts and files (prompt-network.js), only when asked for; the text
    // is for display only and numbersOnly() leaves it out
    // The first prompt of a chat has nothing before it to correct, whatever its words
    ...(withLinks ? { prompts: read.turns.map((t, i) => ({ time: t.time, text: t.text, work: workOf.get(t), correction: i > 0 && Boolean(t.isCorrection), interrupted: Boolean(t.interrupted), context: t.context || null, compactions: t.compactions || 0, afterCompaction: Boolean(t.afterCompaction), ...(t.during ? { during: true } : {}) })), links: read.links, gitPlaced: read.gitPlaced, calls: read.calls, skillUses: read.skillUses } : {}),
    ...(notesOf !== null ? { notes: read.notes } : {})
  };
}

const medianOf = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const wholeMedian = (list) => (list.length ? Math.round(medianOf(list)) : null);

/**
 * How full a session's context was, or null when its records do not say. `sizes` has one number
 * per prompt: the tokens the model had in front of it when it began to answer (where the app only
 * records the end of a reply, then); `shares` the same as a part of the limit, where recorded.
 */
function contextNumbers(read) {
  const told = read.turns.filter((t) => t.context);
  if (!told.length && !read.compactions.length) return null;
  const sizeOf = (c) => c.first ?? c.last;
  return {
    sizes: told.map((t) => sizeOf(t.context)),
    shares: told.filter((t) => t.context.limit).map((t) => sizeOf(t.context) / t.context.limit),
    peak: told.reduce((n, t) => Math.max(n, t.context.peak), 0) || null,
    atEnd: told.some((t) => t.context.first === null),
    compactions: read.compactions.length,
    asked: read.compactions.filter((c) => c.trigger === 'manual').length,
    compactedAt: read.compactions.map((c) => c.before).filter(Boolean)
  };
}

const CONTEXT_STEPS = [50e3, 100e3, 200e3, 400e3, 700e3];

/** The same over several sessions, with the prompts in columns by the size of the context. */
function contextOver(flows) {
  const told = flows.map((f) => f.numbers.context).filter(Boolean);
  if (!told.length) return null;
  const sizes = told.flatMap((c) => c.sizes);
  const shares = told.flatMap((c) => c.shares);
  const columns = [...CONTEXT_STEPS, Infinity].map((to, i) => ({ from: i ? CONTEXT_STEPS[i - 1] : 0, to: to === Infinity ? null : to, prompts: 0 }));
  for (const n of sizes) columns[CONTEXT_STEPS.filter((s) => n >= s).length].prompts += 1;
  while (columns.length && !columns.at(-1).prompts) columns.pop();
  return {
    prompts: sizes.length,
    typical: wholeMedian(sizes),
    peak: told.reduce((n, c) => Math.max(n, c.peak || 0), 0) || null,
    // Only when every one of these prompts has a limit recorded
    typicalShare: shares.length && shares.length === sizes.length ? medianOf(shares) : null,
    atEnd: told.some((c) => c.atEnd),
    columns,
    compactions: told.reduce((n, c) => n + c.compactions, 0),
    asked: told.reduce((n, c) => n + c.asked, 0),
    sessionsCompacted: told.filter((c) => c.compactions).length,
    compactedAt: wholeMedian(told.flatMap((c) => c.compactedAt))
  };
}

const SKILL_VIAS = ['tool', 'typed', 'read', 'shell'];
const DOC_VIAS = ['loaded', 'read', 'shell', 'written'];

/** A session's skills: uses by how they started, where the app loaded each from, and how often its file was only read. */
function summarizeSkills(events, skillPaths) {
  const byName = new Map();
  for (const e of events) {
    if (e.kind !== 'skill') continue;
    let s = byName.get(e.name);
    if (!s) {
      s = { name: e.name, calls: 0, via: Object.fromEntries(SKILL_VIAS.map((v) => [v, 0])), subagent: 0, looked: 0, where: skillPaths[e.name] || null };
      byName.set(e.name, s);
    }
    if (e.looked) s.looked += 1;
    else {
      s.calls += 1;
      s.via[e.via] += 1;
      if (e.subagent) s.subagent += 1;
    }
    if (!s.where && e.where) s.where = e.where;
  }
  return [...byName.values()];
}

/** A session's Markdown files: whether the app loaded it, how often it was read and written. */
function summarizeDocs(events, writes) {
  const byPath = new Map();
  const doc = (p) => {
    let d = byPath.get(p);
    if (!d) {
      d = { path: p, kind: markdownKindOf(p), loaded: 0, read: 0, shell: 0, written: 0, subagent: 0 };
      byPath.set(p, d);
    }
    return d;
  };
  for (const e of events) {
    if (e.kind !== 'doc') continue;
    const d = doc(e.path);
    d[e.via] += 1;
    if (e.subagent) d.subagent += 1;
  }
  for (const w of writes) {
    if (!w.markdown) continue;
    const d = doc(w.path);
    d.written += 1;
    if (w.subagent) d.subagent += 1;
  }
  return [...byPath.values()];
}

/**
 * What a session's write and edit tool calls wrote, per file: its language, how often it was
 * written, the lines written and, for Markdown, its kind and the count of each element. Heading
 * text is kept apart (display-only).
 */
function summarizeWrites(writes) {
  const byPath = new Map();
  const headingsByPath = new Map();
  for (const w of writes) {
    let f = byPath.get(w.path);
    if (!f) {
      f = { path: w.path, language: w.language, writes: 0, lines: 0 };
      byPath.set(w.path, f);
    }
    f.writes += 1;
    f.lines += w.lines;
    if (w.markdown) {
      f.markdownKind = w.markdown.kind;
      f.markdown = f.markdown || {};
      for (const [k, n] of Object.entries(w.markdown.counts)) f.markdown[k] = (f.markdown[k] || 0) + n;
    }
    if (w.headings && w.headings.length) {
      // A file written again repeats its headings: each heading counts once per file
      const set = headingsByPath.get(w.path) || new Map();
      for (const h of w.headings) if (!set.has(fold(h))) set.set(fold(h), h);
      headingsByPath.set(w.path, set);
    }
  }
  const headings = [...headingsByPath.values()].flatMap((m) => [...m.values()]);
  return { files: [...byPath.values()], headings };
}

/** The parts of a flow that may be kept: numbers and paths, no prompt text or words. */
export function numbersOnly(flow) {
  return {
    numbers: flow.numbers,
    written: flow.written,
    files: flow.files,
    steps: flow.steps.map((s) => ({ index: s.index, numbers: s.numbers, files: s.files })),
    changes: flow.changes.map(({ display: _shown, ...row }) => row)
  };
}

/**
 * Wrapped for a set of sessions: totals, each session's flow, the hardest steps across them
 * and the words most often added after a first prompt. Reads one transcript at a time and
 * yields between them, so it can be cancelled.
 *
 * @param {Array<{id:string, externalSessionId?:string, sourcePath:string, title?:string, workspaceId?:string}>} sessions
 */
/** Records without times: the session's own dates stand in, for the period. */
function withSessionDates(flow, session) {
  const started = Date.parse(session.startedAt || '');
  const ended = Date.parse(session.endedAt || '');
  if (flow.numbers.startedAt === null && Number.isFinite(started)) flow.numbers.startedAt = started;
  if (flow.numbers.endedAt === null && Number.isFinite(ended)) flow.numbers.endedAt = ended;
}

export async function buildWrapped(sessions, { platformServices = null, signal = null, from = null, to = null, fileOutcome, history = null, missingFolders = [], withLinks = false, textOf = null, notesOf = null } = {}) {
  const withNotes = notesOf !== null;
  const flows = [];
  let agentSessions = 0;
  // The network counts a copied prompt once by itself (copied-prompts.js): a prompt is asked for
  // there by its place in its chat, which has to stay
  const seenRecords = withLinks ? null : new Set();
  // Cursor's chats share one database: opened read-only once, closed at the end
  const cursorStores = new Map();
  const cursorStore = (dbPath) => {
    if (!cursorStores.has(dbPath)) cursorStores.set(dbPath, openCursorStore(dbPath));
    return cursorStores.get(dbPath);
  };
  try {
    for (const session of sessions) {
      if (signal?.aborted) throw new Error('WRAPPED_CANCELLED');
      if (!session) continue;
      const sessionId = session.externalSessionId || null;
      const ended = Date.parse(session.endedAt || '');
      const common = { sessionId, sessionEnd: Number.isFinite(ended) ? ended : null, sessionKey: session.id, history, missingFolders, platformServices, from, to, withLinks, textOf, notesOf, seenRecords, ...(fileOutcome ? { fileOutcome } : {}) };
      let flow = null;
      if (session.cursor && session.cursor.dbPath && sessionId) {
        // A Cursor chat: from its database, else from its agent transcript
        const store = cursorStore(session.cursor.dbPath);
        if (store) {
          try {
            flow = analyzeSessionFlow(session.sourcePath, { ...common, records: store.records(String(sessionId), { cwd: session.cursor.cwd || null, withNotes }) });
          } catch {
            // A chat the database could not give (locked or changed) is left to the transcript
            flow = null;
          }
          if (flow && flow.numbers.promptCount === 0) flow = null;
        }
      }
      if (!flow && typeof session.readRecords === 'function') {
        // A session of an application without an adapter (record-formats.js)
        const records = session.readRecords({ withNotes });
        if (records) {
          flow = analyzeSessionFlow(session.sourcePath, { ...common, records });
          withSessionDates(flow, session);
        }
      }
      const transcript = session.readRecords ? null : session.cursor ? session.cursor.transcriptPath || null : session.sourcePath;
      if (!flow && transcript && ROLLOUT_FILE.test(transcript)) {
        const cursorTranscript = Boolean(session.cursor) || isCursorAgentTranscript(transcript);
        flow = analyzeSessionFlow(transcript, {
          ...common,
          ...(cursorTranscript
            ? { transform: (r) => cursorTranscriptRecord(r, { sessionId: sessionId || rolloutStem(transcript), withNotes }), cwd: session.cursor ? session.cursor.cwd || null : null }
            : {})
        });
        // Cursor's transcripts have no times: the session's own dates stand in, for the period
        if (cursorTranscript) withSessionDates(flow, session);
      }
      if (!flow) continue;
      if (from !== null && flow.numbers.endedAt !== null && flow.numbers.endedAt < from) continue;
      if (to !== null && flow.numbers.startedAt !== null && flow.numbers.startedAt > to) continue;
      // An agent's own session has no prompt of the person: it is only told that it is there
      if (flow.numbers.agentSession) agentSessions += 1;
      if (flow.numbers.promptCount === 0) continue;
      flows.push({ sessionId: session.id, title: session.title || null, workspaceId: session.workspaceId || null, ...(session.fromPromptHistory ? { fromPromptHistory: true } : {}), ...flow });
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    for (const store of cursorStores.values()) store?.close();
  }

  const total = (key) => flows.reduce((n, f) => n + (Number(f.numbers[key]) || 0), 0);
  const tokens = noTokens();
  const subagentTokens = noTokens();
  const models = {};
  for (const f of flows) {
    for (const k of Object.keys(tokens)) {
      tokens[k] += f.numbers.tokens[k] || 0;
      subagentTokens[k] += f.numbers.subagentTokens[k] || 0;
    }
    for (const [m, n] of Object.entries(f.numbers.models)) models[m] = (models[m] || 0) + n;
  }
  const stepCount = total('stepCount');
  // Files across sessions: each once, as the last session that wrote it left it; and those
  // more than one session wrote (the scan's recorded writes, else these sessions')
  const { outcomes: fileOutcomes, writers } = filesOver(flows);
  const filesInManySessions = [...writers].filter(([p, set]) => {
    const all = history ? new Set([...set, ...history.sessionsWriting(p)]) : set;
    return all.size > 1;
  }).length;

  const addedCounts = new Map();
  for (const f of flows) {
    for (const s of f.steps) {
      s.display.addedWordKeys.forEach((key, i) => {
        const entry = addedCounts.get(key) || { word: s.display.addedWords[i], steps: 0 };
        entry.steps += 1;
        addedCounts.set(key, entry);
      });
    }
  }
  // Languages, Markdown and skills, from what the write and edit tool calls carried
  const languages = new Map();
  const markdownKinds = new Map();
  const markdownElements = {};
  for (const f of flows) {
    for (const file of f.written) {
      const lang = languages.get(file.language) || { language: file.language, files: new Set(), writes: 0, lines: 0 };
      lang.files.add(file.path);
      lang.writes += file.writes;
      lang.lines += file.lines;
      languages.set(file.language, lang);
      if (file.markdownKind) {
        const kind = markdownKinds.get(file.markdownKind) || { kind: file.markdownKind, files: new Set(), writes: 0, lines: 0 };
        kind.files.add(file.path);
        kind.writes += file.writes;
        kind.lines += file.lines;
        markdownKinds.set(file.markdownKind, kind);
        for (const [k, n] of Object.entries(file.markdown || {})) markdownElements[k] = (markdownElements[k] || 0) + n;
      }
    }
  }
  const counted = (entries) =>
    [...entries.values()].map((e) => ({ ...e, files: e.files.size })).sort((a, b) => b.lines - a.lines || b.files - a.files);
  // Skills: uses, the sessions that used each, and how they were started
  const skills = new Map();
  for (const f of flows) {
    for (const s of f.numbers.skills || []) {
      const e = skills.get(s.name) || { name: s.name, calls: 0, sessions: 0, via: Object.fromEntries(SKILL_VIAS.map((v) => [v, 0])), subagent: 0, looked: 0, where: null, places: [] };
      e.calls += s.calls;
      e.looked += s.looked || 0;
      if (s.calls) {
        e.sessions += 1;
        const place = e.places.find((x) => x.workspaceId === f.workspaceId) || e.places[e.places.push({ workspaceId: f.workspaceId, calls: 0 }) - 1];
        place.calls += s.calls;
      }
      for (const v of SKILL_VIAS) e.via[v] += s.via[v] || 0;
      e.subagent += s.subagent || 0;
      if (!e.where && s.where) e.where = s.where;
      skills.set(s.name, e);
    }
  }
  // Markdown files the app loaded, read or wrote: per file, the sessions for each, and how
  // many (session, file) pairs each way counts
  const docs = new Map();
  const docsByHow = Object.fromEntries(DOC_VIAS.map((v) => [v, 0]));
  for (const f of flows) {
    for (const d of f.numbers.docs || []) {
      const e = docs.get(d.path) || { path: d.path, kind: d.kind, sessions: 0, loaded: 0, read: 0, shell: 0, written: 0, reads: 0, writes: 0 };
      e.sessions += 1;
      for (const v of DOC_VIAS) {
        if (d[v] > 0) {
          e[v] += 1;
          docsByHow[v] += 1;
        }
      }
      e.reads += d.read + d.shell;
      e.writes += d.written;
      docs.set(d.path, e);
    }
  }
  const headingCounts = new Map();
  for (const f of flows) {
    for (const h of f.display.headings) {
      const key = fold(h);
      const entry = headingCounts.get(key) || { text: h, files: 0 };
      entry.files += 1;
      headingCounts.set(key, entry);
    }
  }

  const hardestSteps = flows
    .flatMap((f) => f.steps.map((s) => ({ sessionId: f.sessionId, title: f.title, step: s })))
    .filter((x) => x.step.numbers.stuckScore > 0)
    .sort((a, b) => b.step.numbers.stuckScore - a.step.numbers.stuckScore);

  return {
    numbers: {
      sessionCount: flows.length,
      promptCount: total('promptCount'),
      stepCount,
      promptsPerStep: stepCount ? total('promptCount') / stepCount : 0,
      stepsWithCorrections: flows.reduce((n, f) => n + f.steps.filter((s) => s.numbers.corrections > 0).length, 0),
      corrections: total('corrections'),
      interrupts: total('interrupts'),
      toolCalls: total('toolCalls'),
      toolErrors: total('toolErrors'),
      ...fileOutcomes,
      filesInManySessions,
      activeMs: total('activeMs'),
      tokens,
      subagentTokens,
      agentSessions,
      context: contextOver(flows),
      models,
      languages: counted(languages),
      markdown: { kinds: counted(markdownKinds), elements: markdownElements },
      skills: [...skills.values()].sort((a, b) => b.calls - a.calls || b.sessions - a.sessions || a.name.localeCompare(b.name)),
      docs: {
        files: [...docs.values()].sort((a, b) => b.sessions - a.sessions || b.reads + b.writes - (a.reads + a.writes) || a.path.localeCompare(b.path)),
        byHow: docsByHow
      }
    },
    sessions: flows,
    hardestSteps,
    display: {
      addedWords: [...addedCounts.values()].sort((a, b) => b.steps - a.steps).slice(0, 25),
      markdownHeadings: [...headingCounts.values()].sort((a, b) => b.files - a.files || a.text.localeCompare(b.text)).slice(0, 30)
    }
  };
}
