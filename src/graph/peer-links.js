/**
 * Projects several AI apps worked in. A scan is of one application, so a file another one wrote
 * there has no known origin in it. When the user added that other app (discovery/peer-apps.js),
 * its session records say which files it wrote (`recorded`) and which its commands name as output
 * (`likely`), by the rules a scan of that app uses. That is kept beside the scan's own links and
 * never mixed with them: the other app's sessions are not sessions of this scan, its files do not
 * become this app's, and no size changes. It can only ask for more care: a file both touched is
 * shared, and one an open session of the other app worked on is not moved.
 *
 * Kept of the other app: its sessions' project, hours and record, and the paths and times of its
 * writes. Never a title, a prompt or a command. For the Network view what a session wrote is also
 * kept by stretch of work (`stretches`), and with the user's yes its prompts are read there when
 * the view opens (networkFlows() in atlas-service.js), never kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ProvenanceConfidence, WRITE_OPERATION_TYPES, SHELL_OUTPUT_OPERATION_TYPES } from '../models/entities.js';
import { physicalInodeKey, isOnlineOnly } from '../platform/platform-services.js';
import { UNKNOWN_ORIGIN_RULE_ID } from '../provenance/provenance-engine.js';
import { buildShellOutputIndex, BORN_BEFORE_SESSION_MS } from '../provenance/shell-output-index.js';
import { ACTIVE_SESSION_WINDOW_MS } from './prompt-costs.js';

const MAX_UNLISTED = 100_000;
/** What an app without an adapter wrote: recognised from its records, so likely and no more. */
const LIKELY_WRITE_TYPES = new Set(['LIKELY_WRITE', 'LIKELY_EDIT']);
/** A session's writes this far apart are two stretches of work, as in Wrapped. */
const STRETCH_GAP_MS = 30 * 60 * 1000;
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);

/** Another app's records cut down to what is kept, for the projects of this scan. */
export function peerFromRecords({ key, name, records }) {
  const place = new Map((records.workspaces || []).map((w) => [w.id, w.canonicalPath]));
  return {
    key,
    name,
    sessions: (records.sessions || []).map((s) => ({
      id: s.id,
      folder: place.get(s.workspaceId) || s.recordFolder || null,
      startedAt: s.startedAt || null,
      endedAt: s.endedAt || null,
      // A session's own file says when it was last used; a database holds many sessions
      recordPath: /\.(jsonl|jsonl\.zst)$/.test(s.sourcePath || '') ? s.sourcePath : null,
      // Where its prompts are, for the Network view when the user allowed that
      record: { externalSessionId: s.externalSessionId || null, sourcePath: s.sourcePath || null, transcriptPath: s.transcriptPath || null, adapterId: s.adapterId || null, recordSource: s.recordSource || null }
    })),
    folders: [...new Set(place.values())],
    operations: (records.operations || [])
      .filter((op) => typeof op.targetPath === 'string' && path.isAbsolute(op.targetPath) && (WRITE_OPERATION_TYPES.has(op.operationType) || LIKELY_WRITE_TYPES.has(op.operationType) || SHELL_OUTPUT_OPERATION_TYPES.has(op.operationType)))
      .map((op) => ({ sessionId: op.sessionId, operationType: op.operationType, targetPath: op.targetPath, timestamp: op.timestamp || null }))
  };
}

/**
 * Notes on each listed file, and each measured folder, which other apps made or changed it
 * (`peers`), and finds the files they recorded in this scan's projects that the scan does not
 * list. Returns what is kept with the scan.
 *
 * @param {object[]} peers from peerFromRecords()
 * @param {string[]} workFolders folders the scan's own records name as their project without
 *   making them one (recognised records); for the Network view only
 * @param {Set<string>} ownWrites files the scan's own sessions wrote, for that view too: one in the
 *   home folder is in no project; as `keyOf` gives them, the one key of a file for that view
 */
