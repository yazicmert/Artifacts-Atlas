#!/bin/bash
# End-to-end check of the in-place updater on macOS, using the freshly built bundle and ZIP
# in dist/. No network is used: the "download" is the local ZIP, and the "running app" is a
# sleep process. Verifies that the staged bundle is checked, the swap replaces the installed
# copy, and that a bad request leaves the installed copy untouched.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DIST_DIR/ArtifactAtlas.app/Contents/Info.plist")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> [Update 1/5] Installing a copy of $VERSION to replace..."
mkdir -p "$WORK/Applications" "$WORK/staging"
/usr/bin/ditto "$DIST_DIR/ArtifactAtlas.app" "$WORK/Applications/ArtifactAtlas.app"
touch "$WORK/Applications/ArtifactAtlas.app/Contents/OLD_COPY_MARKER"
# The Dock and Launch Services know the bundle by its folder: it must stay the same folder
BUNDLE_INODE="$(stat -f %i "$WORK/Applications/ArtifactAtlas.app")"
cp "$DIST_DIR/ArtifactAtlas-macOS.zip" "$WORK/staging/ArtifactAtlas-macOS.zip"

# A release is signed with the project's Developer ID and must pass the app's own check; a build
# without the certificate must be refused by it, and only then is tested without it
TEAM="$(sed -n "s/^export const RELEASE_TEAM_ID = '\([A-Z0-9]*\)';$/\1/p" "$ROOT_DIR/src/platform/self-update.js")"
SIGNED=0
SIGNER="$(/usr/bin/codesign --display --verbose=2 "$DIST_DIR/ArtifactAtlas.app" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
if [ "$SIGNER" = "$TEAM" ]; then SIGNED=1; fi
[ -n "$TEAM" ] || { echo "ERROR: no release team in self-update.js"; exit 1; }
if [ "$(cat "$DIST_DIR/.signing" 2>/dev/null)" = "notarized" ] && [ "$SIGNED" -ne 1 ]; then echo "ERROR: signed by another team than the app expects ($TEAM)"; exit 1; fi
export SIGNED

sleep 300 &
FAKE_APP_PID=$!

