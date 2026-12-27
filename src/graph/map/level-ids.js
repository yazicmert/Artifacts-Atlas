/**
 * A level's id, taken apart; null for anything that is not one.
 *
 *   root                      the application, its kinds of files, and its sessions
 *   root:<grouping>           the same files grouped another way: risk, origin, age, type, extension
 *   sessions                  every session
 *   group:<id>                one kind of file (caches, logs, ...), by folder
 *   session:<id>              the files one session wrote or is linked to, by folder
 *   bucket:<grouping>:<key>   one part of another grouping, by folder
 *   dir:<scope>::<path>       one folder inside a kind, a session, or the whole scan (scope "all")
 *   type:<scope>::<path>::<t> the files of one type directly inside a folder that holds many
 *   measured, measured:<path> dependency and Git folders, of all projects or of one
 *   overflow                  files past the file limit
 */
import { groupingOf } from './groupings.js';

const PLAIN = ['root', 'sessions', 'measured', 'overflow'];

/** What stands before and after the first `sign` of a text; null without one. */
function halves(text, sign) {
  const cut = text.indexOf(sign);
  return cut < 0 ? null : [text.slice(0, cut), text.slice(cut + sign.length)];
}

function folderIn(rest) {
  const [scope, dir] = halves(rest, '::') || [];
  return dir?.startsWith('/') ? { kind: 'dir', scope, dir } : null;
}

/** A folder, and after its last '::' the type. */
function typeIn(rest) {
  const cut = rest.lastIndexOf('::');
  const folder = folderIn(rest.slice(0, cut));
  return folder && { ...folder, kind: 'type', type: rest.slice(cut + 2) };
}

const ofScope = (rest, id) => ({ kind: 'scope', scope: id });
const FORMS = {
  root: (grouping) => groupingOf(grouping) && { kind: 'grouping', grouping },
  measured: (project) => ({ kind: 'measured', project }),
  group: ofScope,
  session: ofScope,
  bucket: ofScope,
  dir: folderIn,
  type: typeIn
};

export function parseLevelId(levelId) {
  const id = String(levelId || 'root');
  if (PLAIN.includes(id)) return { kind: id };
  const [form, rest] = halves(id, ':') || [];
  return Object.hasOwn(FORMS, form) ? FORMS[form](rest, id) : null;
}

export const dirId = (scope, dir) => `dir:${scope.id}::${dir}`;
export const typeId = (scope, dir, type) => `type:${scope.id}::${dir}::${type}`;
