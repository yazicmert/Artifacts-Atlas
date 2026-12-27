/**
 * The lines of a Codex rollout, for read-turns.js: tool calls, their answers, scripts and what they
 * did, the skill the person chose, the model and the running token count. Of an answer only how the
 * call ended is looked at, never its output.
 */
import { codexShellCommand, codexShellPatch, CODEX_SHELL_TOOLS } from '../../provenance/shell-outputs.js';
import { codexCallEnd, codexChosenSkill, codexCompletedItem, codexRunningSession, isCodexSubagentMeta, patchOfChanges } from '../../provenance/codex-rollout.js';
import { parseArgs } from './tool-calls.js';
import { noTokens } from './token-use.js';

/** A patch in a script: on lines of its own, or as a text of the script. */
const PATCH_IN_SCRIPT = /^\*\*\* Begin Patch|[`"']\*\*\* Begin Patch\n/m;

export class CodexRecords {
  model = null;
  /** Whether an agent worked in this session for another one; null until the record says. */
  child = null;
  /**
   * Codex names when it begins and ends to work: what the person writes in between is one more
   * prompt of the same turn. `null` while it is not at work.
   */
  #promptsAtWork = null;
  /**
   * A script that calls tools (`exec`), until what it did is recorded beside it. A script whose
   * version recorded nothing counts by the patch written in it, else as one call.
   */
  #scripts = new Map();
  /**
   * Commands that were still at work when they were answered, by the number Codex gave them, and
   * the later calls that ask how they went.
   */
  #running = new Map();
  #polls = new Map();
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  /** Read before the prompt of a line, which depends on it. */
  noteState(record) {
    const { payload } = record;
    if (record.type === 'session_meta' && this.child === null) this.child = isCodexSubagentMeta(payload);
    if (['task_started', 'turn_started'].includes(payload?.type)) this.#promptsAtWork = 0;
    else if (['task_complete', 'turn_complete', 'turn_aborted'].includes(payload?.type)) this.#promptsAtWork = null;
  }

  /** Whether a prompt was written while Codex was still at work on an earlier one. */
  startPrompt() {
    const during = Boolean(this.#promptsAtWork);
    if (this.#promptsAtWork !== null) this.#promptsAtWork += 1;
    return during;
  }

  read(record, time) {
    const { payload } = record;
    if (!payload || typeof payload !== 'object') return;
    const r = this.#reading;
    if (record.type === 'compacted' || payload.type === 'context_compacted') r.compacted(time, null, null);
    const chosen = codexChosenSkill(payload);
    if (chosen && !this.child) r.used.addSkill(chosen.name, 'typed', time, { where: r.pathOf(chosen.path) });
    if (record.type === 'turn_context') this.#setModel(payload.model, time);
    const item = codexCompletedItem(payload);
    if (item) this.#addItem(item, time);
    this.#readItem(payload, time);
  }

  #readItem(payload, time) {
    switch (payload.type) {
      case 'function_call':
      case 'custom_tool_call':
        if (payload.type === 'custom_tool_call' && payload.name === 'exec' && typeof payload.input === 'string') this.#scripts.set(String(payload.call_id), { script: payload.input, time, recorded: false });
        else this.#addCall(payload, time);
        break;
      case 'local_shell_call':
        this.#addShellCall('local_shell', payload, null, time);
        break;
      case 'function_call_output':
      case 'custom_tool_call_output':
        this.#endCall(payload);
        break;
      case 'token_count':
        this.#addTokens(payload.info, time);
        break;
      default:
    }
  }

  #setModel(model, time) {
    if (typeof model !== 'string' || !model) return;
    this.model = model;
    this.#reading.tokens.addReply(time, noTokens(), { model });
    // Written before the prompt in one version, after it in another
    const { current } = this.#reading;
    if (current && !current.model) current.model = model;
  }

  #addCall(payload, time) {
    const args = parseArgs(payload.arguments ?? payload.input);
    const asked = payload.name === 'write_stdin' ? this.#running.get(String(args.session_id)) : undefined;
    if (asked !== undefined) this.#polls.set(payload.call_id, asked);
    if (CODEX_SHELL_TOOLS.has(String(payload.name || ''))) this.#addShellCall(payload.name, payload, args, time);
    else this.#reading.addTool({ name: payload.name, input: args, id: payload.call_id, time });
  }

  /** A command, or the patch that was run as one. */
  #addShellCall(name, payload, args, time) {
    const id = payload.call_id;
    const patch = codexShellPatch(payload, args);
    if (patch) this.#reading.addTool({ name: 'apply_patch', input: { input: patch.patch, workdir: patch.workdir }, id, time });
    else this.#reading.addTool({ name, input: args || {}, id, time, shell: codexShellCommand(payload, args) });
  }

  #endCall(payload) {
    const id = payload.call_id;
    this.closeScripts(String(id));
    const end = codexCallEnd(payload.output);
    // The answer of a call that only waits for an earlier command tells how that one ended
    const waited = this.#polls.get(id);
    if (waited && (end === 'ok' || end === 'failed')) this.#endCommand(waited, end === 'failed');
    else if (end === 'failed') this.#reading.fail(id);
    else if (end === 'running' && !waited) {
      const run = codexRunningSession(payload.output);
      if (run) this.#running.set(run, id);
      this.#reading.path.leaveOpen(id);
    }
  }

  #endCommand(id, failed) {
    if (failed) this.#reading.fail(id);
    this.#reading.path.close(id);
  }

  #addTokens(info, time) {
    if (!info?.total_token_usage) return;
    const { tokens, context, current } = this.#reading;
    const { output, isNew } = tokens.setTotal(time, info.total_token_usage);
    if (isNew) context.addSize(current, Number(info.last_token_usage?.input_tokens) || 0, { limit: Number(info.model_context_window) || null });
    if (current) current.outputTokens += output;
  }

  closeScripts(callId = null) {
    for (const [id, s] of this.#scripts) {
      if (callId !== null && id !== callId) continue;
      this.#scripts.delete(id);
      if (s.recorded) continue;
      const patched = PATCH_IN_SCRIPT.test(s.script);
      this.#reading.addTool({ name: patched ? 'apply_patch' : 'exec', input: patched ? { input: s.script } : {}, id, time: s.time });
    }
  }

  /** A command or file change Codex recorded when it had ended. */
  #addItem(item, time) {
    const r = this.#reading;
    if (item.id && r.toolById.has(item.id)) this.#endKnown(item, time);
    else {
      for (const s of this.#scripts.values()) s.recorded = true;
      if (item.kind === 'command') r.addTool({ name: 'exec_command', input: {}, id: item.id, time, shell: codexShellCommand(null, { command: item.command, workdir: item.workdir }) });
      else this.#addFileChange(item, time);
      if (item.failed) r.fail(item.id);
    }
  }

  /** A call of its own that was already counted: only how it ended, and where its changes were. */
  #endKnown(item, time) {
    if (item.kind === 'command') this.#endCommand(item.id, item.failed);
    else if (item.failed) this.#reading.fail(item.id);
    else this.#reading.links?.addCodexChanges(item, time);
  }

  #addFileChange(item, time) {
    const r = this.#reading;
    // A change that failed wrote nothing
    const changes = item.changes.map((c) => ({ ...c, path: r.local(c.path), movedTo: c.movedTo ? r.local(c.movedTo) : null }));
    r.addTool({ name: 'apply_patch', input: item.failed ? {} : { input: patchOfChanges(changes) }, id: item.id, time });
    if (!item.failed) r.links?.addCodexChanges(item, time);
  }
}
