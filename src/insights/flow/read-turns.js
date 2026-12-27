/**
 * One session record read into turns: each prompt with the tool calls that followed it. The parts
 * of the reading stand beside it: tokens and context (token-use.js), skills and Markdown files
 * (used-files.js), Codex's lines (codex-records.js) and, for the network, the files each prompt
 * looked at and changed (file-links.js), its calls in order (call-path.js), which prompt a record
 * belongs to (prompt-places.js) and the notes of the opened one (ai-notes-of-prompt.js).
 */
import path from 'node:path';
import { linuxPathMapper } from '../../platform/wsl.js';
import { codexNotes, isCodexInterruption } from '../../provenance/codex-rollout.js';
import { recordLines } from '../../provenance/record-lines.js';
import { queuedTextOfRecord, userTextOfRecord } from '../../provenance/session-prompt.js';
import { isPowerShellTool, shellMovesVersions } from '../../provenance/shell-outputs.js';
import { notesIn } from '../../adapters/ai-notes.js';
import { skillOfToolCall, writtenContentOf } from '../written-content.js';
import { PromptNotes } from './ai-notes-of-prompt.js';
import { CallPath } from './call-path.js';
import { CodexRecords } from './codex-records.js';
import { FileLinks } from './file-links.js';
import { PromptPlaces } from './prompt-places.js';
import { hasPicture, INTERRUPT_TEXT, subagentFiles, timeOf, typedCommandOf } from './records.js';
import { ContextUse, contextOfUsage, tokensOfUsage, TokenUse } from './token-use.js';
import { changesFiles, helperOf, removedBy, resolveTarget, targetsOf, toolKind } from './tool-calls.js';
import { UsedFiles } from './used-files.js';

/** A line longer than this is a tool's output or pasted data: only its error flag is read. */
const MAX_PARSED_LINE = 4 * 1024 * 1024;
/** Gaps longer than this between two records are not counted as active time. */
const ACTIVE_GAP_MS = 5 * 60 * 1000;

class Reading {
  turns = [];
  /** The prompt the last record stands after; and the one the record at hand belongs to. */
  current = null;
  at = null;
  /** The order things stand in the record, for those of the same moment. */
  order = 0;
  agentId = null;
  toolById = new Map();
  toolCalls = 0;
  times = [];
  writes = [];
  /** Since when the app lists the files its commands changed: earlier ones are not known. */
  listsChangesFrom = null;
  /** A typed slash command, until the app shows that it ran a skill. */
  pendingCommand = null;
  #failedCalls = new Set();

  constructor(transcriptPath, { homeDir, cwd, keepsParts, withLinks, textOf, notesOf }) {
    // A transcript written inside WSL names Linux paths: read as the Windows paths that reach the
    // same files (wsl.js). Its commands are not read for files (the parser reads Windows paths)
    this.fromLinux = typeof transcriptPath === 'string' ? linuxPathMapper(transcriptPath) : null;
    this.local = this.fromLinux || ((p) => p);
    this.cwd = typeof cwd === 'string' ? this.local(cwd) : null;
    // Records turned into this shape from another app's keep a prompt's text only
    Object.assign(this, { homeDir, keepsParts, withLinks, textOf, notesOf });
    this.tokens = new TokenUse();
    this.context = new ContextUse();
    this.used = new UsedFiles(this);
    this.codex = new CodexRecords(this);
    this.notes = new PromptNotes(this);
    this.prompts = new PromptPlaces(this);
    this.path = new CallPath(this);
    this.links = withLinks ? new FileLinks(this) : null;
  }

  nextOrder() {
    this.order += 1;
    return this.order;
  }

  /** The full path of a file a record names. */
  pathOf(p) {
    return typeof p === 'string' ? resolveTarget(this.local(p), this.cwd) : null;
  }

  /* ---------- prompts ---------- */

  startTurn({ text, time, picture = null, ...more }) {
    this.current = { text, time, tools: [], interrupted: false, picture, outputTokens: 0, model: null, ...more, afterCompaction: this.context.startPrompt() };
    this.turns.push(this.current);
  }

