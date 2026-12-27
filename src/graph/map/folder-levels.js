/** The levels inside a scope: one of its folders, or the files of one type in a folder that holds many. */
import { bySizeDesc, fileTypeOf, folderName, groupBy, NO_EXTENSION, parentOf, pathBelow, summarize } from '../files.js';
import { emptyFolder, firstWithContents, summaryOf } from '../folder-tree.js';
import { fromPathKey } from '../../platform/path-keys.js';
import { typeLabel } from './groupings.js';
import { dirId, typeId } from './level-ids.js';
import { fileNode, firstOf, largestFirst, levelOf, summaryNode } from './marks.js';
import { scopeOf } from './scopes.js';

export const LEVEL_MAX_FOLDERS = 24;
export const LEVEL_MAX_FILES = 36;
/** A folder with more direct files than LEVEL_MAX_FILES shows its largest few and bundles all by type. */
export const LEVEL_FILES_BEFORE_BUNDLING = 12;
export const LEVEL_MAX_TYPE_BUNDLES = 14;

const crumbsOf = (scope) => [...scope.above, { id: scope.levelId, title: scope.title }];

/** The files of one type directly inside a folder. */
export function filesOfType(scope, { dir, type }) {
  return (scope.tree.byPath.get(dir)?.direct || []).filter((f) => fileTypeOf(f) === type);
}

/** Marks for files; in a session each says how its link to it is known. */
const fileMarks = (scope, files) => files.map((f) => ({ ...fileNode(f), ...(scope.links && { linkConfidence: scope.links.get(f.id) }) }));

export function typeLevel(scan, parsed) {
  const scope = scopeOf(scan, parsed.scope);
  const files = scope ? filesOfType(scope, parsed).sort(bySizeDesc) : [];
  if (!files.length) return null;
  const { dir, type } = parsed;
  const id = typeId(scope, dir, type);
  const label = type === NO_EXTENSION ? 'Files without an extension' : typeLabel(type);
  const folder = dir === scope.top.path ? null : { id: dirId(scope, dir), title: pathBelow(dir, scope.top.path) };
  const { shown, note } = firstOf(files, LEVEL_MAX_FILES, (n, all) => `Showing the ${n} largest of ${all} ${label.toLowerCase()}.`);
  return levelOf({
    id,
    breadcrumb: [...crumbsOf(scope), ...(folder ? [folder] : []), { id, title: label }],
    parentId: folder?.id || scope.levelId,
    center: summaryNode({ id, label, summary: summarize(files), extra: { path: dir, fileType: type } }),
    children: fileMarks(scope, shown),
    note,
    path: fromPathKey(dir)
  });
}

/** The nearest folder above that is a level of its own. */
function levelAbove(scope, dir) {
  const { tree, top, levelId } = scope;
  const isBelowTop = (at) => at !== top.path && at.startsWith(top.path === '/' ? '/' : `${top.path}/`);
  for (let at = parentOf(dir); isBelowTop(at); at = parentOf(at)) {
    const folder = tree.byPath.get(at);
    if (folder && (folder.kids.size > 1 || folder.direct.length)) return dirId(scope, at);
  }
  return levelId;
}

function subfolderMarks(scope, folder) {
  const marks = Array.from(folder.kids.values(), (kid) => {
    const { path } = firstWithContents(kid);
    const id = dirId(scope, path);
    return summaryNode({ id, label: pathBelow(path, folder.path), summary: summaryOf(kid), drillId: id, extra: { path } });
  });
  return firstOf(largestFirst(marks), LEVEL_MAX_FOLDERS, (n, all) => `Showing the ${n} largest of ${all} folders.`);
}

/** The files of a crowded folder, by type. */
function typeMarks(scope, { path }, files) {
  const marks = Array.from(groupBy(files, fileTypeOf), ([type, own]) => {
    const id = typeId(scope, path, type);
    return summaryNode({ id, label: typeLabel(type), summary: summarize(own), drillId: id, extra: { path, fileType: type, isTypeBundle: true } });
  });
  return largestFirst(marks);
}

/** A folder's own files: all of them, or the largest few and all by type. */
function directMarks(scope, folder) {
  const files = [...folder.direct].sort(bySizeDesc);
  if (files.length <= LEVEL_MAX_FILES) return { marks: fileMarks(scope, files), note: null };
  const types = typeMarks(scope, folder, files);
  const { shown, note } = firstOf(types, LEVEL_MAX_TYPE_BUNDLES, (n, all) => `the ${n} largest of ${all} file types`);
  const few = files.slice(0, LEVEL_FILES_BEFORE_BUNDLING);
  return {
    marks: [...shown, ...fileMarks(scope, few)],
    note: `${files.length.toLocaleString('en-US')} files directly in this folder: the ${few.length} largest, and ${note || 'all of them grouped by type'}.`
  };
}

/** A scope as it opens (no `dir`), or one of its folders. */
export function folderLevel(scan, { scope: scopeId, dir }) {
  const scope = scopeOf(scan, scopeId);
  if (!scope) return null;
  const folder = dir ? firstWithContents(scope.tree.byPath.get(dir) || emptyFolder(dir)) : scope.top;
  const { path } = folder;
  const isTop = path === scope.top.path;
  const id = isTop ? scope.levelId : dirId(scope, path);
  const { extra, ...mark } = (isTop && scope.mark?.()) || {};
  const folders = subfolderMarks(scope, folder);
  const own = directMarks(scope, folder);
  return levelOf({
    id,
    breadcrumb: isTop ? crumbsOf(scope) : [...crumbsOf(scope), { id, title: pathBelow(path, scope.top.path) || folderName(path) }],
    parentId: isTop ? scope.above.at(-1)?.id || null : levelAbove(scope, path),
    center: summaryNode({ id, label: isTop && scope.mark ? scope.title : folderName(path), summary: summaryOf(folder), ...mark, extra: { path, ...extra } }),
    children: [...folders.shown, ...own.marks],
    note: [folders.note, own.note].filter(Boolean).join(' ') || null,
    path: fromPathKey(path)
  });
}
