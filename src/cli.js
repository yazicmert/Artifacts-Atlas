#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createAtlasServer } from './ui/server.js';
import { ArtifactAtlasService } from './atlas-service.js';
import { createDeterministicDemoEnvironment } from './fixtures/demo-environment.js';
import { RestoreConflictStrategy } from './models/entities.js';
import { KNOWN_APP_PREFIX } from './discovery/application-discovery.js';
import { LEFTOVER_APPS, summarizeLeftovers, formatLeftovers } from './agent/leftovers.js';

const args = process.argv.slice(2);
const command = args[0] || 'serve';

function parseFlagValue(flagName, defaultValue) {
  const idx = args.indexOf(flagName);
  if (idx !== -1 && args[idx + 1] !== undefined) {
    return args[idx + 1];
  }
  return defaultValue;
}

function hasFlag(flagName) {
  return args.includes(flagName);
}

const VALUE_FLAGS = new Set([
  '--port',
  '--home',
  '--platform',
  '--data-dir',
  '--parent-pid',
  '--app',
  '--workspace',
  '--confirm',
  '--strategy',
  '--session',
  '--project',
  '--unused-days'
]);

/**
 * Positional arguments after the command name (flags and their values removed).
 */
function positionalArgs() {
  const out = [];
  for (let i = 1; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i])) {
      i += 1;
    } else if (!args[i].startsWith('--')) {
      out.push(args[i]);
    }
  }
  return out;
}

/**
 * Builds a service backed by the persistent index + Quarantine Vault so that `quarantine`
 * and `restore` work across separate CLI invocations.
 */
function createPersistentService() {
  const dataDir = parseFlagValue('--data-dir', process.env.ATLAS_DATA_DIR || null);
  const baseDir = path.resolve(dataDir || path.join(os.homedir(), '.artifact-atlas'));
  return new ArtifactAtlasService({
    homeDir: parseFlagValue('--home', null) || undefined,
    // Layout of the home folder being read ("darwin" or "win32"); this system's by default
    platform: parseFlagValue('--platform', null) || undefined,
    dbPath: path.join(baseDir, 'atlas-index.sqlite'),
    quarantineRoot: path.join(baseDir, 'quarantine-vault')
  });
}

/** Stops when the app that started this process goes away or closes its input. */
function followParent(stop) {
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.on('SIGHUP', stop);
  if (hasFlag('--watch-stdin')) {
    process.stdin.resume();
    process.stdin.on('end', stop);
    process.stdin.on('close', stop);
  }
  const parentPid = Number(parseFlagValue('--parent-pid', process.env.ATLAS_PARENT_PID || 0));
  if (parentPid > 0) {
    const timer = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        clearInterval(timer);
        stop();
      }
    }, 1500);
    timer.unref();
  }
}

/**
 * artifact-atlas check: scans the apps scanned before once more, writes their numbers for the
 * summary in the menu bar or beside the clock, and ends (monitoring/background-check.js). Started
 * by the app while its window is closed. It opens no port.
 */
async function runCheck() {
  try {
    // Behind whatever the user is doing
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // As it is
  }
  const { service, checkScannedApps } = createAtlasServer({
    homeDir: parseFlagValue('--home', null),
    dataDir: parseFlagValue('--data-dir', process.env.ATLAS_DATA_DIR || null),
    backgroundCheck: true
  });
  let stopped = false;
  followParent(() => {
    stopped = true;
    service.cancelActiveScan();
    // A scan that is stopped ends at its next step; what it had is not kept
    setTimeout(() => process.exit(0), 1000).unref();
  });
  const result = await checkScannedApps({ isStopped: () => stopped });
  service.sqliteStore.close();
  process.exit(result || stopped ? 0 : 3);
}

/**
 * artifact-atlas live: says which of the apps in the summary is at work now, until the app that
 * started it closes its input (monitoring/live-activity.js). Started by the app while its window
 * is closed and the user has it on. It opens no port, scans nothing and reads no file.
 */
