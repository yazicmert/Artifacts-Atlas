/**
 * The session records of one scan: the application's own, those a definition finds inside it,
 * those of the AI extensions whose folders the user added, and, kept apart, the other coding apps
 * the user added. Only structure is read (AGENTS.md rules 3 and 6).
 */
import fs from 'node:fs';
import path from 'node:path';
import { definitionsForApplication } from '../adapters/app-definitions.js';
import { isEditorApplication, peerAppsFor } from '../discovery/peer-apps.js';
import { peerFromRecords } from '../graph/peer-links.js';

const NO_RECORDS = { workspaces: [], sessions: [], operations: [], malformedRecords: [] };

/**
 * Records with more of them, which came from another reader or place. A session the first already
 * have (one an extension moved, one an adapter read) stays one.
 */
export function withMoreRecords(records, more) {
  const known = new Set(records.sessions.map((s) => s.externalSessionId));
  const sessions = more.sessions.filter((s) => !known.has(s.externalSessionId));
  const added = new Set(sessions.map((s) => s.id));
  const places = new Set(records.workspaces.map((w) => w.canonicalPath));
  const both = (key) => [...(records[key] || []), ...(more[key] || [])];
  return {
    ...records,
    workspaces: [...records.workspaces, ...more.workspaces.filter((w) => !places.has(w.canonicalPath))],
    sessions: [...records.sessions, ...sessions],
    operations: [...records.operations, ...more.operations.filter((op) => added.has(op.sessionId))],
    malformedRecords: both('malformedRecords'),
    unreadableRecords: both('unreadableRecords'),
    definitionHealth: both('definitionHealth')
  };
}

export class ScanRecords {
  /** `run`: the scan it is read for (scan-run.js), which shows the progress and may be cancelled. */
  constructor(run) {
    this.run = run;
    this.platformServices = run.service.platformServices;
    this.registry = run.service.adapterRegistry;
    this.definitions = run.definitions;
    this.done = { recordsDone: 0, recordBytes: 0 };
  }

  /** One reader's records, a transcript at a time, with the progress on top of what was read before. */
  async read(adapter, args) {
    const before = this.done;
    const records = await adapter.parseProvenanceRecordsAsync(
      { platformServices: this.platformServices, definitions: this.definitions, ...args },
      {
        signal: this.run.signal,
        onProgress: ({ recordsDone = 0, recordBytes = 0 }) => {
          this.done = { recordsDone: before.recordsDone + recordsDone, recordBytes: before.recordBytes + recordBytes };
          this.run.report({ phase: 'records', ...this.done });
        }
      }
    );
    this.run.stopIfCancelled();
    return records;
  }

  /** `added`: the folders of AI extensions added to an editor's scan, each with its reader. */
  async ofApplication(application, roots, added) {
    this.run.show({ phase: 'records', ...this.done });
    if (!application) return NO_RECORDS;
    // The application's own readers get its own folders only: those added are read by their tool's
    const addedPaths = new Set(added.flatMap((a) => a.directories.map((d) => d.path)));
    const own = {
      application: { ...application, knownDataDirectories: application.knownDataDirectories.filter((d) => !d.extensionKey) },
      authorizedRoots: roots.filter((r) => !addedPaths.has(path.resolve(r)))
    };
    const adapter = this.registry.getAdapterById(application.adapterId);
    const { fallbackAdapter } = this.registry;
    let records = await this.read(adapter, own);
    // An application with an adapter of its own may also hold records a definition describes:
    // an extension's, kept inside the editor it runs in (Cline in Cursor). Those are read as for
    // any application without an adapter: inside its own data folders, recognised, not verified.
    if (adapter !== fallbackAdapter && definitionsForApplication(application, this.definitions).length) {
      records = withMoreRecords(records, await this.read(fallbackAdapter, { ...own, shapes: false }));
    }
    for (const { home, adapter: reader, application: readAs, directories } of added) {
      const authorizedRoots = directories.map((d) => d.path).filter((p) => fs.existsSync(p));
      const more = await this.read(reader, { application: readAs, authorizedRoots });
      for (const s of more.sessions) s.extensionKey = home.key;
      records = withMoreRecords(records, more);
    }
    return records;
  }

  /**
   * Other coding apps' session records the user added: which files they wrote and when, kept
   * apart from this scan's own sessions (peer-links.js). They widen nothing that is listed.
   */
  async ofPeers(application, { peerApps, editorPeerApps }) {
    const wanted = (isEditorApplication(application) ? editorPeerApps : peerApps) || [];
    const read = [];
    const failed = [];
    for (const peer of peerAppsFor(application, this.platformServices).filter((p) => wanted.includes(p.key))) {
      try {
        const records = await this.read(this.registry.getAdapterById(peer.adapterId), { application: peer.readAs, authorizedRoots: peer.folders, shapes: false });
        read.push(peerFromRecords({ key: peer.key, name: peer.name, records }));
      } catch (err) {
        if (err.message === 'SCAN_CANCELLED') throw err;
        // Records of another app that cannot be read must not cost the user this scan
        failed.push(peer.name);
      }
    }
    return { read, failed };
  }
}