export function linkPeers({ peers, artifacts, projects, scan, appDataRoots = [], platformServices, provenanceEdges = [], workFolders = [], ownWrites = new Set(), keyOf = (p) => p }) {
  if (!peers.length) return [];
  // Two apps can write one path in two ways
  const same = (p) => platformServices.pathKey(p);
  const listed = new Set(artifacts.map((a) => same(a.canonicalPath)));
  // Deepest first, so a file in a project inside another belongs to the inner one
  const byDepth = [...projects].sort((a, b) => b.canonicalPath.length - a.canonicalPath.length).map((w) => ({ ...w, key: same(w.canonicalPath) }));
  const projectOf = (p) => byDepth.find((w) => inside(same(p), w.key)) || null;
  const places = [...projects.map((w) => w.canonicalPath), ...workFolders].map(keyOf);
  const bulk = scan.bulkFolders || [];
  for (const folder of bulk) delete folder.peers;

  const kept = peers.map((peer) => {
    const started = new Map(peer.sessions.map((s) => [s.id, Date.parse(s.startedAt || '')]));
    const writes = new Map();
    const likelyWrites = new Map();
    for (const op of peer.operations) {
      const to = WRITE_OPERATION_TYPES.has(op.operationType) ? writes : LIKELY_WRITE_TYPES.has(op.operationType) ? likelyWrites : null;
      if (!to) continue;
      const list = to.get(same(op.targetPath));
      if (list) list.push(op);
      else to.set(same(op.targetPath), [op]);
    }
    const outputs = buildShellOutputIndex(peer.operations, { blockedRoots: [...projects.map((w) => w.canonicalPath), ...peer.folders, ...appDataRoots] });
    const note = (target, basis, ops) => {
      (target.peers ||= []).push({ key: peer.key, name: peer.name, basis, ...(basis === 'likely' && LIKELY_WRITE_TYPES.has(ops[0].operationType) ? { how: 'record' } : {}), sessionIds: [...new Set(ops.map((o) => o.sessionId))] });
    };
    for (const art of artifacts) {
      const recorded = writes.get(same(art.canonicalPath));
      if (recorded) {
        note(art, 'recorded', recorded);
        continue;
      }
      if (likelyWrites.has(same(art.canonicalPath))) {
        note(art, 'likely', likelyWrites.get(same(art.canonicalPath)));
        continue;
      }
      if (!outputs.size || !art.workspaceId) continue;
      // Dates only narrow: a file born well before the session was not made by it
      const born = Date.parse(art.createdAt || '');
      const likely = outputs.lookup(art.canonicalPath).filter((op) => !(born > 0 && born < started.get(op.sessionId) - BORN_BEFORE_SESSION_MS));
      if (likely.length) note(art, 'likely', likely);
    }
    for (const folder of bulk) {
      const likely = outputs.size ? outputs.lookup(folder.path) : [];
      if (likely.length) note(folder, 'likely', likely);
    }

    // Files it recorded in these projects that this scan did not list: their size only
    const unlisted = [];
    for (const target of new Map([...writes, ...likelyWrites].map(([key, ops]) => [key, ops[0].targetPath])).values()) {
      if (unlisted.length >= MAX_UNLISTED) break;
      if (listed.has(same(target)) || platformServices.isProtectedSystemPath(target)) continue;
      const project = projectOf(target);
      if (!project || bulk.some((f) => inside(target, f.path))) continue;
      try {
        const st = fs.lstatSync(target, { throwIfNoEntry: false });
        if (st?.isFile()) unlisted.push({ projectId: project.id, path: target, inode: physicalInodeKey(st, target), bytes: isOnlineOnly(st, target) ? 0 : st.size });
      } catch {
        // In a folder that cannot be read
      }
    }
    // For Wrapped: when it wrote the files of these projects, and when it ran there
    const writeTimes = new Map();
    for (const ops of writes.values()) {
      const target = ops[0].targetPath;
      if (!listed.has(same(target)) && !projectOf(target)) continue;
      const times = ops.map((o) => Date.parse(o.timestamp || '')).filter(Number.isFinite);
      if (times.length) writeTimes.set(target, times);
    }
    const inWork = (p) => ownWrites.has(keyOf(p)) || places.some((dir) => inside(keyOf(p), dir));
    return { key: peer.key, name: peer.name, sessions: peer.sessions, unlisted, writeTimes, stretches: stretchesOf(peer.operations, inWork) };
  });

  const unknown = new Map();
  for (const art of artifacts) {
    if (!art.peers) continue;
    for (const p of art.peers) {
      const count = `${p.sessionIds.length === 1 ? 'a session' : `${p.sessionIds.length} sessions`} of ${p.name}`;
      art.sharedDependencyIndicators.push(p.basis === 'recorded' ? `Written by ${count}, by its own records.` : `Likely made by ${count}: ${p.how === 'record' ? 'its record names it as written' : 'a command it ran names it as output'}.`);
    }
    // "No session" would be wrong; for this app its origin stays unknown
    if (art.provenanceConfidence === ProvenanceConfidence.UNKNOWN) {
      const ev = (art.evidence || []).find((e) => e.ruleId === UNKNOWN_ORIGIN_RULE_ID);
      if (!ev) continue;
      ev.summary = `No record of the scanned app names this file. ${new Intl.ListFormat('en-GB').format(art.peers.map((p) => p.name))} ${art.peers.some((p) => p.basis === 'recorded') ? 'recorded it' : 'likely made it'}, so for this scan its origin stays unknown.`;
      unknown.set(ev.id, ev.summary);
    }
  }
  if (unknown.size) for (const edge of provenanceEdges) for (const id of edge.evidenceIds || []) if (unknown.has(id)) edge.explanation = unknown.get(id);
  return kept;
}

