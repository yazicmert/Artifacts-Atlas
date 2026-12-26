/**
 * The skills and Markdown files a session used, as events without any text (see readTurns), and
 * where the app loaded each skill from. Names, paths and times only.
 */
import { shellMarkdownReads } from '../../provenance/shell-outputs.js';
import { isMarkdownPath, skillOfSkillFile } from '../written-content.js';

/** Read by a tool or a command: Markdown, and the file a skill is written in. */
const isLook = (via) => via === 'read' || via === 'shell';

export class UsedFiles {
  events = [];
  skillPaths = {};
  /** The app's own list of its skills, by name. */
  listed = new Set();
  /** Claude Code starts a skill with its Skill tool; the other apps have the model read its file. */
  hasSkillTool = false;
  #loaded = new Set();
  #reading;

  constructor(reading) {
    this.#reading = reading;
  }

  addSkill(name, via, time, { subagent = false, where = null, call = null } = {}) {
    if (!name) return;
    const r = this.#reading;
    this.events.push({
      kind: 'skill',
      name,
      via,
      time,
      subagent,
      // A SKILL.md read in pages, or by several commands for one prompt, is one use
      ...(isLook(via) ? { once: `${name}|${r.turns.length}|${subagent ? 1 : 0}` } : {}),
      ...(call ? { call } : {}),
      ...(where ? { where } : {}),
      ...(this.hasSkillTool && isLook(via) ? { looked: true } : {}),
      // For the network: the prompt it belongs to, and what came before it
      ...(r.withLinks ? { turn: via === 'typed' ? r.current : r.at, order: r.nextOrder() } : {})
    });
  }

  addDoc(p, via, time, subagent, call = null) {
    if (!p) return;
    if (via === 'loaded') {
      if (this.#loaded.has(p)) return;
      this.#loaded.add(p);
    }
    this.events.push({ kind: 'doc', path: p, via, time, subagent, ...(call ? { call } : {}) });
  }

  addRead(p, via, time, subagent, call = null) {
    const skill = skillOfSkillFile(p);
    if (skill) this.addSkill(skill, via, time, { subagent, where: p, call });
    else if (isMarkdownPath(p)) this.addDoc(p, via, time, subagent, call);
  }

  /** The command is read here, in memory, for the Markdown files it reads; only paths leave. */
  addCommand(command, time, subagent) {
    const r = this.#reading;
    if (!r.canReadCommand(command)) return;
    for (const p of shellMarkdownReads(command.script, r.folderOf(command), { homeDir: r.homeDir, powershell: command.powershell })) this.addRead(p, 'shell', time, subagent);
  }

  /** What the app put in the context by itself: paths and names only, the `content` is never read. */
  addAttachment(a, time, subagent) {
    if (!a || typeof a !== 'object') return;
    const list = (value) => (Array.isArray(value) ? value : []);
    const load = (p) => this.addDoc(this.#reading.pathOf(p), 'loaded', time, subagent);
    if (a.type === 'instructions') for (const f of list(a.files)) load(f?.path);
    else if (a.type === 'nested_memory') load(a.path);
    else if (a.type === 'skill_listing') for (const n of list(a.names)) this.#list(n);
    else if (a.type === 'invoked_skills') for (const skill of list(a.skills)) this.#place(skill);
  }

  #list(name) {
    if (typeof name === 'string') this.listed.add(name.replace(/^\//, ''));
  }

  #place(skill) {
    if (!skill || typeof skill.name !== 'string' || typeof skill.path !== 'string' || this.skillPaths[skill.name]) return;
    this.skillPaths[skill.name] = skill.path.startsWith('bundled:') ? 'bundled' : this.#reading.pathOf(skill.path);
  }

  /** The events of calls that worked, each use once; `written` are the files the session wrote. */
  told(worked, written) {
    const seen = new Set();
    const isFirst = (e) => !e.once || (!seen.has(e.once) && Boolean(seen.add(e.once)));
    return this.events
      .filter((e) => worked(e.call) && isFirst(e))
      .map(({ call: _call, once: _once, ...e }) => {
        // A skill the session wrote or changed is read to work on it
        if (e.kind === 'skill' && isLook(e.via) && written.has(e.where)) e.looked = true;
        return e;
      });
  }
}
