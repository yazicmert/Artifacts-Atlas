import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { parseVersion } from './update-check.js';

/**
 * Installs a newer release in place of the running application, when the user asks for it.
 *
 * Steps, each of which must succeed before the next:
 *   1. Download SHA256SUMS.txt and the release ZIP from the project's GitHub release.
 *   2. Check the ZIP against the published SHA-256 digest.
 *   3. Unpack it into a private staging folder and check that it is this application
 *      (bundle identifier), the expected version, that its code signature is intact, and that
 *      it was signed by the same developer as every release (RELEASE_TEAM_ID).
 *   4. Hand over to a small helper that waits for the app to quit, swaps the bundle,
 *      and starts the new version. If the swap fails, the old bundle is put back.
 *
 * Nothing about the user or their files is sent. The release must match the digest published
 * with it, over HTTPS to GitHub, and pass its own code signature check. Nothing is installed
 * without a click.
 */

export const APP_BUNDLE_ID = 'com.artifactatlas.desktop';
// The Apple developer team every release is signed by. The digest comes from the same place as the
// ZIP, so whoever could replace one could replace both; this signature they could not make.
// Changing it locks every installed copy out of updates: such a release needs a new download.
export const RELEASE_TEAM_ID = 'DU73MY9K45';
/** Apple's own requirement for an app signed with a Developer ID, for this app and this team. */
export const RELEASE_REQUIREMENT = [
  'anchor apple generic',
  `identifier "${APP_BUNDLE_ID}"`,
  'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
  'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
  `certificate leaf[subject.OU] = "${RELEASE_TEAM_ID}"`
].join(' and ');
export const ZIP_ASSET_NAME = 'ArtifactAtlas-macOS.zip';
export const SUMS_ASSET_NAME = 'SHA256SUMS.txt';
const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/yazicmert/Artifacts-Atlas/releases/download/';
const ALLOWED_FINAL_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);
const MAX_ZIP_BYTES = 400 * 1024 * 1024;

/** The .app bundle this backend runs inside, or null when run from source. */
export function findRunningAppBundle(modulePath) {
  const at = String(modulePath || '').search(/\.app[\\/]Contents[\\/]Resources[\\/]/);
  return at < 0 ? null : modulePath.slice(0, at + 4);
}

/**
 * Whether the running copy can be replaced in place. Returns { ok, reason }.
 * A copy run from the disk image, from a quarantine translocation, or from a folder the user
 * cannot write to has to be updated by hand.
 */
