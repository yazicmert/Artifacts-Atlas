import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { scheduleCheck } from './schedule-check.js';
import { databaseChecker, databaseReason, keepDatabasesWhole, whyNotPutBack } from './database-files.js';
import { physicalInodeKey, isOnlineOnly } from '../platform/platform-services.js';
import {
  RiskCategory,
  ProvenanceConfidence,
  RestoreConflictStrategy,
  createQuarantineEntryModel,
  stableId
} from '../models/entities.js';

export class CleanupEngine {
  constructor({ platformServices, sqliteStore, quarantineRoot }) {
    this.platformServices = platformServices;
    this.sqliteStore = sqliteStore;
    this.quarantineRoot = path.resolve(
      quarantineRoot || path.join(platformServices.homeDir, '.artifact-atlas', 'quarantine')
    );
  }

  /**
   * Performs pre-flight verification on a single artifact right before review or execution.
   */
  verifyArtifactPreFlight(artifact, authorizedRoots = []) {
    const issues = [];
    const warnings = [];

    if (!artifact || !artifact.canonicalPath) {
      return {
        valid: false,
        code: 'INVALID_ARTIFACT',
        issues: ['Artifact record or canonical path is missing.'],
        warnings
      };
    }

    // 1. Reject path traversal tokens in raw path
    if (String(artifact.canonicalPath).split(path.sep).includes('..')) {
      return {
        valid: false,
        code: 'PATH_TRAVERSAL_REJECTED',
        issues: ['Path contains parent traversal segment (..).'],
        warnings
      };
    }

    const absPath = path.resolve(artifact.canonicalPath);

    // 2. Reject protected system or credential locations
    if (this.platformServices.isProtectedSystemPath(absPath)) {
      return {
        valid: false,
        code: 'PROTECTED_LOCATION_REJECTED',
        issues: [`Path '${absPath}' is inside a protected system or credential location.`],
        warnings
      };
    }

    // 3. Reject PROTECTED risk category
    if (artifact.cleanupClassification === RiskCategory.PROTECTED) {
      return {
        valid: false,
        code: 'PROTECTED_ARTIFACT_REJECTED',
        issues: [
          `Artifact '${artifact.name}' is classified as PROTECTED (${artifact.cleanupExplanation}).`
        ],
        warnings
      };
    }

    // 3b. Reject anything outside the authorized scan roots or inside the Quarantine Vault itself
    if (
      authorizedRoots.length > 0 &&
      !this.platformServices.isWithinAuthorizedRoots(absPath, authorizedRoots)
    ) {
      return {
        valid: false,
        code: 'OUTSIDE_AUTHORIZED_BOUNDARY',
        issues: [`Path '${absPath}' is outside the authorized scan roots.`],
        warnings
      };
    }
    if (absPath === this.quarantineRoot || absPath.startsWith(this.quarantineRoot + path.sep)) {
      return {
        valid: false,
        code: 'QUARANTINE_VAULT_REJECTED',
        issues: ['Path is inside the managed Quarantine Vault.'],
        warnings
      };
    }

    // 4. Reject symlinked ancestor directories inside authorized roots
    if (
      authorizedRoots.length > 0 &&
      this.platformServices.hasSymlinkedAncestor(absPath, authorizedRoots)
    ) {
      return {
        valid: false,
        code: 'SYMLINK_ANCESTOR_REJECTED',
        issues: ['An ancestor directory along the path was replaced by a symbolic link.'],
        warnings
      };
    }

    // 5. Re-stat exact file on disk without following symlinks
    let lstat;
    try {
      lstat = fs.lstatSync(absPath);
    } catch (err) {
      return {
        valid: false,
        code: err.code === 'ENOENT' ? 'FILE_MISSING_ON_DISK' : 'PERMISSION_CHANGED_OR_DENIED',
        issues: [`Cannot stat file on disk (${err.code || err.message}).`],
        warnings
      };
    }

    // 6. Reject symbolic links directly
    if (lstat.isSymbolicLink()) {
      return {
        valid: false,
        code: 'SYMLINK_TARGET_REJECTED',
        issues: ['Target path is a symbolic link; Artifact Atlas refuses to quarantine symlinks.'],
        warnings
      };
    }

    // 6b. Only regular files are ever moved (never directories, sockets, FIFOs, or devices)
    if (!lstat.isFile()) {
      return {
        valid: false,
        code: 'NOT_REGULAR_FILE_REJECTED',
        issues: ['Target path is not a regular file.'],
        warnings
      };
    }

    // 6c. An online-only file (a sync app's placeholder) takes no space here, and moving it
    // would download it first
    if (isOnlineOnly(lstat, absPath)) {
      return {
        valid: false,
        code: 'ONLINE_ONLY_REJECTED',
        issues: ['The file is stored online only (for example by iCloud Drive or OneDrive) and takes no space on this disk; moving it would download it first.'],
        warnings
      };
    }

    // 7. Verify canonical realpath matches scan record
    let realNow;
    try {
      realNow = fs.realpathSync(absPath);
    } catch {
      return {
        valid: false,
        code: 'REALPATH_RESOLUTION_FAILED',
        issues: ['Could not verify canonical realpath of file.'],
        warnings
      };
    }

    if (realNow !== artifact.canonicalPath) {
      return {
        valid: false,
        code: 'CANONICAL_PATH_CHANGED',
        issues: [
          `Canonical path changed since scan (expected '${artifact.canonicalPath}', found '${realNow}').`
        ],
        warnings
      };
    }

    // 8. Check whether inode identity, size, modification timestamp, or permissions changed since scan
    const currentInodeKey = physicalInodeKey(lstat, absPath);
    if (artifact.physicalInodeKey && currentInodeKey !== artifact.physicalInodeKey) {
      issues.push(
        `Physical inode changed since scan (${artifact.physicalInodeKey} -> ${currentInodeKey}).`
      );
    }
    if (lstat.size !== artifact.sizeBytes) {
      issues.push(
        `File size changed since scan (${artifact.sizeBytes} bytes -> ${lstat.size} bytes).`
      );
    }
    if (artifact.mtimeMs && Math.abs(lstat.mtimeMs - artifact.mtimeMs) > 5) {
      issues.push('File modification timestamp changed since scan.');
    }
    if (artifact.mode && lstat.mode !== artifact.mode) {
      issues.push(
        `File permissions/mode changed since scan (${artifact.mode.toString(8)} -> ${lstat.mode.toString(8)}).`
      );
    }

    if (issues.length > 0) {
      return {
        valid: false,
        code: 'FILE_CHANGED_SINCE_SCAN',
        issues,
        warnings
      };
    }

    // 9. Shared dependencies & multi-session warnings
    if (artifact.sharedDependencyIndicators && artifact.sharedDependencyIndicators.length > 0) {
      warnings.push(...artifact.sharedDependencyIndicators);
    }
    if (lstat.nlink > 1) {
      warnings.push(
        `File has ${lstat.nlink} physical hardlinks; moving this path into quarantine detaches it from its directory without freeing disk blocks until all hardlinks are removed.`
      );
    }

    return {
      valid: true,
      code: 'OK',
      lstat,
      issues: [],
      warnings
    };
  }

