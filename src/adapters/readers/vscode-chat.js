/**
 * A chat session VS Code keeps for its chat view, where GitHub Copilot Chat works
 * (microsoft/vscode, chatSessionStore.ts), in a workspace's `chatSessions` folder or the empty
 * window's. A request's `message.text` is the prompt (not of a request the app started itself);
 * tool calls come from Copilot's own record of them (`result.metadata.toolCallRounds`), else from
 * the tool invocations in the response, by name (record-readers.js).
 */
import path from 'node:path';
import { workspaceFolderOf } from '../../graph/belongs-to.js';
import { assistantRecord, isoTime, num, stemOf, userRecord } from '../reader-helpers.js';
import { chatSessionOf, requestNotes } from './vscode-chat-log.js';
import { isEditGroup, loseLines, placeCalls, settleReplaces } from './vscode-chat-edits.js';

const TOOLS = {
  tools: {
    write: ['create_file', 'copilot_createFile'],
    edit: ['replace_string_in_file', 'multi_replace_string_in_file', 'insert_edit_into_file', 'edit_notebook_file', 'apply_patch', 'copilot_replaceString', 'copilot_multiReplaceString', 'copilot_insertEdit', 'copilot_applyPatch'],
    read: ['read_file', 'copilot_readFile'],
    shell: ['run_in_terminal']
  },
  args: { path: ['filePath'], content: ['content', 'newString', 'code'], command: ['command'] }
};

const CHAT_FOLDERS = ['chatSessions', 'emptyWindowChatSessions', 'transferredChatSessions'];

/**
 * What a reply used. `modelTotals` covers every model call of it (chatService.ts), where recorded;
 * `promptTokens` only the latest one. The input holds what came from the cache.
 */
function usageOf(request) {
  const sum = (k) => request.modelTotals.reduce((n, t) => n + t[k], 0);
  if (!sum('inputTokens') && !sum('outputTokens')) return { input: num(request.promptTokens), output: num(request.completionTokens) };
  const cached = Math.min(sum('cachedTokens'), sum('inputTokens'));
  return { input: sum('inputTokens') - cached, output: sum('outputTokens'), cacheRead: cached };
}

/** What the context held at the end: the prompt count is the latest model call's. */
function contextOf(request) {
  const tokens = num(request.contextUsage?.currentTokens) || num(request.promptTokens);
  return tokens ? { tokens, limit: num(request.contextUsage?.tokenLimit) || null } : null;
}

/**
 * The calls of a request. It can take long: each call has a time of its own in newer versions;
 * without one it was made between the request and the end of the reply (`until`).
 */
function callsOf(request, invocations, until) {
  const byCopilot = request.result.metadata.toolCallRounds.flatMap((r) => r.toolCalls).map((c) => ({ name: c.name, args: c.arguments, callId: c.id }));
  const byName = () => invocations.map((p) => ({ name: p.toolId, args: p.command ? { command: p.command } : null, callId: p.toolCallId }));
  const madeAt = new Map(invocations.map((p) => [p.toolCallId, isoTime(p.completedAt ?? p.startedAt)]));
  return (byCopilot.length ? byCopilot : byName()).map((c) => ({ ...c, time: madeAt.get(c.callId) || null, until }));
}

/** The reply to a request as a record. What it did to files changes what is known of `earlier` ones. */
function replyOf(request, { time, recordsEdits, earlier, sessionId, cwd }, { withText, withNotes, toolCall }) {
  const { completedAt } = request.modelState;
  const ended = completedAt > Date.parse(time || '') ? isoTime(completedAt) : null;
  const invocations = request.response.filter((p) => p?.kind === 'toolInvocationSerialized');
  const failed = new Set(invocations.filter((p) => p.failed).map((p) => p.toolCallId));
  const calls = callsOf(request, invocations, ended);
  settleReplaces(calls, request.response.filter(isEditGroup), failed, recordsEdits);
  if (withText) loseLines(earlier, placeCalls(calls, request.response, { failed, toolCall, tools: TOOLS }), ended || time);
  const reply = assistantRecord(sessionId, time, cwd, {
    calls,
    notes: withNotes ? requestNotes(request) : null,
    usage: usageOf(request),
    model: request.modelId,
    toolCall,
    tools: TOOLS,
    failed,
    exits: new Map(invocations.map((p) => [p.toolCallId, p.exit]))
  });
  const context = reply && contextOf(request);
  if (context) reply.message.context = context;
  return reply;
}

export function readVscodeChat(file, options) {
  const folder = path.dirname(file);
  const session = CHAT_FOLDERS.includes(path.basename(folder)) ? chatSessionOf(file, options) : null;
  if (!session) return [];
  const requests = session.requests.filter(Boolean);
  const sessionId = typeof session.sessionId === 'string' && session.sessionId ? session.sessionId : stemOf(file);
  // The folder the window had open, from the workspace's own file: that address only
  const cwd = workspaceFolderOf(path.join(path.dirname(folder), 'workspace.json'));
  const recordsEdits = requests.some((q) => q.response.some(isEditGroup));
  const records = [];
  for (const request of requests) {
    const time = isoTime(request.timestamp, session.creationDate);
    loseLines(records, request.undone, time);
    const prompt = request.isSystemInitiated ? null : userRecord(sessionId, time, cwd, request.message.text);
    const reply = replyOf(request, { time, recordsEdits, earlier: records, sessionId, cwd }, options);
    records.push(...[prompt, reply].filter(Boolean));
  }
  return records;
}