function runLive() {
  const { service, startLive } = createAtlasServer({
    homeDir: parseFlagValue('--home', null),
    dataDir: parseFlagValue('--data-dir', process.env.ATLAS_DATA_DIR || null),
    backgroundCheck: true
  });
  const live = startLive();
  service.sqliteStore.close();
  if (!live) process.exit(3);
  // The watchers alone do not keep it running
  const stay = setInterval(() => {}, 2 ** 30);
  followParent(() => {
    clearInterval(stay);
    live.close();
    process.exit(0);
  });
}

async function runServe() {
  const rawPort = parseFlagValue('--port', process.env.PORT ?? '4310');
  const port = Number(rawPort);
  const homeDir = parseFlagValue('--home', null);
  const dataDir = parseFlagValue('--data-dir', process.env.ATLAS_DATA_DIR || null);
  // From the environment only: every user of a computer can read a program's arguments. Taken out
  // of it at once, so nothing started from here gets it.
  const apiToken = process.env.ATLAS_API_TOKEN || null;
  delete process.env.ATLAS_API_TOKEN;

  const windowsShell = process.env.ATLAS_WINDOWS_SHELL === '1';
  const { server, demoEnv, sessionToken, shutdown, shell, publishShell } = createAtlasServer({
    homeDir,
    dataDir,
    apiToken,
    // ArtifactAtlas.exe on Windows reads the state of its menus from this process's output
    shellWrite: windowsShell ? (line) => console.log(line) : null
  });

  let shuttingDown = false;
  const gracefulExit = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Never more than a second: the window is already gone
    setTimeout(() => process.exit(0), 1000).unref();
    await shutdown();
    process.exit(0);
  };

  if (windowsShell) {
    readline.createInterface({ input: process.stdin }).on('line', (line) => shell.receive(line));
  }

  followParent(gracefulExit);

  // Always bind strictly to loopback 127.0.0.1 (Requirement 8)
  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : port;
    const readyPayload = {
      port: actualPort,
      host: '127.0.0.1',
      url: `http://127.0.0.1:${actualPort}`,
      pid: process.pid
    };

    // Machine-readable readiness line for the native macOS Swift app launcher
    console.log(`ATLAS_SERVER_READY:${JSON.stringify(readyPayload)}`);
    publishShell();
    console.log('===================================================================');
    console.log('  Artifact Atlas — AI Artifact Provenance & Cleanup Explorer');
    console.log('===================================================================');
    // Whoever gave the key has it; one made here is part of the address the user opens
    console.log(`  Local Desktop UI:   http://127.0.0.1:${actualPort}/${apiToken ? '' : `?token=${sessionToken}`}`);
    console.log(`  Sandbox Workspace:  ${demoEnv.workspaceDir}`);
    console.log(`  Loopback Auth:      Active (Token Protected)`);
    console.log(`  Available .apps:    Claude.app, Cursor.app, Codex.app, NebulaSketch.app`);
    console.log('===================================================================');
  });
}

