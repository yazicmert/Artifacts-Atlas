/**
 * How much a session used, from the numbers its app recorded: tokens by kind, the models, and how
 * full the model's context was. Numbers and times only, for read-turns.js.
 */

export const noTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** Adds token counts to a sum, kind by kind. */
export function addTokens(sum, more) {
  for (const kind of Object.keys(sum)) sum[kind] += more[kind] || 0;
}

/** A reply's token use as Claude Code records it, by kind. */
export function tokensOfUsage(u) {
  const n = (v) => Number(v) || 0;
  return { input: n(u.input_tokens), output: n(u.output_tokens), cacheRead: n(u.cache_read_input_tokens), cacheWrite: n(u.cache_creation_input_tokens) };
}

/** What the model was given for a reply. Of a reply in several rounds, the last one. */
export function contextOfUsage(usage) {
  const rounds = Array.isArray(usage.iterations) ? usage.iterations : [];
  const last = rounds.at(-1);
  const used = tokensOfUsage(rounds.length > 1 && last && typeof last === 'object' ? last : usage);
  return used.input + used.cacheRead + used.cacheWrite;
}

export class TokenUse {
  tokens = noTokens();
  /** The agents a session started work beside it: their tokens are counted, and apart. */
  subagentTokens = noTokens();
  models = {};
  /** The same by the time each was recorded, for a part of the session. */
  uses = [];
  #replies = new Set();
  #total = null;

  /** One reply is written as several records that repeat its usage: whether this is its first. */
  isNewReply(key) {
    if (!key) return true;
    if (this.#replies.has(key)) return false;
    this.#replies.add(key);
    return true;
  }

  addReply(time, used, { subagent = false, model = null } = {}) {
    addTokens(subagent ? this.subagentTokens : this.tokens, used);
    if (model) this.models[model] = (this.models[model] || 0) + 1;
    this.uses.push({ time, subagent, tokens: used, model });
  }

  /**
   * Codex keeps a running total: the last one is the session's. Returns the output tokens that are
   * new, and whether the total is: the count comes again with other news.
   */
  setTotal(time, u) {
    const n = (v) => Number(v) || 0;
    const before = { ...this.tokens };
    if (n(u.input_tokens)) {
      // Its input count holds what came from the cache and what went into it
      this.tokens.cacheRead = n(u.cached_input_tokens);
      this.tokens.cacheWrite = n(u.cache_write_input_tokens);
      this.tokens.input = Math.max(0, n(u.input_tokens) - this.tokens.cacheRead - this.tokens.cacheWrite);
    }
    this.tokens.output = n(u.output_tokens) || before.output;
    const added = Object.fromEntries(Object.keys(before).map((kind) => [kind, Math.max(0, this.tokens[kind] - before[kind])]));
    this.uses.push({ time, subagent: false, tokens: added, model: null });
    const total = n(u.total_tokens) || n(u.input_tokens) + n(u.output_tokens);
    const isNew = total !== this.#total;
    this.#total = total;
    return { output: added.output, isNew };
  }
}

/**
 * How much the model had in front of it (its context), per prompt, and when the app compacted it
 * (put a summary in the place of older messages).
 */
export class ContextUse {
  compactions = [];
  #last = null;
  #compactedSincePrompt = false;
  #compactedSinceReply = false;

  /** `atEnd`: the app records only how full it was after the reply. */
  addSize(turn, size, { limit = null, atEnd = false } = {}) {
    if (!(size > 0)) return;
    this.#last = size;
    this.#compactedSinceReply = false;
    if (!turn) return;
    const c = (turn.context ||= { first: atEnd ? null : size, last: size, peak: size, limit: null });
    c.last = size;
    c.peak = Math.max(c.peak, size);
    if (limit > 0) c.limit = limit;
  }

  /** Whether it is a compaction of its own: one may be written twice (Codex: the new history, and an event). */
  addCompaction(time, trigger, before) {
    if (this.#compactedSinceReply) return false;
    this.#compactedSinceReply = true;
    this.#compactedSincePrompt = true;
    this.compactions.push({ time, trigger, before: before > 0 ? before : this.#last });
    return true;
  }

  /** A prompt begins: whether older messages were summed up since the one before. */
  startPrompt() {
    const afterCompaction = this.#compactedSincePrompt;
    this.#compactedSincePrompt = false;
    this.#compactedSinceReply = false;
    return afterCompaction;
  }
}