/**
 * When each session of another app wrote which files, a stretch of work at a time: what the
 * Network view shows of it without its prompts. Paths and times only.
 * A file it wrote several times in a stretch is there once, with every time (`times`).
 * @returns {Array<{sessionId: string, time: number|null, files: Array<{path: string, time: number|null, times: number[], likely: boolean}>}>}
 */
export function stretchesOf(operations, keep = () => true) {
  const bySession = new Map();
  for (const op of operations) {
    if (SHELL_OUTPUT_OPERATION_TYPES.has(op.operationType) || !keep(op.targetPath)) continue;
    const at = Date.parse(op.timestamp || '');
    (bySession.get(op.sessionId) || bySession.set(op.sessionId, []).get(op.sessionId)).push({ path: op.targetPath, time: Number.isFinite(at) ? at : null, likely: LIKELY_WRITE_TYPES.has(op.operationType) });
  }
  const out = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    let current = null;
    let last = null;
    for (const w of list) {
      if (!current || (current.time === null) !== (w.time === null) || (w.time !== null && w.time - last > STRETCH_GAP_MS)) out.push((current = { sessionId, time: w.time, files: [], byPath: new Map() }));
      last = w.time;
      const known = current.byPath.get(w.path);
      if (known) known.times.push(w.time);
      else {
        const file = { ...w, times: w.time === null ? [] : [w.time] };
        current.byPath.set(w.path, file);
        current.files.push(file);
      }
    }
  }
  return out.map(({ byPath: _byPath, ...s }) => s);
}

/**
 * Whether another app's session that worked on a file may still be running: `(artifact) => name
 * of that app, or null`. A session's own record is looked at again, since it may have gone on
 * after the scan.
 */
export function peerActivity(state, { now = Date.now() } = {}) {
  const sessions = new Map((state.peers || []).flatMap((p) => p.sessions.map((s) => [`${p.key}:${s.id}`, s])));
  const memo = new Map();
  const running = (id) => {
    if (memo.has(id)) return memo.get(id);
    const s = sessions.get(id);
    let last = Date.parse(s?.endedAt || s?.startedAt || '');
    if (s?.recordPath) {
      try {
        const at = fs.lstatSync(s.recordPath, { throwIfNoEntry: false })?.mtimeMs;
        if (at) last = Number.isFinite(last) ? Math.max(last, at) : at;
      } catch {
        // Its dates from the record stand
      }
    }
    // Without a date a session is never treated as finished
    const yes = !Number.isFinite(last) || now - last < ACTIVE_SESSION_WINDOW_MS;
    memo.set(id, yes);
    return yes;
  };
  return (art) => (art.peers || []).find((p) => p.sessionIds.some((id) => running(`${p.key}:${id}`)))?.name || null;
}

/** What other apps wrote and when they ran, for writeHistory() in Wrapped. */
export function peerWriteHistory(state) {
  return (state.peers || []).map((p) => ({ writeTimes: p.writeTimes, sessions: p.sessions }));
}

const part = () => ({ count: 0, bytes: 0 });

