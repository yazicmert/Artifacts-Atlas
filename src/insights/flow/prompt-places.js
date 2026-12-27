/**
 * Which prompt a record belongs to. The app writes a prompt's id on what it led to, also on a
 * subagent's records; without one it is the prompt before it.
 */
export class PromptPlaces {
  /** While the subagents' own files are read. */
  inSubagentFile = false;
  #turnOfPrompt = new Map();
  #turnOfCall = new Map();
  /**
   * The prompt a subagent was started for: the app writes the id of the prompt it had begun with,
   * also when the person typed another one before the subagent was started.
   */
  #startOfAgent = new Map();
  #subagentTurn = null;
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  startFile() {
    this.#subagentTurn = null;
  }

  name(promptId, turn) {
    if (promptId) this.#turnOfPrompt.set(promptId, turn);
  }

  addCall(id, turn) {
    if (id) this.#turnOfCall.set(id, turn);
  }

  ofCall(id) {
    return this.#turnOfCall.get(id);
  }

  startedAgent(callId, agent) {
    const turn = this.ofCall(callId);
    if (turn && !this.#startOfAgent.has(agent)) this.#startOfAgent.set(agent, turn);
  }

  /** The prompt the record belongs to. */
  of(record, time, subagent) {
    const id = typeof record.promptId === 'string' ? record.promptId : null;
    const { current } = this.#reading;
    if (!subagent) {
      if (id && current && !this.#reading.pendingCommand && !this.#turnOfPrompt.has(id)) this.#turnOfPrompt.set(id, current);
      return current;
    }
    if (this.#turnOfPrompt.has(id)) this.#subagentTurn = this.#askedFor(record.agentId, this.#turnOfPrompt.get(id));
    if (record.isSidechain && !this.inSubagentFile) return current;
    return this.#subagentTurn || this.#before(time);
  }

  #askedFor(agent, asked) {
    const start = this.#startOfAgent.get(agent);
    return start && this.#roundOf(start) === this.#roundOf(asked) ? start : asked;
  }

  /** A prompt and those written while the AI was at work on it are one round. */
  #roundOf(turn) {
    const { turns } = this.#reading;
    let i = turns.indexOf(turn);
    while (i > 0 && turns[i].during) i -= 1;
    return i;
  }

  #before(time) {
    if (time === null) return null;
    return this.#reading.turns.findLast((t) => t.time !== null && t.time <= time) || null;
  }
}