  /**
   * Builds a structured review dialog payload and deterministic confirmation token.
   * Blocks bulk cleanup of HIGH-risk or UNKNOWN-provenance items by default.
   */
  prepareCleanupReview({
    artifacts = [],
    authorizedRoots = [],
    allowHighRiskSingleOverride = false,
    // How many files the user selected, when some were set aside before this review
    selectionSize = null
  }) {
    const isBulk = (selectionSize ?? artifacts.length) > 1;
    let eligibleItems = [];
    const blockedItems = [];
    let totalReclaimableBytes = 0;
    const seenInodes = new Set();

    for (const art of artifacts) {
      // Enforce bulk cleanup safety rule (Section 9):
      // "Do not enable bulk cleanup for high-risk or unknown artifacts by default."
      if (
        isBulk &&
        (art.cleanupClassification === RiskCategory.HIGH ||
          art.provenanceConfidence === ProvenanceConfidence.UNKNOWN)
      ) {
        blockedItems.push({
          artifactId: art.id,
          name: art.name,
          canonicalPath: art.canonicalPath,
          riskCategory: art.cleanupClassification,
          provenanceConfidence: art.provenanceConfidence,
          code: 'BULK_HIGH_RISK_OR_UNKNOWN_BLOCKED',
          reasons: [
            'Bulk cleanup is disabled for HIGH-risk or UNKNOWN-provenance artifacts. Select and review this item individually if you still wish to quarantine it.'
          ]
        });
        continue;
      }

      if (
        !isBulk &&
        (art.cleanupClassification === RiskCategory.HIGH ||
          art.provenanceConfidence === ProvenanceConfidence.UNKNOWN) &&
        !allowHighRiskSingleOverride
      ) {
        blockedItems.push({
          artifactId: art.id,
          name: art.name,
          canonicalPath: art.canonicalPath,
          riskCategory: art.cleanupClassification,
          provenanceConfidence: art.provenanceConfidence,
          code: 'HIGH_RISK_CONFIRMATION_REQUIRED',
          reasons: [
            'This artifact is HIGH risk or has UNKNOWN provenance. Explicit high-risk acknowledgment is required.'
          ]
        });
        continue;
      }

      const preflight = this.verifyArtifactPreFlight(art, authorizedRoots);
      if (!preflight.valid) {
        blockedItems.push({
          artifactId: art.id,
          name: art.name,
          canonicalPath: art.canonicalPath,
          riskCategory: art.cleanupClassification,
          provenanceConfidence: art.provenanceConfidence,
          code: preflight.code,
          reasons: preflight.issues
        });
        continue;
      }

      eligibleItems.push({
        artifactId: art.id,
        name: art.name,
        canonicalPath: art.canonicalPath,
        sizeBytes: art.sizeBytes,
        artifactType: art.artifactType,
        riskCategory: art.cleanupClassification,
        provenanceConfidence: art.provenanceConfidence,
        explanation: art.cleanupExplanation,
        consequences: art.deletionConsequences,
        warnings: preflight.warnings
      });
    }

    // A database moves with the files beside it or not at all
    const databases = keepDatabasesWhole(eligibleItems, (i) => i.canonicalPath);
    eligibleItems = databases.whole;
    for (const { file: item, left } of databases.torn) {
      blockedItems.push({
        artifactId: item.artifactId,
        name: item.name,
        canonicalPath: item.canonicalPath,
        riskCategory: item.riskCategory,
        provenanceConfidence: item.provenanceConfidence,
        code: 'DATABASE_IN_PARTS',
        reasons: [databaseReason(item.name, left)]
      });
    }
    const inodeKeys = new Map(artifacts.map((a) => [a.id, a.physicalInodeKey]));
    for (const item of eligibleItems) {
      const inodeKey = inodeKeys.get(item.artifactId) || item.canonicalPath;
      if (!seenInodes.has(inodeKey)) {
        seenInodes.add(inodeKey);
        totalReclaimableBytes += item.sizeBytes;
      }
    }

    const tokenSeed = eligibleItems
      .map((i) => `${i.artifactId}:${i.canonicalPath}:${i.sizeBytes}`)
      .sort()
      .join('|');
    const confirmationToken =
      eligibleItems.length > 0
        ? `confirm_${crypto.createHash('sha256').update(tokenSeed).digest('hex').slice(0, 20)}`
        : null;

    return {
      operationLabel: 'Move to Recoverable Quarantine',
      quarantineVaultLocation: this.quarantineRoot,
      isBulkRequest: isBulk,
      eligibleItems,
      blockedItems,
      totalEligibleCount: eligibleItems.length,
      totalBlockedCount: blockedItems.length,
      totalReclaimableBytes,
      confirmationToken
    };
  }

