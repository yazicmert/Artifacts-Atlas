/**
 * The files each prompt looked at and changed, for the network (prompt-network.js), only when asked
 * for: paths, line counts, times, and where in the file a change was. The text of a change leaves
 * here only for the one file `textOf` names, for display (change-text.js).
 */
import path from 'node:path';
import { gitPlaces, shellFileReads, shellMarkdownReads } from '../../provenance/shell-outputs.js';
import { hunksOfDiff, placeOfDiff, placeOfHunks, withoutWorktree } from '../line-origins.js';
import { writtenContentOf } from '../written-content.js';
import { textOfCall, textOfHunks, textOfNewFile, textOfRemovedFile } from '../change-text.js';
import { changesFiles } from './tool-calls.js';
import { timeOf } from './records.js';

/** Unchanged lines Claude Code keeps on each side of a change it records. */
const DIFF_CONTEXT = 3;

/** A change in a worktree is made to another copy of the file, and says nothing about this one. */
const inOwnCopy = (p) => withoutWorktree(p) === p;

export class FileLinks {
  links = [];
  /** Files Git put in place for a command (`git merge`): changed on the disk, and by no prompt. */
  gitPlaced = [];
  #gitOf = new Map();
  #changesOf = new Map();
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  #add({ path: file, kind, how, id, turn, time, subagent, lines = null, place = null }) {
    if (!turn || !file) return null;
    const link = { turn, path: file, kind, how, id: id || null, time, subagent, lines, order: this.#reading.nextOrder() };
    if (kind === 'changed') {
      link.change = inOwnCopy(file) ? { place, at: time, call: id || null } : null;
      // The app lists what a command changed itself: true whatever became of the command
      if (how === 'command') link.id = null;
    }
    this.links.push(link);
    if (kind === 'changed' && link.id) this.#changesOf.set(link.id, [...(this.#changesOf.get(link.id) || []), link]);
    return link;
  }

