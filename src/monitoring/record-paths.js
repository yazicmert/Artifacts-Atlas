/**
 * Which files of an application are its session records, told from their place and name alone:
 * the places its adapter or a definition reads. Nothing is opened. For the live view, where a
 * record that is being written says that the application is at work.
 */
import path from 'node:path';
import { definitionsForApplication } from '../adapters/app-definitions.js';

/** A database that also holds what the person does without an agent (Warp: their own commands). */
const HOLDS_MORE = new Set(['warp-db']);
/** A database puts new rows in a file beside it first. */
const withoutLog = (name) => name.replace(/-wal$/, '');

/** The parts of a path below a folder, or null when it is not in it. */
function below(dir, filePath) {
  const rest = path.relative(dir, filePath);
  return rest && !path.isAbsolute(rest) && rest.split(path.sep)[0] !== '..' ? rest.split(path.sep) : null;
}

/** A session's own file, or a file in the folder of its name (its subagents'), as one key. */
const claudeSession = ([project, name, ...rest]) => {
  if (!name) return null;
  if (!rest.length) return name.endsWith('.jsonl') ? `${project}/${name.slice(0, -6)}` : null;
  return rest[0] === 'subagents' && rest.at(-1).endsWith('.jsonl') ? `${project}/${name}` : null;
};
const cursorSession = ([project, folder, id, ...rest]) =>
  folder === 'agent-transcripts' && id && [id, ...rest].at(-1).endsWith('.jsonl') ? `${project}/${id.replace(/\.jsonl$/, '')}` : null;

/**
 * @param {{name: string, bundleId?: string|null, adapterId?: string|null, folders: string[]}} app
 * @returns {(filePath: string) => {session: string|null}|null} null for a file that is no session
 *   record; `session` tells sessions apart, null when one file holds many of them
 */
export function recordMatcher(app, { platformServices, definitions }) {
  const rules = [];
  const add = (dir, sessionOf) => rules.push({ dir, sessionOf });
  if (app.adapterId === 'claude-code') for (const dir of platformServices.claudeConfigHomes()) add(path.join(dir, 'projects'), (parts) => claudeSession(parts));
  if (app.adapterId === 'codex-cli') {
    for (const dir of platformServices.codexHomes()) add(path.join(dir, 'sessions'), (parts) => (/^rollout-.+\.jsonl$/.test(parts.at(-1)) ? parts.at(-1) : null));
  }
  if (app.adapterId === 'cursor-ide') add(path.join(platformServices.homeDir, '.cursor', 'projects'), (parts) => cursorSession(parts));
  for (const def of definitionsForApplication(app, definitions)) {
    for (const spec of def.records) {
      if (HOLDS_MORE.has(spec.reader)) continue;
      const starts = spec.base === 'appData' ? app.folders : [platformServices.homeDir];
      for (const start of starts) {
        for (const folder of spec.folders || [spec.folder]) {
          add(path.join(start, ...folder), (parts) => {
            const name = parts.at(-1);
            const own = withoutLog(name);
            if (parts.length - 1 > spec.maxDepth || !(spec.fileName.test(name) || spec.fileName.test(own))) return null;
            if (spec.dirName && !spec.dirName.test(parts.at(-2) || path.basename(path.join(start, ...folder)))) return null;
            // Several sessions in one database, or copies of one under other names: not counted.
            // Where the folder names the session its files all have the same name (Cline's tasks)
            if (spec.container === 'reader') return '';
            return spec.session.id.includes('$dirName') && parts.length > 1 ? parts.slice(0, -1).join('/') : own;
          });
        }
      }
    }
  }
  return (filePath) => {
    for (const { dir, sessionOf } of rules) {
      const parts = below(dir, filePath);
      const session = parts && sessionOf(parts);
      if (session === '') return { session: null };
      if (session) return { session: `${dir}|${session}` };
    }
    return null;
  };
}