  /**
   * Moves verified artifacts into the managed Quarantine Vault after re-running all 10 safety checks
   * and validating the explicit confirmation token.
   */
  executeQuarantine(args) {
    const begun = this.beginQuarantine(args);
    if (begun.result) return begun.result;
    const steps = this.quarantineSteps(begun);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  /**
   * The same as executeQuarantine, in batches with a pause between them so the app stays
   * responsive while tens of thousands of files move. onProgress gets { done, total }.
   */
  async executeQuarantineAsync(args, { onProgress = () => {}, batchSize = 200, signal = null } = {}) {
    const begun = this.beginQuarantine(args);
    if (begun.result) return begun.result;
    // Stopped (the app is quitting): the move ends after the file in hand, saving every record
    begun.shouldStop = () => Boolean(signal?.aborted);
    const steps = this.quarantineSteps(begun);
    let step = steps.next();
    let n = 0;
    // Each step is a group of files (VAULT_GROUP_SIZE): report and let the app answer after each
    void batchSize;
    while (!step.done) {
      n += 1;
      onProgress(step.value);
      await new Promise((resolve) => setImmediate(resolve));
      step = steps.next();
    }
    return step.value;
  }

  /** The review and the confirmation, before anything moves. */
  beginQuarantine({
    artifacts = [],
    authorizedRoots = [],
    confirmationToken = null,
    allowHighRiskSingleOverride = false,
    selectionSize = null,
    schedule = null,
    reviewed = null
  }) {
    // A review the caller worked out a moment ago for exactly these files is not repeated;
    // every file is still checked again right before it moves
    const review =
      reviewed && reviewed.confirmationToken && reviewed.eligibleItems.length === artifacts.length
        ? reviewed
        : this.prepareCleanupReview({
            artifacts,
            authorizedRoots,
            allowHighRiskSingleOverride,
            selectionSize
          });

    if (!review.confirmationToken || confirmationToken !== review.confirmationToken) {
      throw new Error(
        'EXPLICIT_CONFIRMATION_REQUIRED: Valid confirmationToken from review dialog is required before moving files to quarantine.'
      );
    }

    if (review.eligibleItems.length === 0) {
      return { result: { batchId: null, quarantinedEntries: [], blockedItems: review.blockedItems } };
    }
    return { review, artifacts, authorizedRoots, schedule };
  }

  /** Moves the reviewed files one by one, yielding after each. Records are saved in groups. */
  *quarantineSteps({ review, artifacts, authorizedRoots, schedule, shouldStop = null }) {
    const batchId = `qbatch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const batchDir = path.join(this.quarantineRoot, 'batches', batchId);
    fs.mkdirSync(batchDir, { recursive: true });

    const artifactById = new Map(artifacts.map((a) => [a.id, a]));
    const quarantinedEntries = [];
    const runtimeBlocked = [...review.blockedItems];
    const batchManifestPath = path.join(batchDir, 'batch-manifest.json');
    let unsaved = [];
    const save = () => {
      if (this.sqliteStore && unsaved.length > 0) this.sqliteStore.saveQuarantineEntries(unsaved);
      unsaved = [];
    };
    const total = review.eligibleItems.length;
    let done = 0;
    const scheduledBy = schedule ? schedule.scheduledBy || SCHEDULED_BY_UNUSED_CLEANUP : null;

    let stopped = false;
    try {
      // Files move in groups. For each group the manifests are written first, then one journal
      // holding all of them is forced to disk, and only then do the files move: a crash leaves
      // every moved file with its record on disk (reconcileManifests reads the journal), at one
      // forced write per group instead of one per file.
      // A database before the files beside it: one that must stay keeps those too
      const items = [...review.eligibleItems].sort((a, b) => (a.canonicalPath < b.canonicalPath ? -1 : a.canonicalPath > b.canonicalPath ? 1 : 0));
      const moving = new Set(items.map((i) => i.canonicalPath));
      const byPath = new Map(artifacts.map((a) => [a.canonicalPath, a]));
      for (let start = 0; start < items.length; start += VAULT_GROUP_SIZE) {
        if (shouldStop?.()) {
          stopped = true;
          break;
        }
        const planned = [];
        // Looked at again for this group: the app may have opened a database since the review
        const databases = databaseChecker();
        for (const item of items.slice(start, start + VAULT_GROUP_SIZE)) {
          done += 1;
          const artifact = artifactById.get(item.artifactId);
          // Only the risks this kind of cleanup allows may be scheduled for deletion
          if (schedule && !scheduleAllows(scheduledBy, artifact.cleanupClassification)) {
            runtimeBlocked.push({
              artifactId: artifact.id,
              name: artifact.name,
              canonicalPath: artifact.canonicalPath,
              code: 'NOT_SAFE_FOR_SCHEDULED_DELETION',
              reasons: ['This file is not one that can be deleted on a schedule.']
            });
            continue;
          }
          // Re-run preflight right before the move (TOCTOU guard)
          const finalCheck = this.verifyArtifactPreFlight(artifact, authorizedRoots);
          const left = finalCheck.valid ? databases.leftBehind(artifact.canonicalPath, moving) : [];
          // and one whose side file changed since the review stays with it
          for (const side of finalCheck.valid ? databases.sidesOf(artifact.canonicalPath) : []) {
            if (byPath.has(side) && !this.verifyArtifactPreFlight(byPath.get(side), authorizedRoots).valid) left.push(path.basename(side));
          }
          if (left.length) {
            finalCheck.valid = false;
            finalCheck.code = 'DATABASE_IN_PARTS';
            finalCheck.issues = [databaseReason(artifact.name, left)];
          }
          if (!finalCheck.valid) {
            moving.delete(artifact.canonicalPath);
            runtimeBlocked.push({
              artifactId: artifact.id,
              name: artifact.name,
              canonicalPath: artifact.canonicalPath,
              code: finalCheck.code,
              reasons: finalCheck.issues
            });
            continue;
          }
          try {
            const entryModel = this.prepareVaultEntry({
              batchId,
              batchDir,
              sourcePath: artifact.canonicalPath,
              fields: {
                artifactId: artifact.id,
                artifactName: artifact.name,
                sizeBytes: artifact.sizeBytes,
                originalMode: artifact.mode,
                originalMtimeMs: artifact.mtimeMs,
                originalInodeKey: artifact.physicalInodeKey,
                riskCategory: artifact.cleanupClassification,
                artifactType: artifact.artifactType,
                provenanceConfidence: artifact.provenanceConfidence,
                // The sessions it belonged to (IDs only), so Quarantine can name them later
                sessionIds: artifact.sessionIds || [],
                reason: artifact.cleanupExplanation,
                ...(schedule ? { autoPurgeAt: schedule.purgeAt, scheduledBy } : {})
              }
            });
            planned.push({ artifact, entryModel });
          } catch (err) {
            runtimeBlocked.push({
              artifactId: artifact.id,
              name: artifact.name,
              canonicalPath: artifact.canonicalPath,
              code: 'QUARANTINE_MOVE_FAILED',
              reasons: [`File was left in place; move into quarantine failed (${err.code || err.message}).`]
            });
          }
        }
        if (planned.length > 0) {
          writeFileDurable(
            path.join(batchDir, `journal-${String(start).padStart(9, '0')}.json`),
            JSON.stringify(planned.map((p) => p.entryModel))
          );
        }
        for (const { artifact, entryModel } of planned) {
          try {
            this.commitVaultEntry(entryModel);
            artifact.quarantined = true;
            quarantinedEntries.push(entryModel);
            unsaved.push(entryModel);
            if (unsaved.length >= 500) save();
          } catch (err) {
            // A file another program holds open (Windows) or that changed is left where it is
            runtimeBlocked.push({
              artifactId: artifact.id,
              name: artifact.name,
              canonicalPath: artifact.canonicalPath,
              code: 'QUARANTINE_MOVE_FAILED',
              reasons: [`File was left in place; move into quarantine failed (${err.code || err.message}).`]
            });
          }
        }
        yield { done, total };
      }
    } finally {
      save();
      // Always write the batch summary, even when an item failed mid-batch
      fs.writeFileSync(
        batchManifestPath,
        JSON.stringify(
          {
            batchId,
            createdAt: new Date().toISOString(),
            ...(schedule ? { autoPurgeAt: schedule.purgeAt, scheduledBy } : {}),
            entries: quarantinedEntries
          },
          null,
          2
        ),
        'utf8'
      );
    }

    return {
      batchId,
      batchManifestPath,
      quarantinedEntries,
      blockedItems: runtimeBlocked,
      ...(stopped ? { stopped: true, notMoved: total - done } : {})
    };
  }

  /**
   * Moves one regular file into the vault with a crash-safe ordering:
   *   1. hash the source, 2. write manifest.json (status PENDING) durably,
   *   3. move the payload (never clobbering), 4. mark manifest QUARANTINED, 5. commit SQLite.
   * A payload therefore never exists in the vault without its recovery descriptor. If the move
   * fails the source is untouched and the empty entry directory is removed.
   */
  /**
   * Gets one file ready to move: its entry folder, digest and PENDING manifest (not yet forced
   * to disk; the caller writes a durable journal for a group of them before any moves).
   */
  prepareVaultEntry({ batchId, batchDir, sourcePath, fields }) {
    const entryId = stableId('qent', `${batchId}:${sourcePath}`);
    const entryDir = path.join(batchDir, entryId);
    fs.mkdirSync(entryDir, { recursive: true });
    const payloadPath = path.join(entryDir, 'payload');
    const manifestPath = path.join(entryDir, 'manifest.json');
    try {
      const sha256 = this.platformServices.computeFileSha256(sourcePath);
      const entryModel = createQuarantineEntryModel({
        ...fields,
        id: entryId,
        batchId,
        originalPath: sourcePath,
        quarantinePath: payloadPath,
        manifestPath,
        sha256,
        status: 'PENDING'
      });
      fs.writeFileSync(manifestPath, JSON.stringify(entryModel, null, 2));
      return entryModel;
    } catch (err) {
      fs.rmSync(entryDir, { recursive: true, force: true });
      throw err;
    }
  }

  /** Moves a prepared file into its entry folder and marks its manifest QUARANTINED. */
  commitVaultEntry(entryModel) {
    try {
      this.platformServices.moveFileNoClobber(entryModel.originalPath, entryModel.quarantinePath, entryModel.sha256);
    } catch (err) {
      if (!this.platformServices.entryExists(entryModel.quarantinePath)) {
        fs.rmSync(path.dirname(entryModel.quarantinePath), { recursive: true, force: true });
      }
      throw err;
    }
    entryModel.status = 'QUARANTINED';
    fs.writeFileSync(entryModel.manifestPath, JSON.stringify(entryModel, null, 2));
    return entryModel;
  }

  moveIntoVault({ batchId, batchDir, sourcePath, fields, deferSave = false }) {
    const entryId = stableId('qent', `${batchId}:${sourcePath}`);
    const entryDir = path.join(batchDir, entryId);
    fs.mkdirSync(entryDir, { recursive: true });

    const payloadPath = path.join(entryDir, 'payload');
    const manifestPath = path.join(entryDir, 'manifest.json');

    let entryModel;
    try {
      const sha256 = this.platformServices.computeFileSha256(sourcePath);
      entryModel = createQuarantineEntryModel({
        ...fields,
        id: entryId,
        batchId,
        originalPath: sourcePath,
        quarantinePath: payloadPath,
        manifestPath,
        sha256,
        status: 'PENDING'
      });
      writeFileDurable(manifestPath, JSON.stringify(entryModel, null, 2));
      this.platformServices.moveFileNoClobber(sourcePath, payloadPath, sha256);
    } catch (err) {
      // The move did not happen: the source is still in place, so drop the empty entry dir
      if (!this.platformServices.entryExists(payloadPath)) {
        fs.rmSync(entryDir, { recursive: true, force: true });
      }
      throw err;
    }

    entryModel.status = 'QUARANTINED';
    // The durable PENDING manifest above already protects the move; this only updates it
    fs.writeFileSync(manifestPath, JSON.stringify(entryModel, null, 2));
    if (this.sqliteStore && !deferSave) {
      this.sqliteStore.saveQuarantineEntry(entryModel);
    }
    return entryModel;
  }

  /**
   * Adds back the records of files that are in the vault with a manifest but no SQLite row: a
   * move cut off between saving groups of records. The payload must be a regular file inside the
   * vault; the record comes from the manifest, with paths from the vault layout. Returns how many.
   */
  reconcileManifests() {
    if (!this.sqliteStore) return 0;
    const batchesDir = path.join(this.quarantineRoot, 'batches');
    let batchNames;
    try {
      batchNames = fs.readdirSync(batchesDir);
    } catch {
      return 0;
    }
    const known = new Set(this.sqliteStore.listQuarantineEntryIds());
    const missing = [];
    for (const batchName of batchNames) {
      if (!/^[A-Za-z0-9_-]+$/.test(batchName)) continue;
      let entryNames;
      try {
        entryNames = fs.readdirSync(path.join(batchesDir, batchName));
      } catch {
        continue;
      }
      for (const entryId of entryNames) {
        if (known.has(entryId) || !/^[A-Za-z0-9_-]+$/.test(entryId)) continue;
        const entryDir = path.join(batchesDir, batchName, entryId);
        const payload = fs.lstatSync(path.join(entryDir, 'payload'), { throwIfNoEntry: false });
        if (!payload || !payload.isFile()) continue;
        let manifest;
        try {
          manifest = JSON.parse(fs.readFileSync(path.join(entryDir, 'manifest.json'), 'utf8'));
        } catch {
          // The manifest did not reach the disk: the group's journal, forced to disk before
          // any of its files moved, holds it; the manifest is written again from it
          manifest = journalEntry(path.join(batchesDir, batchName), entryId);
          if (manifest) {
            try {
              fs.writeFileSync(path.join(entryDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'QUARANTINED' }, null, 2));
            } catch {
              // The record below still lists it
            }
          }
        }
        if (!manifest || manifest.id !== entryId || !manifest.originalPath) continue;
        missing.push(
          createQuarantineEntryModel({
            ...manifest,
            batchId: batchName,
            quarantinePath: path.join(entryDir, 'payload'),
            manifestPath: path.join(entryDir, 'manifest.json'),
            status: 'QUARANTINED'
          })
        );
      }
    }
    if (missing.length) this.sqliteStore.saveQuarantineEntries(missing);
    return missing.length;
  }

  /**
   * Looks up a quarantine entry in SQLite, falling back to the on-disk manifest.json recovery
   * descriptors when the database record is missing (lost/corrupt DB or interrupted quarantine).
   */
  findQuarantineEntry(entryId) {
    const fromDb = this.sqliteStore ? this.sqliteStore.getQuarantineEntryById(entryId) : null;
    if (fromDb) {
      return fromDb;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(String(entryId || ''))) {
      return null;
    }
    const batchesDir = path.join(this.quarantineRoot, 'batches');
    let batchNames = [];
    try {
      batchNames = fs.readdirSync(batchesDir);
    } catch {
      return null;
    }
    for (const batchName of batchNames) {
      const entryDir = path.join(batchesDir, batchName, entryId);
      const manifestPath = path.join(entryDir, 'manifest.json');
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch {
        continue;
      }
      if (manifest.id !== entryId || !manifest.originalPath) {
        continue;
      }
      // Never trust payload locations from the manifest: always use the vault layout
      return createQuarantineEntryModel({
        ...manifest,
        quarantinePath: path.join(entryDir, 'payload'),
        manifestPath,
        status: ['RESTORED', 'PURGED'].includes(manifest.status) ? manifest.status : 'QUARANTINED'
      });
    }
    return null;
  }

  /** The record of another file of a batch, by where it came from (read from the manifests). */
  findInBatch(batchId, originalPath) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(batchId || ''))) return null;
    const dir = path.join(this.quarantineRoot, 'batches', batchId);
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return null;
    }
    for (const name of names) {
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, name, 'manifest.json'), 'utf8'));
        if (manifest.originalPath === originalPath) return manifest;
      } catch {
        // Not an entry
      }
    }
    return null;
  }

  /**
   * Restores a quarantined artifact back to its original path with explicit conflict handling.
   * No strategy ever destroys data: OVERWRITE_IF_EXPLICIT first moves the file currently
   * occupying the destination into the Quarantine Vault as its own recoverable entry.
   */
  restoreQuarantineEntry({
    entryId,
    conflictStrategy = RestoreConflictStrategy.FAIL_IF_EXISTS
  }) {
    if (!Object.values(RestoreConflictStrategy).includes(conflictStrategy)) {
      throw new Error(`Unsupported conflict strategy: ${conflictStrategy}`);
    }

    const entry = this.findQuarantineEntry(entryId);

    if (!entry) {
      throw new Error(`Quarantine entry not found: ${entryId}`);
    }

    if (entry.status === 'RESTORED') {
      throw new Error(`Quarantine entry '${entryId}' has already been restored.`);
    }
    if (entry.status === 'PURGED') {
      throw new Error(`Quarantine entry '${entryId}' was emptied from the Quarantine and cannot be restored.`);
    }

    let payloadStat;
    try {
      payloadStat = fs.lstatSync(entry.quarantinePath);
    } catch {
      throw new Error(`Quarantined payload missing on disk: ${entry.quarantinePath}`);
    }
    if (!payloadStat.isFile()) {
      throw new Error('QUARANTINE_INTEGRITY_MISMATCH: Quarantined payload is not a regular file.');
    }

    // Verify SHA-256 integrity of quarantined payload before restoring
    if (entry.sha256) {
      const currentSha = this.platformServices.computeFileSha256(entry.quarantinePath);
      if (currentSha !== entry.sha256) {
        throw new Error('QUARANTINE_INTEGRITY_MISMATCH: Quarantined payload SHA-256 does not match manifest.');
      }
    }

    let destinationPath = path.resolve(entry.originalPath);
    if (
      this.platformServices.isProtectedSystemPath(destinationPath) ||
      destinationPath === this.quarantineRoot ||
      destinationPath.startsWith(this.quarantineRoot + path.sep)
    ) {
      throw new Error(
        `RESTORE_DESTINATION_REJECTED: '${destinationPath}' is a protected location.`
      );
    }

    // A database and its side files belong together: none is put beside a stranger
    const refused = whyNotPutBack({ entry, destination: destinationPath, replaces: conflictStrategy === RestoreConflictStrategy.OVERWRITE_IF_EXPLICIT, partOf: (originalPath) => this.findInBatch(entry.batchId, originalPath) });
    if (refused) throw new Error(refused);

    // The original path was canonical at scan time. If the nearest existing ancestor now
    // resolves elsewhere, a directory was swapped for a symlink: refuse to write through it.
    let existingAncestor = path.dirname(destinationPath);
    while (!this.platformServices.entryExists(existingAncestor)) {
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) break;
      existingAncestor = parent;
    }
    let ancestorReal = null;
    try {
      ancestorReal = fs.realpathSync(existingAncestor);
    } catch {
      ancestorReal = null;
    }
    if (ancestorReal !== existingAncestor || !fs.lstatSync(existingAncestor).isDirectory()) {
      throw new Error(
        `RESTORE_PATH_CHANGED: '${existingAncestor}' is no longer a real directory (symlink or file); refusing to restore through it.`
      );
    }

    let displacedEntry = null;
    if (this.platformServices.entryExists(destinationPath)) {
      if (conflictStrategy === RestoreConflictStrategy.FAIL_IF_EXISTS) {
        throw new Error(
          `RESTORE_CONFLICT_EXISTS: A file already exists at '${destinationPath}'. Choose RENAME_RESTORED or OVERWRITE_IF_EXPLICIT.`
        );
      } else if (conflictStrategy === RestoreConflictStrategy.RENAME_RESTORED) {
        const ext = path.extname(destinationPath);
        const base = destinationPath.slice(0, destinationPath.length - ext.length);
        let candidate;
        let attempt = 0;
        do {
          candidate = `${base}.restored-${Date.now()}${attempt ? `-${attempt}` : ''}${ext}`;
          attempt += 1;
        } while (this.platformServices.entryExists(candidate));
        destinationPath = candidate;
      } else {
        // OVERWRITE_IF_EXPLICIT: displace the occupying file into the vault (never destroy it)
        const occupant = fs.lstatSync(destinationPath);
        if (!occupant.isFile()) {
          throw new Error(
            `RESTORE_CONFLICT_NOT_REGULAR_FILE: '${destinationPath}' is occupied by a directory, symlink, or special file; only regular files can be displaced. Choose RENAME_RESTORED.`
          );
        }
        const batchId = `qbatch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const batchDir = path.join(this.quarantineRoot, 'batches', batchId);
        fs.mkdirSync(batchDir, { recursive: true });
        displacedEntry = this.moveIntoVault({
          batchId,
          batchDir,
          sourcePath: destinationPath,
          fields: {
            artifactId: stableId('art', destinationPath),
            artifactName: path.basename(destinationPath),
            sizeBytes: occupant.size,
            originalMode: occupant.mode,
            originalMtimeMs: occupant.mtimeMs,
            originalInodeKey: physicalInodeKey(occupant, destinationPath),
            riskCategory: RiskCategory.REVIEW,
            artifactType: entry.artifactType,
            provenanceConfidence: ProvenanceConfidence.UNKNOWN,
            reason: `Displaced by explicit-overwrite restore of quarantine entry ${entry.id}; recoverable from the Quarantine Vault.`
          }
        });
        fs.writeFileSync(
          path.join(batchDir, 'batch-manifest.json'),
          JSON.stringify(
            { batchId, createdAt: new Date().toISOString(), entries: [displacedEntry] },
            null,
            2
          ),
          'utf8'
        );
      }
    }

    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });

    this.platformServices.moveFileNoClobber(entry.quarantinePath, destinationPath, entry.sha256);

    if (entry.originalMode) {
      try {
        fs.chmodSync(destinationPath, entry.originalMode & 0o777);
      } catch {
        // Ignore chmod errors on non-POSIX mounts
      }
    }

    entry.status = 'RESTORED';
    entry.restoredAt = new Date().toISOString();
    entry.autoPurgeAt = null;
    if (fs.existsSync(entry.manifestPath)) {
      fs.writeFileSync(entry.manifestPath, JSON.stringify(entry, null, 2), 'utf8');
    }
    if (this.sqliteStore) {
      this.sqliteStore.saveQuarantineEntry(entry);
    }

    return {
      restored: true,
      entryId: entry.id,
      restoredToPath: destinationPath,
      conflictStrategyUsed: conflictStrategy,
      displacedEntry,
      restoredAt: entry.restoredAt
    };
  }

  /**
   * Entries that may be emptied from the Quarantine: held there at least minAgeDays,
   * with the same date in SQLite and in the manifest, and a payload that is a regular file
   * inside the vault at the place the vault layout gives it. Stored paths are never used.
   */
  /**
   * The vault's own place for an entry's payload, if it is a regular file inside the vault and
   * its manifest agrees with the row; else null. Stored paths are never used.
   */
  checkVaultEntry(entry, vaultReal) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(entry.id)) || !/^[A-Za-z0-9_-]+$/.test(String(entry.batchId))) return null;
    const entryDir = path.join(this.quarantineRoot, 'batches', entry.batchId, entry.id);
    const manifestPath = path.join(entryDir, 'manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      return null;
    }
    if (manifest.id !== entry.id || manifest.status !== 'QUARANTINED' || manifest.quarantinedAt !== entry.quarantinedAt) return null;
    const payload = path.join(entryDir, 'payload');
    const st = fs.lstatSync(payload, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return null;
    let payloadReal;
    try {
      payloadReal = fs.realpathSync(payload);
    } catch {
      return null;
    }
    if (!payloadReal.startsWith(vaultReal + path.sep)) return null;
    return { manifest, manifestPath, payloadPath: payload, payloadBytes: st.size };
  }

  /**
   * Runs the deletions the user scheduled with the unused-files cleanup. An entry is deleted
   * only when the row and the manifest agree on the schedule, the due time has passed, the
   * file was marked safe in both, and the payload passes the vault checks. If something is at
   * the file's original place again, the app made it again: the schedule is cancelled and the
   * entry stays in the Quarantine (it can then only be emptied the manual way). Due or not,
   * every scheduled entry is checked for that, so the window can say so early.
   */
  async runScheduledDeletions({ now = Date.now() } = {}) {
    const summary = { deleted: 0, freedBytes: 0, neededAgain: 0, unscheduled: 0, skipped: 0 };
    if (!this.sqliteStore) return summary;
    const stillAllowed = scheduleCheck(this.platformServices);
    let vaultReal;
    try {
      vaultReal = fs.realpathSync(this.quarantineRoot);
    } catch {
      return summary;
    }
    const scheduled = this.sqliteStore
      .listScheduledQuarantineEntries()
      .filter((e) => SCHEDULE_RISKS[e.scheduledBy] && e.autoPurgeAt && !e.neededAgainAt);
    const nowIso = new Date(now).toISOString();
    let changed = [];
    const flush = () => {
      if (changed.length) this.sqliteStore.saveQuarantineEntries(changed);
      changed = [];
    };
    let n = 0;
    for (const entry of scheduled) {
      if (++n % 200 === 0) {
        flush();
        await new Promise((resolve) => setImmediate(resolve));
      }
      const cancel = (change) => {
        try {
          const manifestPath = path.join(this.quarantineRoot, 'batches', entry.batchId, entry.id, 'manifest.json');
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...change }, null, 2));
        } catch {
          // The row below records it
        }
        changed.push({ ...entry, ...change });
      };
      // Made again by its app: keep it, and stop the schedule
      if (entry.originalPath && fs.lstatSync(entry.originalPath, { throwIfNoEntry: false })) {
        cancel({ neededAgainAt: nowIso, autoPurgeAt: null });
        summary.neededAgain += 1;
        continue;
      }
      // Today's rules would not suggest it any more: it stays in the Quarantine like a file the
      // user moved one by one, listed there to be looked at and put back
      if (!stillAllowed(entry)) {
        cancel({ scheduledBy: null, autoPurgeAt: null });
        summary.unscheduled += 1;
        continue;
      }
      const due = Date.parse(entry.autoPurgeAt);
      if (!Number.isFinite(due) || due > now) continue;
      const checked = this.checkVaultEntry(entry, vaultReal);
      if (
        !checked ||
        checked.manifest.autoPurgeAt !== entry.autoPurgeAt ||
        checked.manifest.scheduledBy !== entry.scheduledBy ||
        checked.manifest.riskCategory !== entry.riskCategory ||
        !scheduleAllows(entry.scheduledBy, entry.riskCategory)
      ) {
        summary.skipped += 1;
        continue;
      }
      fs.unlinkSync(checked.payloadPath);
      try {
        fs.writeFileSync(checked.manifestPath, JSON.stringify({ ...checked.manifest, status: 'PURGED', purgedAt: nowIso }, null, 2));
      } catch {
        // The row below records it
      }
      changed.push({ ...entry, status: 'PURGED', purgedAt: nowIso });
      summary.deleted += 1;
      summary.freedBytes += checked.payloadBytes;
    }
    flush();
    return summary;
  }

  listPurgeableEntries({ now = Date.now(), minAgeDays = PURGE_MIN_AGE_DAYS } = {}) {
    if (!this.sqliteStore) return [];
    const minAge = waitDaysOf(minAgeDays, PURGE_WAIT_CHOICES, PURGE_MIN_AGE_DAYS) * 24 * 60 * 60 * 1000;
    let vaultReal;
    try {
      vaultReal = fs.realpathSync(this.quarantineRoot);
    } catch {
      return [];
    }
    const eligible = [];
    for (const entry of this.sqliteStore.listQuarantineEntries('QUARANTINED')) {
      if (!/^[A-Za-z0-9_-]+$/.test(String(entry.id)) || !/^[A-Za-z0-9_-]+$/.test(String(entry.batchId))) continue;
      const at = Date.parse(entry.quarantinedAt || '');
      if (!Number.isFinite(at) || now - at < minAge) continue;
      const entryDir = path.join(this.quarantineRoot, 'batches', entry.batchId, entry.id);
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(entryDir, 'manifest.json'), 'utf8'));
      } catch {
        continue;
      }
      if (manifest.id !== entry.id || manifest.status !== 'QUARANTINED' || manifest.quarantinedAt !== entry.quarantinedAt) continue;
      const payload = path.join(entryDir, 'payload');
      const st = fs.lstatSync(payload, { throwIfNoEntry: false });
      if (!st || !st.isFile()) continue;
      let payloadReal;
      try {
        payloadReal = fs.realpathSync(payload);
      } catch {
        continue;
      }
      if (!payloadReal.startsWith(vaultReal + path.sep)) continue;
      eligible.push({ ...entry, payloadPath: payload, manifestPath: path.join(entryDir, 'manifest.json'), payloadBytes: st.size });
    }
    return eligible;
  }

  /**
   * Deletes the payloads of exactly these entries, each checked again just before. The
   * manifest and the SQLite row stay, marked PURGED, so the Quarantine still shows what was
   * there. This is the only place in the app that deletes a file permanently.
   */
  async purgeEntries(entryIds, { now = Date.now(), minAgeDays = PURGE_MIN_AGE_DAYS } = {}) {
    const wanted = new Set(entryIds);
    const purged = [];
    const purgedAt = new Date(now).toISOString();
    // In batches: one transaction each, and a pause between them so the app stays responsive
    const eligible = this.listPurgeableEntries({ now, minAgeDays }).filter((e) => wanted.has(e.id));
    for (let i = 0; i < eligible.length; i += 500) {
      const batch = [];
      for (const entry of eligible.slice(i, i + 500)) {
        // Checked again right before: still a regular file at the vault's own place
        const st = fs.lstatSync(entry.payloadPath, { throwIfNoEntry: false });
        if (!st || !st.isFile()) continue;
        fs.unlinkSync(entry.payloadPath);
        const { payloadPath, payloadBytes, ...stored } = entry;
        batch.push({ ...stored, status: 'PURGED', purgedAt });
        purged.push({ id: entry.id, sizeBytes: payloadBytes });
        try {
          // The row is the record; the manifest says the same for anyone reading the vault
          const manifest = JSON.parse(fs.readFileSync(entry.manifestPath, 'utf8'));
          fs.writeFileSync(entry.manifestPath, JSON.stringify({ ...manifest, status: 'PURGED', purgedAt }, null, 2));
        } catch {
          // The row below still records it
        }
      }
      this.sqliteStore.saveQuarantineEntries(batch);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return purged;
  }
}