/**
 * The projects this app and an added one both worked in, each file counted once:
 *   own       only this app wrote it (recorded, or likely: a command names it)
 *   peers     only that other app did, by its key
 *   several   more than one of them did. Which bytes are whose is not recorded, so it is not split
 *   none      no record of any of them: the user's own, another program's, or made by a command
 *             that does not say so. null when only recorded files were read there
 * Dependency and Git folders count as a whole, by the commands that name them.
 */
export function sharedProjects(state) {
  const peers = state.peers || [];
  if (!peers.length) return null;
  const whole = Boolean(state.scan?.scope?.projectFolders);
  const leftOut = new Set(state.scan?.scope?.projectFoldersLeftOut || []);
  const seen = new Set();
  const rows = new Map();
  // A project inside another has its own sessions: they are not the outer one's
  const places = [...(state.workspaces || [])].sort((a, b) => b.canonicalPath.length - a.canonicalPath.length);
  const placeOf = (dir) => (dir ? places.find((w) => inside(dir, w.canonicalPath))?.id : null);
  for (const w of state.workspaces || []) {
    rows.set(w.id, {
      id: w.id,
      name: w.name,
      path: w.canonicalPath,
      whole: whole && !leftOut.has(w.canonicalPath),
      own: part(),
      peers: Object.fromEntries(peers.map((p) => [p.key, part()])),
      several: part(),
      none: part(),
      sessions: (state.sessions || []).filter((s) => s.workspaceId === w.id).length,
      peerSessions: Object.fromEntries(peers.map((p) => [p.key, p.sessions.filter((s) => placeOf(s.folder) === w.id).length]))
    });
  }
  const add = (row, own, keys, inode, bytes, count = 1) => {
    const first = !inode || !seen.has(inode);
    if (inode) seen.add(inode);
    const to = own ? (keys.length ? row.several : row.own) : keys.length > 1 ? row.several : keys.length ? row.peers[keys[0]] : row.none;
    to.count += count;
    to.bytes += first ? bytes || 0 : 0;
  };
  for (const a of state.artifacts || []) {
    const row = rows.get(a.workspaceId);
    if (!row || a.quarantined) continue;
    const own = (a.provenanceConfidence === ProvenanceConfidence.VERIFIED && (a.operationIds || []).length > 0) || a.provenanceBasis === 'SHELL_OUTPUT';
    add(row, own, (a.peers || []).map((p) => p.key), a.physicalInodeKey || a.canonicalPath, a.sizeBytes);
  }
  // One file two other apps recorded is one file
  const unlisted = new Map();
  for (const p of peers) for (const f of p.unlisted) unlisted.set(f.path, { ...f, keys: [...(unlisted.get(f.path)?.keys || []), p.key] });
  for (const f of unlisted.values()) if (rows.has(f.projectId)) add(rows.get(f.projectId), false, f.keys, f.inode, f.bytes);
  const byDepth = [...rows.values()].sort((a, b) => b.path.length - a.path.length);
  for (const folder of state.scan?.bulkFolders || []) {
    const row = byDepth.find((r) => inside(folder.path, r.path));
    if (row) add(row, (folder.sessionIds || []).length > 0, (folder.peers || []).map((p) => p.key), null, folder.physicalBytes, folder.fileCount || 0);
  }

  const projects = [...rows.values()]
    .filter((r) => r.several.count || peers.some((p) => r.peerSessions[p.key] || r.peers[p.key].count))
    .map((r) => {
      const parts = [r.own, ...Object.values(r.peers), r.several, ...(r.whole ? [r.none] : [])];
      return { ...r, none: r.whole ? r.none : null, bytes: parts.reduce((n, p) => n + p.bytes, 0) };
    })
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const sum = (pick) => projects.reduce((t, r) => ({ count: t.count + (pick(r)?.count || 0), bytes: t.bytes + (pick(r)?.bytes || 0) }), part());
  return {
    apps: peers.map((p) => ({ key: p.key, name: p.name })),
    projects,
    totals: { own: sum((r) => r.own), peers: Object.fromEntries(peers.map((p) => [p.key, sum((r) => r.peers[p.key])])), several: sum((r) => r.several), none: projects.some((r) => r.none) ? sum((r) => r.none) : null },
    bytes: projects.reduce((n, r) => n + r.bytes, 0),
    everyFile: projects.every((r) => r.whole),
    dependencies: Boolean(state.scan?.scope?.dependencyFolders)
  };
}