  compacted(time, trigger, before) {
    if (!this.context.addCompaction(time, trigger, before)) return;
    if (this.notes.isOpened(this.current)) this.notes.addSummary(time);
    if (this.current && trigger === 'auto') this.current.compactions = (this.current.compactions || 0) + 1;
  }

  /**
   * A typed slash command is a prompt once the app shows it ran a skill: the skill's body follows
   * as a meta record (never read), or the name is one of the app's skills.
   */
  #readCommand(record, time) {
    if (this.pendingCommand) {
      const { message } = record;
      if (record.isMeta && message?.role === 'user' && !record.sourceToolUseID) this.#confirmCommand();
      else if (record.type === 'user' || record.type === 'assistant' || record.payload) this.pendingCommand = null;
    }
    const command = typedCommandOf(record);
    if (!command) return;
    this.pendingCommand = { ...command, time, promptId: typeof record.promptId === 'string' ? record.promptId : null };
    if (this.used.listed.has(command.name)) this.#confirmCommand();
  }

  #confirmCommand() {
    const { name, args, time, promptId } = this.pendingCommand;
    this.pendingCommand = null;
    this.startTurn({ text: `/${name}${args ? ` ${args}` : ''}`, time, picture: false });
    this.prompts.name(promptId, this.current);
    this.used.addSkill(name, 'typed', time);
  }

  /** The user's prompt, or an interruption. */
  #readPrompt(record, time) {
    const { payload } = record;
    this.codex.noteState(record);
    const text = this.codex.child ? '' : userTextOfRecord(record);
    const stopped = (payload && isCodexInterruption(payload)) || INTERRUPT_TEXT.test(text);
    if (stopped && this.current) this.current.interrupted = true;
    if (text && payload) this.codex.closeScripts();
    if (text && !INTERRUPT_TEXT.test(text)) {
      if (payload) this.#startCodexPrompt(payload, text, time);
      else this.startTurn({ text, time, picture: this.keepsParts ? hasPicture(record.message || record) : null });
    }
    // Typed while the AI was at work: its own prompt from where the AI got it. What the AI does
    // from there on can still be for the earlier one, which the record does not tell
    const queued = this.withLinks && this.keepsParts ? queuedTextOfRecord(record) : '';
    if (queued) this.startTurn({ text: queued, time, picture: hasPicture({ content: record.attachment.prompt }), ...(this.current ? { during: true } : {}) });
  }

  #startCodexPrompt(payload, text, time) {
    const last = this.current;
    const picture = this.keepsParts ? hasPicture(payload) : null;
    // Codex writes one prompt twice, as a message and as an event: counted once
    if (last?.codexKind && last.codexKind !== payload.type && last.text === text && last.tools.length === 0) {
      if (picture) last.picture = true;
      return;
    }
    this.startTurn({ text, time, picture, codexKind: payload.type, model: this.codex.model, ...(this.codex.startPrompt() ? { during: true } : {}) });
  }

  /* ---------- tool calls ---------- */

  /** Commands are read as Windows or Unix ones only where the app itself runs. */
  canReadCommand(command) {
    return !this.fromLinux && typeof command?.script === 'string';
  }

  /** The folder a command was run in. */
  folderOf({ workdir }) {
    if (!workdir) return this.cwd;
    if (path.isAbsolute(workdir)) return workdir;
    return this.cwd ? path.resolve(this.cwd, workdir) : this.cwd;
  }

  /** A call's command with the shell it is for; other apps' records carry the name `Bash` for any shell. */
  #commandOf(name, input) {
    if (typeof input?.command !== 'string') return null;
    const shell = this.keepsParts || name === 'PowerShell' ? name : 'shell';
    return { script: input.command, workdir: typeof input.workdir === 'string' ? input.workdir : null, powershell: isPowerShellTool(shell) };
  }

  /**
   * `shell`: the command of a Codex call. `until`: the change was made between `time` and then.
   * `places`: where in the file, when the record says so with the call. `endTold`: whether the
   * record says how the command of the call ended.
   */
  addTool({ name, input, id, time, subagent = false, shell = null, until = null, places = null, endTold = true }) {
    const kind = toolKind(name);
    const targets = kind === 'shell' ? [] : targetsOf(input, this.cwd, this.local);
    const command = kind === 'shell' ? shell || this.#commandOf(name, input) : null;
    const skill = skillOfToolCall(name, input);
    const helper = skill ? 'skill' : helperOf(name);
    const tool = { kind, targets, isError: false, time, ...(helper ? { helper } : {}) };

    if (changesFiles(kind)) this.#addWrites(name, input, id, tool, subagent);
    if (kind === 'read') for (const t of targets) this.used.addRead(t, 'read', time, subagent, id);
    this.used.addCommand(command, time, subagent);
    if (skill) this.used.addSkill(skill, 'tool', time, { subagent, call: id });
    if (this.links) {
      const call = { name, kind, helper, input, id, targets, time, subagent, turn: this.at, command, codex: Boolean(shell), until, places, endTold };
      this.path.add(call);
      this.prompts.addCall(id, this.at);
      this.links.addCall(call);
    }
    if (subagent) return;
    if (kind === 'shell' && this.keepsParts) tool.moves = shellMovesVersions(command?.script, { powershell: command?.powershell });
    this.toolCalls += 1;
    if (id) this.toolById.set(id, tool);
    if (this.current) this.current.tools.push(tool);
  }

  #addWrites(name, input, id, tool, subagent) {
    const removed = removedBy(input, this.cwd, this.local);
    if (removed) tool.removed = removed;
    // Counted from the text the call carries, in memory; only numbers and headings leave here
    for (const w of writtenContentOf(name, input, tool.targets)) this.writes.push({ ...w, time: tool.time, subagent, ...(id ? { call: id } : {}) });
  }

  fail(id) {
    const tool = this.toolById.get(id);
    if (tool) tool.isError = true;
  }

  /** A call that failed, or that the user refused, wrote, read and started nothing. */
  hasFailed(id) {
    return Boolean(id && (this.#failedCalls.has(id) || this.toolById.get(id)?.isError));
  }

  /** Files a command changed, for Wrapped's results: paths only, and not what Git put in place. */
  #addCommandChanges(tool, result, time) {
    const files = result?.bashEditDiff?.changedFiles;
    if (!this.keepsParts || !Array.isArray(files)) return;
    if (time !== null && (this.listsChangesFrom === null || time < this.listsChangesFrom)) this.listsChangesFrom = time;
    if (tool.moves) return;
    tool.changed = files.map((p) => this.pathOf(p)).filter(Boolean);
    tool.changedAt = time ?? tool.time;
  }

  /* ---------- records ---------- */

  handle(record, subagent) {
    if (typeof record.cwd === 'string') this.cwd = this.local(record.cwd);
    const { message, payload } = record;
    // A finished command names its own folder too, which is not where the session is
    if (['session_meta', 'turn_context'].includes(record.type) && typeof payload?.cwd === 'string') this.cwd = this.local(payload.cwd);
    const time = timeOf(record);
    this.used.hasSkillTool = this.keepsParts && Boolean(message) && !payload;
    this.used.addAttachment(record.attachment, time, subagent);

    if (!subagent) {
      if (time !== null) this.times.push(time);
      this.#readCommand(record, time);
      this.#readPrompt(record, time);
    }
    this.agentId = subagent && typeof record.agentId === 'string' ? record.agentId : null;
    if (this.withLinks) this.at = this.prompts.of(record, time, subagent);

    const notes = this.#notesOf(record, subagent);
    if (payload && notes) for (const n of codexNotes(payload)) this.notes.add(n, time, true);
    if (message) this.#readMessage(record, time, subagent, notes && record.type === 'assistant');
    if (subagent) return;
    if (record.type === 'system' && record.subtype === 'compact_boundary') {
      const c = record.compactMetadata || {};
      this.compacted(time, c.trigger === 'auto' || c.trigger === 'manual' ? c.trigger : null, Number(c.preTokens) || null);
    }
    this.codex.read(record, time);
  }

  /** Whether the AI's words in a record are asked for. A reply the app made up itself (an error, an empty one) is not the AI's. */
  #notesOf(record, subagent) {
    return this.withLinks && !subagent && !this.codex.child && this.notes.isOpened(this.at) && record.isApiErrorMessage !== true && record.message?.model !== '<synthetic>';
  }

  /** Claude Code: tool calls and token use on assistant records, results on user records. */
  #readMessage(record, time, subagent, withNotes) {
    const { message } = record;
    const blocks = Array.isArray(message.content) ? message.content.filter((b) => b && typeof b === 'object') : [];
    if (withNotes && typeof message.content === 'string') for (const n of notesIn(message.content)) this.notes.add(n, time);
    for (const block of blocks) {
      if (block.type === 'tool_use') this.#readCall(block, time, subagent);
      else if (withNotes) for (const n of notesIn([block])) this.notes.add(n, time);
      if (block.type === 'tool_result' && block.tool_use_id) this.#readResult(block, record.toolUseResult, time, subagent);
    }
    this.#readUsage(record, time, subagent);
    // Another app's records that say how full the context was after the reply
    if (message.context && !subagent) this.context.addSize(this.current, message.context.tokens, { limit: message.context.limit, atEnd: true });
  }

  #readCall(block, time, subagent) {
    // Some apps date the whole reply by its request; the call's own time is told apart then
    const own = timeOf({ timestamp: block.time });
    if (own !== null) this.times.push(own);
    this.addTool({
      name: block.name,
      input: block.input,
      id: block.id,
      time: own ?? time,
      subagent,
      until: timeOf({ timestamp: block.until }),
      places: Array.isArray(block.places) ? block.places : null,
      // Another app's record often says only that the call worked, which a command that failed can also do
      endTold: this.keepsParts || block.ended === true
    });
  }

  #readResult(block, result, time, subagent) {
    const id = block.tool_use_id;
    if (block.is_error === true) this.#failedCalls.add(id);
    if (this.links) {
      this.links.addCommandResult(result, id, time, subagent);
      this.links.addEditResult(result, id, time);
      if (typeof result?.agentId === 'string') {
        this.path.startedAgent(id, result.agentId);
        this.prompts.startedAgent(id, result.agentId);
      }
    }
    const tool = subagent ? null : this.toolById.get(id);
    if (!tool) return;
    if (block.is_error === true) tool.isError = true;
    if (tool.kind === 'shell') this.#addCommandChanges(tool, result, time);
  }

  #readUsage(record, time, subagent) {
    const { usage, id, model: named } = record.message;
    if (!usage || typeof usage !== 'object' || !this.tokens.isNewReply(id || record.requestId)) return;
    const used = tokensOfUsage(usage);
    const model = !subagent && typeof named === 'string' && !named.startsWith('<') ? named : null;
    this.tokens.addReply(time, used, { subagent, model });
    if (subagent) return;
    if (this.current) {
      this.current.outputTokens += used.output;
      this.current.model ||= model;
    }
    if (this.keepsParts) this.context.addSize(this.current, contextOfUsage(usage));
  }

  /* ---------- the result ---------- */

  told() {
    const failed = (id) => this.hasFailed(id);
    const writes = this.writes.filter((w) => !failed(w.call)).map(({ call: _call, ...w }) => w);
    const events = this.used.told((id) => !failed(id), new Set(writes.map((w) => w.path)));
    const places = new Map(this.turns.map((t, i) => [t, i]));
    const indexOf = (turn) => places.get(turn);
    this.times.sort((a, b) => a - b);
    return {
      turns: this.turns,
      ...(this.links ? this.links.told(failed, indexOf) : { links: [], gitPlaced: [] }),
      calls: this.path.told(failed, indexOf),
      notes: this.notes.list,
      // Each skill used, with the prompt it was used for
      skillUses: this.withLinks ? events.filter((e) => e.kind === 'skill' && e.turn).map(({ kind: _kind, where: _where, turn, ...e }) => ({ ...e, turn: indexOf(turn) })) : [],
      toolCalls: this.toolCalls,
      writes,
      events,
      listsChangesFrom: this.listsChangesFrom,
      skillPaths: this.used.skillPaths,
      tokens: this.tokens.tokens,
      subagentTokens: this.tokens.subagentTokens,
      // A Codex session an agent worked in for another one
      agentSession: this.codex.child === true,
      compactions: this.context.compactions,
      models: this.tokens.models,
      startedAt: this.times[0] ?? null,
      endedAt: this.times.at(-1) ?? null,
      activeMs: activeTimeOf(this.times),
      times: this.times,
      uses: this.tokens.uses
    };
  }
}