/**
 * How long a file waits in the Quarantine before it may be emptied (with the user's confirmation),
 * unless the user chose another wait in Settings. Never less than a week.
 */
export const PURGE_MIN_AGE_DAYS = 30;
export const PURGE_WAIT_CHOICES = [7, 14, 30, 60, 90];

/** Files moved by a cleanup the user confirmed are deleted after this many days, unless they chose a longer wait. */
export const SCHEDULED_DELETION_DAYS = 7;
export const SCHEDULED_WAIT_CHOICES = [7, 14, 30];

/** One of the offered waits, or the default: anything else never shortens a wait. */
export function waitDaysOf(value, choices, fallback) {
  return choices.includes(value) ? value : fallback;
}

/** The waits kept in the settings: { manualDays, scheduledDays }. */
export function normalizeQuarantineWaits(raw) {
  return {
    manualDays: waitDaysOf(raw?.manualDays, PURGE_WAIT_CHOICES, PURGE_MIN_AGE_DAYS),
    scheduledDays: waitDaysOf(raw?.scheduledDays, SCHEDULED_WAIT_CHOICES, SCHEDULED_DELETION_DAYS)
  };
}
/** How many files move between two forced writes of the vault's journal. */
export const VAULT_GROUP_SIZE = 64;

export const SCHEDULED_BY_UNUSED_CLEANUP = 'unused-cleanup';
export const SCHEDULED_BY_SUGGESTED_CLEANUP = 'suggested-cleanup';

