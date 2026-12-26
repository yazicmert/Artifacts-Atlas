import path from 'node:path';
import { createArtifactModel } from '../models/entities.js';

export class ArtifactIndexer {
  /**
   * Indexes raw filesystem scan entries into canonical Artifact models,
   * annotating hardlink/physical inode sharing across paths.
   */
  indexEntries({ rawEntries, scanId, applicationId = null, workspaces = [] }) {
    // Group entries sharing the same physical inode key
    const pathsByInode = new Map();
    for (const entry of rawEntries) {
      const list = pathsByInode.get(entry.physicalInodeKey) || [];
      list.push(entry.canonicalPath);
      pathsByInode.set(entry.physicalInodeKey, list);
    }

    const sortedWorkspaces = [...workspaces].sort(
      (a, b) => b.canonicalPath.length - a.canonicalPath.length
    );

    const workspaceByDir = new Map();
    const workspaceOf = (entry) => {
      const dir = entry.parentDir;
      if (workspaceByDir.has(dir)) return workspaceByDir.get(dir);
      const ws = sortedWorkspaces.find((w) => dir === w.canonicalPath || dir.startsWith(w.canonicalPath + path.sep)) || null;
      workspaceByDir.set(dir, ws);
      return ws;
    };

    return rawEntries.map((entry) => {
      const siblingPaths = pathsByInode.get(entry.physicalInodeKey) || [entry.canonicalPath];
      const sharedDependencyIndicators = [];

      if (siblingPaths.length > 1 || entry.hardlinkCount > 1) {
        const others = siblingPaths.filter((p) => p !== entry.canonicalPath);
        sharedDependencyIndicators.push(
          others.length > 0
            ? `Hardlinked physical inode (${entry.physicalInodeKey}) shared with ${others.join(', ')}`
            : `Hardlinked physical inode (${entry.physicalInodeKey}, nlink=${entry.hardlinkCount})`
        );
      }

      const matchedWorkspace = workspaceOf(entry);

      return createArtifactModel({
        name: entry.name,
        canonicalPath: entry.canonicalPath,
        parentDir: entry.parentDir,
        extension: entry.extension,
        isDirectory: entry.isDirectory,
        sizeBytes: entry.sizeBytes,
        onlineOnly: entry.onlineOnly,
        onlineBytes: entry.onlineBytes,
        physicalInodeKey: entry.physicalInodeKey,
        countedInMeasured: entry.countedInMeasured,
        hardlinkCount: Math.max(entry.hardlinkCount, siblingPaths.length),
        mode: entry.mode,
        createdAt: entry.createdAt,
        modifiedAt: entry.modifiedAt,
        accessedAt: entry.accessedAt || null,
        mtimeMs: entry.mtimeMs,
        applicationId,
        workspaceId: matchedWorkspace ? matchedWorkspace.id : null,
        sharedDependencyIndicators,
        scanId
      });
    });
  }
}