echo "==> [Update 2/5] Staging the ZIP and checking identifier, version and signature..."
( cd "$ROOT_DIR" && node --input-type=module -e "
  import { stageVerifiedBundle, launchSwap } from './src/platform/self-update.js';
  const [staging, app, pid, version] = process.argv.slice(1);
  let refused = false;
  try { stageVerifiedBundle({ zipPath: staging + '/ArtifactAtlas-macOS.zip', stagingDir: staging, expectedVersion: '99.0.0' }); }
  catch (err) { refused = /UPDATE_VERSION_MISMATCH/.test(err.message); }
  if (!refused) { console.error('a wrong version was not refused'); process.exit(1); }
  const request = { zipPath: staging + '/ArtifactAtlas-macOS.zip', stagingDir: staging, expectedVersion: version };
  const signed = process.env.SIGNED === '1';
  if (!signed) {
    let reason = null;
    try { stageVerifiedBundle(request); } catch (err) { reason = err.message; }
    if (reason !== 'UPDATE_SIGNED_BY_SOMEONE_ELSE') { console.error('a build the project did not sign was not refused:', reason); process.exit(1); }
  }
  console.log(signed ? '    signed by the project, accepted by the installed app' : '    not signed by the project, refused by the installed app');
  const staged = stageVerifiedBundle({ ...request, ...(signed ? {} : { requirement: null }) });
  launchSwap({ appBundlePath: app, stagedBundle: staged, appPid: Number(pid), stagingDir: staging, relaunch: false });
" "$WORK/staging" "$WORK/Applications/ArtifactAtlas.app" "$FAKE_APP_PID" "$VERSION" )

echo "==> [Update 3/5] Waiting for the swap helper..."
for _ in $(seq 1 300); do
  grep -q "update finished" "$WORK/staging/update.log" 2>/dev/null && break
  sleep 0.1
done
cat "$WORK/staging/update.log"
grep -q "update finished with status 0" "$WORK/staging/update.log"

if kill -0 "$FAKE_APP_PID" 2>/dev/null; then echo "ERROR: the running app was not stopped"; exit 1; fi
if [ -e "$WORK/Applications/ArtifactAtlas.app/Contents/OLD_COPY_MARKER" ]; then echo "ERROR: the old copy is still installed"; exit 1; fi
if [ "$(stat -f %i "$WORK/Applications/ArtifactAtlas.app")" != "$BUNDLE_INODE" ]; then echo "ERROR: the bundle folder was replaced, not updated in place"; exit 1; fi
/usr/bin/codesign --verify --deep --strict "$WORK/Applications/ArtifactAtlas.app"
if [ -e "$WORK/staging/previous" ]; then echo "ERROR: the previous copy was not cleaned up"; exit 1; fi

echo "==> [Update 4/5] A request with an unexpected path must change nothing..."
node -e "
  import('$ROOT_DIR/src/platform/self-update.js').then((m) => require('fs').writeFileSync(process.argv[1], m.swapScript(), { mode: 0o700 }));
" "$WORK/swap-check.sh"
sleep 0.5
set +e
/bin/bash "$WORK/swap-check.sh" "$WORK/Applications/ArtifactAtlas.app" "/tmp/NotStaged/ArtifactAtlas.app" 999999 "$WORK/staging" 0
STATUS=$?
set -e
if [ "$STATUS" -ne 2 ]; then echo "ERROR: an unexpected staged path was accepted (status $STATUS)"; exit 1; fi
/usr/bin/codesign --verify --deep --strict "$WORK/Applications/ArtifactAtlas.app"

echo "==> [Update 5/5] A copy that cannot be replaced where it is goes into an Applications folder..."
# The "running" copy sits in a folder that looks like the disk image; the update is installed
# into a new Applications folder that has no copy yet.
mkdir -p "$WORK/fresh/Applications" "$WORK/staging2"
cp "$DIST_DIR/ArtifactAtlas-macOS.zip" "$WORK/staging2/ArtifactAtlas-macOS.zip"
sleep 300 &
FAKE_APP_PID=$!
( cd "$ROOT_DIR" && node --input-type=module -e "
  import { stageVerifiedBundle, launchSwap, resolveInstallTarget } from './src/platform/self-update.js';
  const [staging, appsDir, pid, version] = process.argv.slice(1);
  const target = resolveInstallTarget({ appBundlePath: '/Volumes/Artifact Atlas/ArtifactAtlas.app', platform: 'darwin', systemApplicationsDir: appsDir });
  if (!target.ok || !target.relocates || target.targetPath !== appsDir + '/ArtifactAtlas.app') { console.error('unexpected install target', target); process.exit(1); }
  const staged = stageVerifiedBundle({ zipPath: staging + '/ArtifactAtlas-macOS.zip', stagingDir: staging, expectedVersion: version, ...(process.env.SIGNED === '1' ? {} : { requirement: null }) });
  launchSwap({ appBundlePath: target.targetPath, runningBundlePath: '/Volumes/Artifact Atlas/ArtifactAtlas.app', stagedBundle: staged, appPid: Number(pid), stagingDir: staging, relaunch: false });
" "$WORK/staging2" "$WORK/fresh/Applications" "$FAKE_APP_PID" "$VERSION" )
for _ in $(seq 1 300); do
  grep -q "update finished" "$WORK/staging2/update.log" 2>/dev/null && break
  sleep 0.1
done
cat "$WORK/staging2/update.log"
grep -q "update finished with status 0" "$WORK/staging2/update.log"
/usr/bin/codesign --verify --deep --strict "$WORK/fresh/Applications/ArtifactAtlas.app"

echo "In-place update verified: staged, checked, swapped, installed fresh, and refused when it should be."