  #setText(link, read) {
    const { textOf } = this.#reading;
    if (textOf && link && textOf(link.path)) link.text = read() || link.text || null;
  }

  #changes(id, file = null) {
    return (this.#changesOf.get(id) || []).filter((l) => file === null || l.path === file);
  }

  /** Where a finished write or edit call was, told by the app after it. */
  #setPlace(id, time, placeOf, file = null) {
    const own = this.#changes(id, file).filter((l) => l.change);
    if (own.length !== 1) return;
    own[0].change.place = placeOf(own[0]);
    own[0].change.at = time ?? own[0].change.at;
  }

  /** The files a call names, or that its command reads. */
  addCall(call) {
    if (changesFiles(call.kind)) this.#addChange(call);
    else if (call.kind === 'read') for (const file of call.targets) this.#add({ ...call, path: file, kind: 'read', how: 'tool' });
    else if (call.kind === 'shell') this.#addCommand(call);
  }

  #addChange(call) {
    const { name, input, targets, until, places } = call;
    const lines = new Map(writtenContentOf(name, input, targets).map((w) => [w.path, w.lines]));
    for (const file of targets) {
      const link = this.#add({ ...call, path: file, kind: 'changed', how: 'tool', lines: lines.get(file) ?? null });
      if (!link) continue;
      // The change was made between `time` and then; the app does not say when
      if (until !== null) link.until = until;
      // Where in the file, when the record says so with the call: numbers only
      const where = link.change && places?.find((x) => this.#reading.pathOf(x.path) === file);
      if (where) Object.assign(link.change, { place: where.place }, where.after ? { after: timeOf({ timestamp: where.after }) } : {});
      this.#setText(link, () => textOfCall(input, (named) => file === named || file.endsWith(path.sep + path.normalize(named))));
    }
  }

  #addCommand(call) {
    const r = this.#reading;
    const { command, id } = call;
    if (!r.canReadCommand(command)) return;
    const { script, powershell } = command;
    if (id && r.keepsParts && !call.codex) this.#gitOf.set(id, gitPlaces(script, { powershell }));
    // Any file a command reads in Claude Code's own records; Markdown only in other apps'
    const reads = call.codex || !r.keepsParts ? shellMarkdownReads : shellFileReads;
    for (const file of reads(script, r.folderOf(command), { homeDir: r.homeDir, powershell })) {
      this.#add({ ...call, path: file, kind: 'read', how: 'command' });
      r.path.of(id)?.read.push(file);
    }
  }

  /** The place and text of a finished write or edit of Claude Code. */
  addEditResult(result, id, time) {
    if (!Array.isArray(result?.structuredPatch)) return;
    const isNew = result.type === 'create';
    // A new file has no lines before the call: all of them are its own
    this.#setPlace(id, time, (l) => (isNew && l.lines !== null ? { whole: l.lines } : placeOfHunks(result.structuredPatch, { context: DIFF_CONTEXT })));
    for (const l of this.#changes(id)) this.#setText(l, () => (isNew && typeof result.content === 'string' ? textOfNewFile(result.content) : textOfHunks(result.structuredPatch)));
  }

  /** The files a finished command changed, as the app lists them: paths, line counts and places only. */
  addCommandResult(result, id, time, subagent) {
    const diff = result?.bashEditDiff;
    if (!Array.isArray(diff?.changedFiles)) return;
    const r = this.#reading;
    const hunksOf = new Map((Array.isArray(diff.files) ? diff.files : []).map((f) => [f?.filePath, f?.hunks]));
    const made = new Set(Array.isArray(diff.createdFiles) ? diff.createdFiles : []);
    const turn = r.prompts.ofCall(id) || r.at;
    const git = this.#gitOf.get(id);
    // Something else in the command may have written it, or Git; or another command that was at
    // work at the same time (`shared`), also a subagent's: which one is not recorded, nor how many
    // of the lines
    const whose = git ? 'git' : diff.shared === true ? 'other' : null;
    diff.changedFiles.forEach((named, i) => {
      const file = r.pathOf(named);
      if (!file) return;
      const n = Array.isArray(diff.changedLines) ? diff.changedLines[i] : null;
      const lines = n && Number.isFinite(n.added) && Number.isFinite(n.removed) ? n.added + n.removed : null;
      const place = lines === null ? null : made.has(named) ? { whole: n.added } : placeOfHunks(hunksOf.get(named), { context: DIFF_CONTEXT, counts: n });
      if (git === 'only') {
        if (turn) this.gitPlaced.push({ turn, path: file, time, change: { place, at: time, call: id || null } });
        return;
      }
      const link = this.#add({ path: file, kind: 'changed', how: 'command', id, time, subagent, lines: whose ? null : lines, turn, place });
      if (link && whose) Object.assign(link, { likely: true, whose });
      this.#setText(link, () => {
        const text = textOfHunks(hunksOf.get(named));
        return text && made.has(named) ? { ...text, before: 'new' } : text;
      });
      r.path.of(id)?.changed.push(file);
    });
  }

  /** The place and text of a finished file change of Codex. */
  addCodexChanges(item, time) {
    for (const c of item.changes) {
      const file = this.#reading.pathOf(c.movedTo || c.path);
      const text = { update: () => textOfHunks(hunksOfDiff(c.text)), add: () => textOfNewFile(c.text) }[c.type] || (() => textOfRemovedFile(c.text));
      for (const l of this.#changes(item.id, file)) this.#setText(l, text);
      // A file moved while it was changed was at its old name before: its place is left out
      if (!c.movedTo) this.#setPlace(item.id, time, (l) => (c.type === 'update' ? placeOfDiff(c.text) : { whole: c.type === 'add' ? l.lines : 0 }), file);
    }
  }

  /**
   * What a call that failed named was not read or written; a change a failed command still made is
   * in the app's own list.
   */
  told(failed, indexOf) {
    const placed = ({ turn, ...rest }) => ({ ...rest, turn: indexOf(turn) });
    return {
      links: this.links.filter((l) => !failed(l.id)).map(({ id: _id, ...l }) => placed(l)),
      gitPlaced: this.gitPlaced.filter((g) => inOwnCopy(g.path)).map(placed)
    };
  }
}