/** Time between records, without the gaps longer than ACTIVE_GAP_MS. `times` in order. */
export function activeTimeOf(times) {
  let ms = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap <= ACTIVE_GAP_MS) ms += gap;
  }
  return ms;
}

/** Hands the lines of a session's record files to a reading. */
class RecordFile {
  constructor(reading, { sessionId, transform, seenRecords }) {
    Object.assign(this, { reading, sessionId, transform, seenRecords });
    this.ownRecords = new Set();
  }

  read(filePath, subagentFile) {
    for (const buf of recordLines(filePath, { maxLine: MAX_PARSED_LINE })) {
      if (buf.length > MAX_PARSED_LINE) {
        if (!subagentFile) this.#readHead(buf);
        continue;
      }
      const record = this.#parse(buf);
      if (record && !this.#isSeen(record, subagentFile)) this.#handle(record, subagentFile);
    }
  }

  /** A tool's output: only whether it reported an error. */
  #readHead(buf) {
    const head = buf.subarray(0, 4096).toString('utf8');
    const id = /"tool_use_id"\s*:\s*"([^"]+)"/.exec(head)?.[1];
    if (id && /"is_error"\s*:\s*true/.test(head)) this.reading.fail(id);
  }

  #parse(buf) {
    let record;
    try {
      record = JSON.parse(buf.toString('utf8'));
    } catch {
      return null;
    }
    // Another app's transcript lines, read into the same shape (Cursor's agent transcripts)
    if (this.transform && record) record = this.transform(record);
    if (!record || typeof record !== 'object') return null;
    const session = record.sessionId || record.session_id;
    return this.sessionId && session && String(session) !== String(this.sessionId) ? null : record;
  }

  /** A chat continued as another begins with a copy of its records: what was counted once is not counted again. */
  #isSeen(record, subagentFile) {
    if (!this.seenRecords || typeof record.uuid !== 'string') return false;
    if (!this.seenRecords.has(record.uuid)) {
      this.ownRecords.add(record.uuid);
      return false;
    }
    if (!subagentFile && typeof record.cwd === 'string') this.reading.cwd = this.reading.local(record.cwd);
    return true;
  }

  /**
   * A subagent's records (in its own file, or in the main one in older transcripts) add skills,
   * Markdown files and writes, never prompts.
   */
  #handle(record, subagentFile) {
    const { cwd } = this.reading;
    const aside = !subagentFile && Boolean(record.isSidechain);
    this.reading.handle(record, subagentFile || aside);
    if (aside) this.reading.cwd = cwd;
  }

  /** The files of the agents a session started work beside it. */
  readSubagents(files) {
    const { cwd, prompts } = this.reading;
    prompts.inSubagentFile = true;
    for (const file of files) {
      this.reading.cwd = cwd;
      prompts.startFile();
      this.read(file, true);
    }
  }

  end() {
    for (const id of this.ownRecords) this.seenRecords.add(id);
  }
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
export function readTurns(transcriptPath, { sessionId = null, homeDir = null, subagents = true, records = null, transform = null, cwd = null, withLinks = false, textOf = null, notesOf = null, seenRecords = null } = {}) {
  const reading = new Reading(transcriptPath, { homeDir, cwd, keepsParts: !records && !transform, withLinks, textOf, notesOf });
  const file = new RecordFile(reading, { sessionId, transform, seenRecords });
  // Records already read from a store (Cursor's database) are handled like a transcript's
  if (records) {
    for (const record of records) if (record && typeof record === 'object') reading.handle(record, false);
  } else file.read(transcriptPath, false);
  reading.codex.closeScripts();
  reading.pendingCommand = null;
  if (subagents && !records) file.readSubagents(subagentFiles(transcriptPath));
  file.end();
  return reading.told();
}