async function runVerticalSliceDemo() {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-atlas-vertical-slice-'));
  try {
    const demo = createDeterministicDemoEnvironment(sandboxDir);
    const service = new ArtifactAtlasService({
      homeDir: demo.homeDir, platform: 'darwin',
      dbPath: path.join(sandboxDir, 'atlas.sqlite'),
      quarantineRoot: path.join(sandboxDir, 'quarantine-vault'),
      isDemoEnvironment: true
    });

    console.log('1. [Drop Application] Identifying Claude.app without executing binary...');
    const app = service.identifyApplication(demo.appBundles.claude.bundlePath);
    console.log(`   -> Identified: ${app.name} (${app.bundleId}) v${app.version} [${app.recognitionStatus}]`);

    console.log('\n2. [Discover Artifacts & Build Graph] Scanning authorized locations...');
    const state = await service.scanAndAnalyze({
      bundlePath: demo.appBundles.claude.bundlePath
    });
    console.log(`   -> Scanned ${state.scan.scannedLocations.length} directories`);
    console.log(`   -> Indexed ${state.scan.discoveredArtifactCount} artifacts (${state.scan.totalPhysicalBytes} physical bytes, ${state.scan.deduplicatedHardlinkCount} deduplicated hardlink)`);
    console.log(`   -> Skipped ${state.scan.skippedSymlinks.length} out-of-boundary symlink(s)`);
    console.log(`   -> Graph constructed: ${state.graph.stats.totalNodes} nodes, ${state.graph.stats.totalEdges} provenance edges`);
    console.log(`   -> Provenance breakdown: ${state.graph.stats.verifiedArtifactCount} VERIFIED, ${state.graph.stats.inferredArtifactCount} INFERRED, ${state.graph.stats.unknownArtifactCount} UNKNOWN`);

    const sharedFile = state.artifacts.find(
      (a) => a.canonicalPath === demo.sampleFiles.sharedSourceFile
    );
    console.log('\n3. [Inspect Provenance] Tracing shared multi-session artifact:');
    console.log(`   -> File: ${sharedFile.name} (${sharedFile.cleanupClassification})`);
    console.log(`   -> Shared Indicators: ${sharedFile.sharedDependencyIndicators.join('; ')}`);

    const lowRiskCache = state.artifacts.find(
      (a) => a.canonicalPath === demo.sampleFiles.claudeStatsigFile
    );
    console.log('\n4. [Review Cleanup & Quarantine] Preparing cleanup review for low-risk cache:');
    const review = service.prepareCleanupReview([lowRiskCache.id]);
    console.log(`   -> Eligible: ${review.totalEligibleCount} (${review.eligibleItems[0].name}), Token: ${review.confirmationToken}`);

    const qRes = service.executeQuarantine({
      artifactIds: [lowRiskCache.id],
      confirmationToken: review.confirmationToken
    });
    const qEntry = qRes.quarantinedEntries[0];
    console.log(`   -> Moved to Quarantine Vault: ${qEntry.quarantinePath}`);
    console.log(`   -> Manifest persisted: ${qEntry.manifestPath}`);

    console.log('\n5. [Restore] Restoring quarantined artifact to original path...');
    const rRes = service.restoreQuarantineEntry({
      entryId: qEntry.id,
      conflictStrategy: RestoreConflictStrategy.FAIL_IF_EXISTS
    });
    console.log(`   -> Restored to: ${rRes.restoredToPath}`);
    service.sqliteStore.close();
    console.log('\nVertical slice completed and verified successfully.');
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

async function runCliScan() {
  const target = positionalArgs()[0];
  if (!target) {
    console.error('Usage: artifact-atlas scan <path-to-.app-or-directory>');
    return 1;
  }
  const resolved = path.resolve(target);
  if (!fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`Not a folder or an app: ${resolved}`);
    return 1;
  }
  const isAppBundle = resolved.endsWith('.app');
  const service = new ArtifactAtlasService();
  try {
    const state = await service.scanAndAnalyze({
      bundlePath: isAppBundle ? resolved : null,
      additionalWorkspacePaths: isAppBundle ? [] : [resolved]
    });

    console.log(`Scan Status: ${state.scan.status}${state.scan.truncated ? ` (PARTIAL: stopped at the ${state.scan.maxFilesLimit}-file limit)` : ''}`);
    console.log(`Discovered Artifacts: ${state.scan.discoveredArtifactCount}`);
    console.log(`Physical Bytes: ${state.scan.totalPhysicalBytes}`);
    for (const art of state.artifacts.slice(0, 30)) {
      console.log(
        ` - [${art.cleanupClassification}] [${art.provenanceConfidence}] (${art.artifactType}) ${art.canonicalPath} (${art.sizeBytes} B)`
      );
    }
    return 0;
  } catch (err) {
    console.error(`Scan failed: ${err.message}`);
    return 1;
  } finally {
    service.sqliteStore.close();
  }
}

/**
 * artifact-atlas quarantine <file...> [--workspace <dir>] [--app <bundle.app>]
 *                           [--confirm <token>] [--allow-high-risk] [--data-dir <dir>]
 *
 * Two-step by design: the first run prints the review and a confirmation token; nothing moves
 * until the same command is re-run with `--confirm <token>`.
 */
async function runCliQuarantine() {
  const targets = positionalArgs();
  if (targets.length === 0) {
    console.error(
      'Usage: artifact-atlas quarantine <file...> [--workspace <dir>] [--app <bundle.app>] [--confirm <token>] [--allow-high-risk] [--data-dir <dir>]'
    );
    process.exit(1);
  }

  const service = createPersistentService();
  let exitCode = 0;
  try {
    const targetPaths = targets.map((t) => service.platformServices.resolveRealPathSafe(t));
    const workspaceFlag = parseFlagValue('--workspace', null);
    const workspacePaths = workspaceFlag
      ? [path.resolve(workspaceFlag)]
      : Array.from(new Set(targetPaths.map((p) => path.dirname(p))));

    const state = await service.scanAndAnalyze({
      bundlePath: parseFlagValue('--app', null),
      additionalWorkspacePaths: workspacePaths
    });

    const selected = [];
    for (const targetPath of targetPaths) {
      const art = state.artifacts.find((a) => a.canonicalPath === targetPath);
      if (art) {
        selected.push(art);
      } else {
        console.error(`Not found in scan (missing, unreadable, symlink, or outside scan roots): ${targetPath}`);
        exitCode = 1;
      }
    }
    if (selected.length === 0) {
      return 1;
    }

    const allowHighRisk = hasFlag('--allow-high-risk');
    const ids = selected.map((a) => a.id);
    const review = service.prepareCleanupReview(ids, allowHighRisk);

    console.log(`Operation: ${review.operationLabel}`);
    console.log(`Quarantine Vault: ${review.quarantineVaultLocation}`);
    for (const item of review.eligibleItems) {
      console.log(
        ` ELIGIBLE [${item.riskCategory}] [${item.provenanceConfidence}] ${item.canonicalPath} (${item.sizeBytes} B)`
      );
      console.log(`          ${item.explanation}`);
      for (const warning of item.warnings) {
        console.log(`          WARNING: ${warning}`);
      }
    }
    for (const item of review.blockedItems) {
      console.log(` BLOCKED  [${item.code}] ${item.canonicalPath}`);
      for (const reason of item.reasons) {
        console.log(`          ${reason}`);
      }
    }

    if (!review.confirmationToken) {
      console.log('Nothing is eligible for quarantine.');
      return 1;
    }

    const confirm = parseFlagValue('--confirm', null);
    if (!confirm) {
      console.log(`\nNo files were moved. To proceed, re-run with: --confirm ${review.confirmationToken}`);
      return exitCode;
    }

    const result = service.executeQuarantine({
      artifactIds: ids,
      confirmationToken: confirm,
      allowHighRiskSingleOverride: allowHighRisk
    });
    for (const entry of result.quarantinedEntries) {
      console.log(`QUARANTINED ${entry.originalPath}`);
      console.log(`  entry:    ${entry.id}`);
      console.log(`  manifest: ${entry.manifestPath}`);
    }
    if (result.quarantinedEntries.length === 0) {
      exitCode = 1;
    }
    return exitCode;
  } catch (err) {
    console.error(`Quarantine failed: ${err.message}`);
    return 1;
  } finally {
    service.sqliteStore.close();
  }
}

/**
 * artifact-atlas restore --list
 * artifact-atlas restore <entryId> [--strategy FAIL_IF_EXISTS|RENAME_RESTORED|OVERWRITE_IF_EXPLICIT]
 */
function runCliRestore() {
  const service = createPersistentService();
  try {
    if (hasFlag('--list')) {
      const entries = service.sqliteStore.listQuarantineEntries();
      if (entries.length === 0) {
        console.log('Quarantine Vault is empty.');
      }
      for (const entry of entries) {
        console.log(`${entry.id}  [${entry.status}]  ${entry.originalPath} (${entry.sizeBytes} B)`);
      }
      return 0;
    }

    const entryId = positionalArgs()[0];
    if (!entryId) {
      console.error(
        'Usage: artifact-atlas restore <entryId> [--strategy FAIL_IF_EXISTS|RENAME_RESTORED|OVERWRITE_IF_EXPLICIT] [--data-dir <dir>]\n       artifact-atlas restore --list'
      );
      return 1;
    }
    const result = service.restoreQuarantineEntry({
      entryId,
      conflictStrategy: parseFlagValue('--strategy', RestoreConflictStrategy.FAIL_IF_EXISTS)
    });
    console.log(`RESTORED ${result.restoredToPath}`);
    if (result.displacedEntry) {
      console.log(
        `  The file previously at that path was moved to quarantine (entry ${result.displacedEntry.id}).`
      );
    }
    return 0;
  } catch (err) {
    console.error(`Restore failed: ${err.message}`);
    return 1;
  } finally {
    service.sqliteStore.close();
  }
}

/**
 * artifact-atlas leftovers --app claude|codex|cursor --read-home
 *                          [--session <id>] [--project <dir>] [--details] [--json] [--unused-days 30|90|180]
 *
 * What an AI app left on disk, for a chat with that app (the repo's skill runs it). Read only:
 * the scan runs in memory and writes nothing. Reading the real home folder needs --read-home,
 * which the agent passes only after the user said yes (AGENTS.md rule 7). Project and
 * dependency folders are not walked. Numbers only unless --details; never prompt text.
 */
async function runCliLeftovers() {
  const detected = process.env.CLAUDECODE ? 'claude' : process.env.CODEX_HOME || process.env.CODEX_SANDBOX ? 'codex' : null;
  const appId = String(parseFlagValue('--app', detected || '')).toLowerCase();
  if (!LEFTOVER_APPS.includes(appId)) {
    console.error(`Usage: artifact-atlas leftovers --app ${LEFTOVER_APPS.join('|')} --read-home [--session <id>] [--project <dir>] [--details] [--json]`);
    return 1;
  }
  const homeFlag = parseFlagValue('--home', null);
  const realPath = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  // The user's own home folder, however it is named, is read only after they said yes
  const readsRealHome = !homeFlag || realPath(homeFlag) === realPath(os.homedir());
  if (readsRealHome && !hasFlag('--read-home')) {
    console.error(
      'Artifact Atlas reads this app\'s folders in your home folder (for Claude Code also its folder in the temp folder): file names, sizes and dates, and the app\'s session records ' +
        'for their structure only (session IDs, times, tool names, file paths). It never prints or stores conversation text.\n' +
        'Ask the user first, then run the same command with --read-home.'
    );
    return 2;
  }
  // A substitution the host did not fill in ("${CLAUDE_SESSION_ID}", an empty value, or the
  // next flag taken as the value) is no session
  const rawSession = parseFlagValue('--session', null);
  const sessionId = rawSession && !rawSession.includes('$') && !rawSession.startsWith('--') ? rawSession.trim() || null : null;
  const asked = Number(parseFlagValue('--unused-days', 30));
  const unusedDays = [30, 90, 180].includes(asked) ? asked : 30;

  // In memory: nothing is written to the app's index, its scan history or its Quarantine
  const service = new ArtifactAtlasService({
    homeDir: homeFlag || undefined,
    platform: parseFlagValue('--platform', null) || undefined
  });
  try {
    await service.scanAndAnalyze({ bundlePath: `${KNOWN_APP_PREFIX}${appId}` });
    const summary = summarizeLeftovers(service.activeState, {
      sessionId,
      projectDir: sessionId ? null : parseFlagValue('--project', null),
      details: hasFlag('--details'),
      unusedDays,
      homeDir: service.platformServices.homeDir
    });
    console.log(hasFlag('--json') ? JSON.stringify(summary, null, 2) : formatLeftovers(summary, { ascii: hasFlag('--ascii') }));
    return 0;
  } catch (err) {
    console.error(`Could not read the leftovers: ${err.message}`);
    return 1;
  } finally {
    service.sqliteStore.close();
  }
}

// Commands that end by themselves; what they return is the exit code
const COMMANDS = {
  demo: runVerticalSliceDemo,
  scan: runCliScan,
  leftovers: runCliLeftovers,
  quarantine: runCliQuarantine,
  restore: runCliRestore
};

if (command === 'serve') {
  runServe();
} else if (command === 'live') {
  runLive();
} else if (command === 'check') {
  runCheck().catch((err) => {
    console.error(`The check did not finish: ${err.message}`);
    process.exit(1);
  });
} else if (Object.hasOwn(COMMANDS, command)) {
  process.exitCode = await COMMANDS[command]();
} else {
  console.error(`Unknown command '${command}'. Supported: serve, ${Object.keys(COMMANDS).join(', ')}`);
  process.exit(1);
}