/**
 * The risks each scheduled cleanup may delete: unused safe files, or the suggested cleanup of an
 * app's own folders (safe and review-first files, which the user confirmed by folder).
 */
export const SCHEDULE_RISKS = Object.freeze({
  [SCHEDULED_BY_UNUSED_CLEANUP]: Object.freeze(['LOW']),
  [SCHEDULED_BY_SUGGESTED_CLEANUP]: Object.freeze(['LOW', 'REVIEW'])
});

function scheduleAllows(scheduledBy, risk) {
  return Boolean(SCHEDULE_RISKS[scheduledBy]?.includes(risk));
}

/**
 * Writes a file and fsyncs it so the recovery descriptor survives a crash right after the move.
 */
const journalCache = new Map();
/** One entry of a batch's journals (see quarantineSteps), or null. */
function journalEntry(batchDir, entryId) {
  let entries = journalCache.get(batchDir);
  if (!entries) {
    entries = new Map();
    let names = [];
    try {
      names = fs.readdirSync(batchDir).filter((n) => /^journal-\d+\.json$/.test(n));
    } catch {
      // No journals
    }
    for (const name of names) {
      try {
        for (const e of JSON.parse(fs.readFileSync(path.join(batchDir, name), 'utf8'))) entries.set(e.id, e);
      } catch {
        // A journal cut off while being written belongs to files that never moved
      }
    }
    journalCache.set(batchDir, entries);
    if (journalCache.size > 50) journalCache.delete(journalCache.keys().next().value);
  }
  return entries.get(entryId) || null;
}

function writeFileDurable(filePath, contents) {
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeFileSync(fd, contents, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // fsync is unsupported on some filesystems; the write itself still succeeded
    }
  } finally {
    fs.closeSync(fd);
  }
}
