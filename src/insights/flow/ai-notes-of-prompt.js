/**
 * What the AI wrote and thought for the one prompt the person opened (prompt-reasoning.js), each
 * text once and in order. For display only; without that prompt nothing the AI wrote leaves here.
 */
export class PromptNotes {
  list = [];
  #seen = new Map();
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  /** Whether a turn is the prompt that was opened. */
  isOpened(turn) {
    const { notesOf, turns } = this.#reading;
    return notesOf !== null && Boolean(turn) && turns[notesOf] === turn;
  }

  /** `again`: from an app that writes a thought's parts, then all of them again (Codex). */
  add({ kind, text, summary }, time, again = false) {
    const key = text ? `${kind}|${text}` : null;
    if (key && this.#isRepeated(this.#seen.get(key), time, again)) return;
    const order = this.#reading.nextOrder();
    this.list.push({ kind, text, time, order, ...(summary ? { summary } : {}) });
    if (key) this.#seen.set(key, { order, time, count: this.list.length });
  }

  /**
   * Recorded twice is written once: at the same moment, or with nothing in between (or, `again`,
   * only notes). The same words after another step were written again.
   */
  #isRepeated(before, time, again) {
    if (!before) return false;
    const between = this.#reading.order - before.order;
    return between === 0 || before.time === time || (again && between === this.list.length - before.count);
  }

  /** That the app summed up older messages stands among the steps; what the summary says is not read. */
  addSummary(time) {
    this.list.push({ kind: 'summary', text: '', time, order: this.#reading.nextOrder() });
  }
}
