/**
 * What each prompt did, call by call in order, for the path of a prompt in the network: what kind of
 * call, the files it names and whether the app says it failed. Of a command only whether it runs
 * tests, a build or a check leaves here.
 */
import { shellCommandRuns } from '../../provenance/shell-outputs.js';
import { changesFiles, stepKindOf } from './tool-calls.js';

const NO_RUNS = { kinds: [], untold: [], unclear: [] };

export class CallPath {
  #calls = [];
  /** A subagent's calls apart, by its id, and the call that started it. */
  #agentCalls = new Map();
  #agentOf = new Map();
  #byId = new Map();
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  of(id) {
    return this.#byId.get(id);
  }

  startedAgent(id, agent) {
    this.#agentOf.set(id, agent);
  }

  #listFor(subagent) {
    if (!subagent) return this.#calls;
    const { agentId } = this.#reading;
    if (!agentId) return null;
    if (!this.#agentCalls.has(agentId)) this.#agentCalls.set(agentId, []);
    return this.#agentCalls.get(agentId);
  }

  add({ name, kind, helper, id, targets, time, turn, subagent, command, input, endTold }) {
    const list = this.#listFor(subagent);
    if (!list || !turn) return;
    const order = this.#reading.nextOrder();
    // An agent that began with a copy of the conversation can repeat a call of it
    if (subagent && id && this.#byId.has(id)) return;
    // Whether the record would say that one of them ended with an error
    const { kinds, untold, unclear } = typeof command?.script === 'string' ? shellCommandRuns(command.script, { powershell: command.powershell }) : NO_RUNS;
    const call = {
      turn,
      order,
      kind: stepKindOf(name, kind, helper),
      labels: kinds,
      // One left running in the background is answered before it ends
      untold: input?.run_in_background === true ? kinds : untold,
      unclear,
      ...(endTold ? {} : { endUntold: true }),
      read: kind === 'read' ? [...targets] : [],
      changed: changesFiles(kind) ? [...targets] : [],
      ...(helper === 'skill' ? { skill: true } : {}),
      id: id || null,
      time
    };
    list.push(call);
    if (id) this.#byId.set(id, call);
  }

  /** Answered while it was still at work: how it ended may come with a later call, or not at all. */
  leaveOpen(id) {
    const call = this.of(id);
    if (call) Object.assign(call, { untoldAtFirst: call.untold, untold: call.labels });
  }

  close(id) {
    const call = this.of(id);
    if (!call || !('untoldAtFirst' in call)) return;
    call.untold = call.untoldAtFirst;
    delete call.untoldAtFirst;
  }

  told(failed, indexOf) {
    const tell = ({ turn, id, ...c }) => ({ ...c, turn: indexOf(turn), failed: failed(id) });
    return this.#calls.map((c) => {
      // What the agent a call started did for the same prompt; one can be given more work later.
      // The agents it started itself are not told apart
      const its = c.kind === 'agent' ? (this.#agentCalls.get(this.#agentOf.get(c.id)) || []).filter((x) => x.turn === c.turn) : [];
      return { ...tell(c), ...(its.length ? { agent: its.map(tell) } : {}) };
    });
  }
}