export function canInstallInPlace({
  appBundlePath,
  platform = process.platform,
  stagingBase = os.tmpdir(),
  writable = (p) => {
    try {
      fs.accessSync(p, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}) {
  if (platform !== 'darwin') return { ok: false, reason: 'NOT_MACOS' };
  if (!appBundlePath) return { ok: false, reason: 'NOT_PACKAGED' };
  if (appBundlePath.includes('/AppTranslocation/')) return { ok: false, reason: 'TRANSLOCATED' };
  if (appBundlePath.startsWith('/Volumes/')) return { ok: false, reason: 'RUNNING_FROM_DISK_IMAGE' };
  // The helper swaps only the bundle's Contents, so the bundle keeps its place and the Dock's
  // item: that needs the bundle and its Contents to be writable, not the folder holding it.
  // A folder the user cannot write to (Applications, for a standard account) is fine as long
  // as the staging folder is on the same volume, where Contents can be moved rather than copied.
  if (!writable(appBundlePath) || !writable(path.join(appBundlePath, 'Contents'))) {
    return { ok: false, reason: 'FOLDER_NOT_WRITABLE' };
  }
  if (!writable(path.dirname(appBundlePath))) {
    try {
      if (fs.statSync(appBundlePath).dev !== fs.statSync(stagingBase).dev) return { ok: false, reason: 'FOLDER_NOT_WRITABLE' };
    } catch {
      return { ok: false, reason: 'FOLDER_NOT_WRITABLE' };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Where an update is installed. Normally that is the running copy. A copy that cannot be
 * replaced where it is (opened from the disk image, from a quarantine translocation, or in a
 * folder the user cannot write to) is installed into the Applications folder instead, or into
 * the user's own Applications folder when that one is not writable.
 * Returns { ok, reason, targetPath, relocates }.
 */
export function resolveInstallTarget({
  appBundlePath,
  platform = process.platform,
  homeDir = os.homedir(),
  systemApplicationsDir = '/Applications',
  originalBundlePath = null
}) {
  const inPlace = canInstallInPlace({ appBundlePath, platform });
  if (inPlace.ok) {
    return { ok: true, reason: null, targetPath: appBundlePath, relocates: false };
  }
  // Opened from where it was downloaded, macOS runs the app from a read-only copy. The copy
  // the user opened (the one the Dock keeps) is replaced where it is, when the app says where
  // it is and that folder is really this app and can be written to.
  if (inPlace.reason === 'TRANSLOCATED') {
    const original = translocatedOriginal(originalBundlePath);
    if (original) return { ok: true, reason: null, targetPath: original, relocates: false };
  }
  if (inPlace.reason === 'NOT_MACOS' || inPlace.reason === 'NOT_PACKAGED') {
    return { ok: false, reason: inPlace.reason, targetPath: null, relocates: false };
  }
  const writable = (target) => {
    try {
      fs.accessSync(target, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  for (const dir of [systemApplicationsDir, path.join(homeDir, 'Applications')]) {
    const targetPath = path.join(dir, 'ArtifactAtlas.app');
    if (targetPath === appBundlePath) {
      continue; // This is the copy that could not be replaced
    }
    const dirExists = fs.existsSync(dir);
    // The user's own Applications folder may not exist yet; it is created on install
    const dirUsable = dirExists ? writable(dir) : dir.startsWith(homeDir + path.sep) && writable(homeDir);
    const existing = fs.lstatSync(targetPath, { throwIfNoEntry: false });
    if (dirUsable && (!existing || (existing.isDirectory() && writable(targetPath)))) {
      return { ok: true, reason: inPlace.reason, targetPath, relocates: true };
    }
  }
  return { ok: false, reason: inPlace.reason, targetPath: null, relocates: false };
}

/**
 * The copy a translocated app was opened from, as the Mac app read it from the system
 * (SecTranslocateCreateOriginalPathForURL), or null unless it is an absolute path to a real
 * .app folder (not a link), outside any disk image or translocation, whose Info.plist names
 * this app's bundle identifier, and which can be replaced where it is.
 */
export function translocatedOriginal(candidate) {
  const value = typeof candidate === 'string' ? candidate : '';
  if (!value || !path.isAbsolute(value) || path.normalize(value) !== value.replace(/\/+$/, '')) return null;
  if (!/\.app$/.test(value) || value.includes('/AppTranslocation/') || value.startsWith('/Volumes/')) return null;
  const stat = fs.lstatSync(value, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  try {
    const plist = fs.readFileSync(path.join(value, 'Contents', 'Info.plist'), 'utf8');
    const id = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
    if (!id || id[1] !== APP_BUNDLE_ID) return null;
  } catch {
    return null;
  }
  return canInstallInPlace({ appBundlePath: value, platform: 'darwin' }).ok ? value : null;
}

/**
 * The copy of this app in an Applications folder other than the running one, as
 * { path, version }, or null. Used to tell someone running the disk image's copy that the
 * Dock should keep the installed one. Only its Info.plist is read (a real .app folder, not a
 * link, with this app's bundle identifier); it is never opened.
 */
export function installedCopy({ appBundlePath, homeDir = os.homedir(), systemApplicationsDir = '/Applications' }) {
  for (const dir of [systemApplicationsDir, path.join(homeDir, 'Applications')]) {
    const candidate = path.join(dir, 'ArtifactAtlas.app');
    if (candidate === appBundlePath) continue;
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) continue;
    try {
      const xml = fs.readFileSync(path.join(candidate, 'Contents', 'Info.plist'), 'utf8');
      if (plistString(xml, 'CFBundleIdentifier') !== APP_BUNDLE_ID) continue;
      return { path: candidate, version: plistString(xml, 'CFBundleShortVersionString') };
    } catch {
      // Not readable: not offered
    }
  }
  return null;
}

/**
 * Copies of this app on disk images that are still mounted, as [{ volume, path, version }].
 * Only volumes named like this app's disk image ("Artifact Atlas", "Artifact Atlas 1", …) are
 * looked at, so no other volume (a network share, another disk) is touched. Each is a real
 * .app folder (not a link) whose Info.plist names this app's bundle identifier; it is never
 * opened, and the disk image is never ejected by the app.
 */
export function mountedDiskImageCopies({ volumesDir = '/Volumes', limit = 8 } = {}) {
  let names;
  try {
    names = fs.readdirSync(volumesDir);
  } catch {
    return [];
  }
  const copies = [];
  for (const volume of names.filter((name) => /^Artifact Atlas( \d+)?$/.test(name)).sort()) {
    if (copies.length >= limit) break;
    const mount = path.join(volumesDir, volume);
    const mountStat = fs.lstatSync(mount, { throwIfNoEntry: false });
    if (!mountStat || !mountStat.isDirectory()) continue;
    const bundle = path.join(mount, 'ArtifactAtlas.app');
    const stat = fs.lstatSync(bundle, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) continue;
    try {
      const xml = fs.readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
      if (plistString(xml, 'CFBundleIdentifier') !== APP_BUNDLE_ID) continue;
      copies.push({ volume, path: bundle, version: plistString(xml, 'CFBundleShortVersionString') });
    } catch {
      // Not readable: not reported
    }
  }
  return copies;
}

/** Download URLs for a version. Only the project's own release path is ever used. */
export function releaseAssetUrls(version, assetName = ZIP_ASSET_NAME) {
  const parsed = parseVersion(version);
  if (!parsed) return null;
  const tag = `v${parsed.join('.')}`;
  return {
    zipUrl: `${RELEASE_DOWNLOAD_PREFIX}${tag}/${assetName}`,
    sumsUrl: `${RELEASE_DOWNLOAD_PREFIX}${tag}/${SUMS_ASSET_NAME}`
  };
}

/** The digest SHA256SUMS.txt lists for a file name, or null. */
export function digestFromSums(sumsText, fileName) {
  for (const line of String(sumsText || '').split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match && match[2].trim() === fileName) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

async function fetchChecked(url, fetchImpl) {
  if (!url.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
    throw new Error('UPDATE_URL_NOT_ALLOWED');
  }
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': 'ArtifactAtlas-updater' },
    signal: AbortSignal.timeout(5 * 60 * 1000)
  });
  // GitHub redirects release downloads to its own storage hosts; nothing else is accepted
  const finalHost = new URL(response.url || url).hostname;
  if (!ALLOWED_FINAL_HOSTS.has(finalHost)) {
    throw new Error('UPDATE_HOST_NOT_ALLOWED');
  }
  if (!response.ok) {
    throw new Error(`UPDATE_DOWNLOAD_HTTP_${response.status}`);
  }
  return response;
}

/**
 * Downloads the release ZIP for `version` into `stagingDir` and verifies its digest.
 * Returns the path of the verified ZIP.
 */
export async function downloadVerifiedRelease({ version, stagingDir, fetchImpl = globalThis.fetch, onProgress = null, assetName = ZIP_ASSET_NAME }) {
  const urls = releaseAssetUrls(version, assetName);
  if (!urls) throw new Error('UPDATE_VERSION_INVALID');

  const sumsText = await (await fetchChecked(urls.sumsUrl, fetchImpl)).text();
  const expected = digestFromSums(sumsText, assetName);
  if (!expected) throw new Error('UPDATE_DIGEST_MISSING');

  const response = await fetchChecked(urls.zipUrl, fetchImpl);
  const total = Number(response.headers?.get?.('content-length') || 0);
  if (total > MAX_ZIP_BYTES) throw new Error('UPDATE_TOO_LARGE');

  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  const zipPath = path.join(stagingDir, assetName);
  const hash = crypto.createHash('sha256');
  const file = fs.openSync(zipPath, 'w', 0o600);
  let received = 0;
  try {
    for await (const chunk of response.body) {
      const buf = Buffer.from(chunk);
      received += buf.length;
      if (received > MAX_ZIP_BYTES) throw new Error('UPDATE_TOO_LARGE');
      hash.update(buf);
      fs.writeSync(file, buf);
      if (onProgress) onProgress({ received, total });
    }
  } finally {
    fs.closeSync(file);
  }

  const actual = hash.digest('hex');
  if (actual !== expected) {
    fs.rmSync(zipPath, { force: true });
    throw new Error('UPDATE_DIGEST_MISMATCH');
  }
  return zipPath;
}

function plistString(xml, key) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml);
  return match ? match[1] : null;
}

/**
 * Unpacks a verified ZIP and checks that it holds this application at the expected version
 * with an intact code signature made by the developer of every release. Returns the staged
 * bundle path. macOS only. `requirement` is null only in scripts/test-self-update-macos.sh, whose
 * builds have no certificate; the app never passes it.
 */
export function stageVerifiedBundle({ zipPath, stagingDir, expectedVersion, requirement = RELEASE_REQUIREMENT, run = execFileSync }) {
  const unpackDir = path.join(stagingDir, 'unpacked');
  fs.rmSync(unpackDir, { recursive: true, force: true });
  fs.mkdirSync(unpackDir, { recursive: true, mode: 0o700 });
  run('/usr/bin/ditto', ['-x', '-k', zipPath, unpackDir], { stdio: 'ignore' });

  const stagedBundle = path.join(unpackDir, 'ArtifactAtlas.app');
  const stat = fs.lstatSync(stagedBundle, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory()) throw new Error('UPDATE_BUNDLE_MISSING');

  const plist = fs.readFileSync(path.join(stagedBundle, 'Contents', 'Info.plist'), 'utf8');
  if (plistString(plist, 'CFBundleIdentifier') !== APP_BUNDLE_ID) {
    throw new Error('UPDATE_BUNDLE_ID_MISMATCH');
  }
  const stagedVersion = plistString(plist, 'CFBundleShortVersionString');
  const want = parseVersion(expectedVersion);
  const got = parseVersion(stagedVersion);
  if (!want || !got || want.join('.') !== got.join('.')) {
    throw new Error('UPDATE_VERSION_MISMATCH');
  }
  // Fails if any file in the bundle was altered after it was signed
  const codesign = (args, reason) => {
    try {
      run('/usr/bin/codesign', ['--verify', ...args, stagedBundle], { stdio: 'ignore' });
    } catch {
      throw new Error(reason);
    }
  };
  codesign(['--deep', '--strict'], 'UPDATE_SIGNATURE_BROKEN');
  // And unless the same developer signed it: anyone can make a signature that is intact
  if (requirement !== null) codesign(['--strict', `-R=${requirement}`], 'UPDATE_SIGNED_BY_SOMEONE_ELSE');
  return stagedBundle;
}

/**
 * The helper that swaps the bundle once the app has quit. It only ever touches the app
 * bundle and the staging folder, keeps the old version until the new one is in place, and
 * restores it if the swap fails. A copy replaced where it is keeps its bundle folder (only
 * its Contents are swapped), so the Dock does not follow the old version into the staging
 * folder and show the app twice.
 */
export function swapScript() {
  return `#!/bin/bash
# Artifact Atlas update helper. Arguments: where to install, staged bundle, app pid,
# staging dir, relaunch(1|0), and the running copy when it is not the one being replaced
APP="$1"; NEW="$2"; APP_PID="$3"; STAGING="$4"; RELAUNCH="$5"
LOG="$STAGING/update.log"
exec >>"$LOG" 2>&1
echo "update started $(date)"

# The app folder may carry another name (a second download becomes "ArtifactAtlas 2.app")
case "$APP" in /*.app) ;; *) echo "refusing: unexpected app path"; exit 2;; esac
echo "installing into: $APP"
echo "running copy: \${6:-$APP}"
case "$NEW" in "$STAGING"/*/ArtifactAtlas.app) ;; *) echo "refusing: unexpected staged path"; exit 2;; esac
[ -d "$NEW" ] || { echo "staged bundle missing"; exit 2; }

# Ask the app to quit, then wait for it
kill -TERM "$APP_PID" 2>/dev/null
for _ in $(seq 1 150); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.1; done
kill -KILL "$APP_PID" 2>/dev/null
sleep 0.3

BACKUP="$STAGING/previous/ArtifactAtlas.app"
rm -rf "$STAGING/previous"; mkdir -p "$STAGING/previous"
# REOPEN is what to start again if nothing could be installed (the copy that was running)
REOPEN="\${6:-$APP}"
HAD_PREVIOUS=0
STATUS=1
if [ -d "$APP/Contents" ] && [ ! -L "$APP" ] && [ "$(stat -f %d "$APP")" = "$(stat -f %d "$STAGING")" ]; then
  # Replaced where it is: only its Contents are swapped, so the bundle keeps its path and
  # identity and the Dock's kept item and Launch Services still point at it
  mkdir -p "$BACKUP"
  if ! mv "$APP/Contents" "$BACKUP/Contents"; then
    echo "failed: could not move the installed copy aside"
    [ "$RELAUNCH" = "1" ] && /usr/bin/open "$REOPEN"
    exit 1
  fi
  if mv "$NEW/Contents" "$APP/Contents"; then
    echo "installed"
    STATUS=0
    REOPEN="$APP"
  else
    echo "failed: copy failed, restoring the previous version"
    [ -e "$APP/Contents" ] && rm -rf "$APP/Contents"
    mv "$BACKUP/Contents" "$APP/Contents"
  fi
else
  echo "replacing the whole bundle (no Contents to swap, or another volume)"
  if [ -e "$APP" ]; then
    HAD_PREVIOUS=1
    if ! mv "$APP" "$BACKUP"; then
      echo "failed: could not move the installed copy aside"
      [ "$RELAUNCH" = "1" ] && /usr/bin/open "$REOPEN"
      exit 1
    fi
  else
    mkdir -p "$(dirname "$APP")"
  fi
  if /usr/bin/ditto "$NEW" "$APP"; then
    echo "installed"
    STATUS=0
    REOPEN="$APP"
  else
    echo "failed: copy failed, restoring the previous version"
    rm -rf "$APP"
    [ "$HAD_PREVIOUS" = "1" ] && mv "$BACKUP" "$APP"
  fi
fi
if [ "$STATUS" = "0" ]; then
  # The previous version is gone before the new one starts, so nothing else answers to its name
  rm -rf "$STAGING/previous" "$STAGING/unpacked" "$STAGING/${ZIP_ASSET_NAME}"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null
fi
[ "$RELAUNCH" = "1" ] && /usr/bin/open "$REOPEN"
echo "update finished with status $STATUS"
exit $STATUS
`;
}

/** Starts the swap helper detached from this process, which is about to be stopped. */
/**
 * Quits this app and opens it again, so macOS applies a privacy permission (Full Disk Access)
 * the user has just turned on. Only this app's own bundle is opened, after it has quit; nothing
 * else is started. A detached helper asks the app to quit, waits for it, then opens the bundle.
 */
export function launchReopen({ appBundlePath, appPid, spawnImpl = spawn }) {
  if (typeof appBundlePath !== 'string' || !/^\/.+\.app$/.test(appBundlePath)) throw new Error('NOT_PACKAGED');
  const pid = Number(appPid);
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('NO_APP_PROCESS');
  const script =
    'kill -TERM "$1" 2>/dev/null; ' +
    'for _ in $(seq 1 150); do kill -0 "$1" 2>/dev/null || break; sleep 0.1; done; ' +
    'kill -0 "$1" 2>/dev/null && exit 1; sleep 0.3; /usr/bin/open "$2"';
  const child = spawnImpl('/bin/bash', ['-c', script, 'atlas-reopen', String(pid), appBundlePath], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
}

export function launchSwap({ appBundlePath, stagedBundle, appPid, stagingDir, relaunch = true, runningBundlePath = null }) {
  const scriptPath = path.join(stagingDir, 'swap.sh');
  fs.writeFileSync(scriptPath, swapScript(), { mode: 0o700 });
  const child = spawn(
    '/bin/bash',
    [scriptPath, appBundlePath, stagedBundle, String(appPid), stagingDir, relaunch ? '1' : '0', runningBundlePath || appBundlePath],
    { detached: true, stdio: 'ignore' }
  );
  child.unref();
  return scriptPath;
}

/**
 * Why the last update attempt did not finish, read from the helper's own log, or null when
 * it finished or left no log. Only the helper's "failed:" and "refusing:" lines are returned.
 */
export function readSwapFailure(stagingDir) {
  try {
    // Windows PowerShell writes the log with a byte-order mark
    const log = fs.readFileSync(path.join(stagingDir, 'update.log'), 'utf8').replace(/^\ufeff/, '');
    if (/update finished with status 0/.test(log)) return null;
    const lines = log.split(/\r?\n/).filter((line) => /^(failed|refusing): /.test(line));
    return lines.length > 0 ? lines[lines.length - 1].replace(/^(failed|refusing): /, '') : 'the installer stopped before it finished';
  } catch {
    return null;
  }
}

/** A private folder for one update attempt. */
export function createStagingDir(baseDir = os.tmpdir()) {
  return fs.mkdtempSync(path.join(baseDir, 'artifact-atlas-update-'));
}
