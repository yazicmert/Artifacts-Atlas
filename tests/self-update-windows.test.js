import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findRunningWindowsInstall,
  resolveWindowsInstallTarget,
  checkStagedWindowsPackage,
  windowsSwapScript,
  WINDOWS_ZIP_ASSET_NAME,
  WINDOWS_INSTALL_ENTRIES,
  WINDOWS_UNINSTALL_KEY
} from '../src/platform/self-update-windows.js';
import { releaseAssetUrls } from '../src/platform/self-update.js';

function makePackage(dir, { version = '0.8.0', name = 'artifact-atlas', withExe = true } = {}) {
  const write = (rel, content = 'x') => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  if (withExe) write('ArtifactAtlas.exe', 'MZ');
  write(path.join('runtime', 'node.exe'), 'MZ');
  write(path.join('app', 'src', 'cli.js'), '// cli');
  write(path.join('app', 'src', 'ui', 'server.js'), '// server');
  write(path.join('app', 'package.json'), JSON.stringify({ name, version }));
  return dir;
}

test('WU1. Windows updater: the running install, the install target and the checks that stand in for a signature', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-winupd-')));
  try {
    const install = makePackage(path.join(root, 'ArtifactAtlas'));
    assert.equal(findRunningWindowsInstall(path.join(install, 'app', 'src', 'ui', 'server.js')), install);
    assert.equal(findRunningWindowsInstall(path.join(root, 'basket', 'src', 'ui', 'server.js')), null, 'run from source');

    assert.deepEqual(resolveWindowsInstallTarget({ installDir: install, localAppData: path.join(root, 'local') }), {
      ok: true, reason: null, targetPath: install, relocates: false
    });
    assert.equal(resolveWindowsInstallTarget({ installDir: null }).reason, 'NOT_PACKAGED');

    assert.equal(checkStagedWindowsPackage(install, '0.8.0'), install);
    assert.throws(() => checkStagedWindowsPackage(install, '0.9.0'), /UPDATE_VERSION_MISMATCH/);
    const other = makePackage(path.join(root, 'Other'), { name: 'something-else' });
    assert.throws(() => checkStagedWindowsPackage(other, '0.8.0'), /UPDATE_PACKAGE_NAME_MISMATCH/);
    const partial = makePackage(path.join(root, 'Partial'), { withExe: false });
    assert.throws(() => checkStagedWindowsPackage(partial, '0.8.0'), /UPDATE_PACKAGE_INCOMPLETE/);

    assert.equal(releaseAssetUrls('v0.8.0', 'ArtifactAtlas-Windows.zip').zipUrl, 'https://github.com/yazicmert/Artifacts-Atlas/releases/download/v0.8.0/ArtifactAtlas-Windows.zip');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('WU2. Windows swap helper: only the app\'s own entries, the previous ones kept until done', () => {
  const script = windowsSwapScript();
  assert.deepEqual(WINDOWS_INSTALL_ENTRIES, ['ArtifactAtlas.exe', 'runtime', 'app', 'README.txt', 'LICENSE.txt']);
  assert.match(script, /refusing: unexpected staged path/);
  assert.match(script, /refusing: the install folder does not hold Artifact Atlas/);
  // The old entries are moved aside before the copy, and moved back on failure
  assert.ok(script.indexOf('Move-Item -LiteralPath $Current') < script.indexOf('Copy-Item -LiteralPath $New'));
  assert.match(script, /catch \{[\s\S]*Move-Item -LiteralPath \$Old -Destination \$Target -ErrorAction Stop/);
  // Removals stay inside the staging folder or replace one of the app's own entries
  const removals = script.match(/Remove-Item -LiteralPath [^\n]+/g) || [];
  for (const line of removals) {
    assert.ok(/^Remove-Item -LiteralPath (\$Previous|\$Target|\$Old|\(Join-Path \$Staging '[^']+'\)) /.test(line), line);
  }
  assert.ok(script.includes(`foreach ($Old in @($Previous, (Join-Path $Staging 'unpacked'), (Join-Path $Staging '${WINDOWS_ZIP_ASSET_NAME}')))`));
  assert.match(script, /update finished with status/);
  // What comes after the swap (opening the app again, removing the old copy) cannot end it unsaid
  const after = script.slice(script.indexOf("if ($Relaunch -eq '1')"), script.indexOf('update finished with status'));
  for (const line of after.split('\n').filter((l) => /Start-Process|Remove-Item/.test(l) && !l.trim().startsWith('#'))) assert.match(line, /^\s*try \{.*\} catch \{/, line);
  // A log another program holds for a moment never stops the helper halfway
  assert.match(script, /function Write-Log[\s\S]*?for \(\$try = 0;[\s\S]*?try \{ Add-Content [^\n]*-ErrorAction Stop; return \} catch \{ Start-Sleep/);
});

// Line endings as Git checked them out (CRLF on Windows) do not matter here
const repoFile = (...parts) => fs.readFileSync(path.join(import.meta.dirname, '..', ...parts), 'utf8').replace(/\r\n/g, '\n');

test('WU3. Windows installer: per user, in the folder the updater uses, the same entries, and the data folder left alone', () => {
  const iss = repoFile('packaging', 'windows', 'ArtifactAtlas.iss');
  const setting = (name) => (new RegExp(`^${name}=(.*)$`, 'm').exec(iss) || [])[1];
  // No administrator rights; the folder the updater falls back to (resolveWindowsInstallTarget)
  assert.equal(setting('PrivilegesRequired'), 'lowest');
  assert.equal(setting('DefaultDirName'), '{localappdata}\\Programs\\ArtifactAtlas');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wininst-')));
  try {
    const local = path.join(root, 'local');
    // A copy that cannot be written would be moved to the installer's folder
    const target = resolveWindowsInstallTarget({ installDir: path.join(root, 'nowhere', '\0bad'), localAppData: local });
    assert.equal(target.targetPath, path.join(local, 'Programs', 'ArtifactAtlas'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // The uninstall entry the update helper keeps current is the one the installer writes
  const appId = /^AppId=\{(\{[0-9A-F-]{36}\})$/m.exec(iss)[1];
  assert.equal(WINDOWS_UNINSTALL_KEY, `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${appId}_is1`);
  assert.ok(windowsSwapScript().includes(`$Key = '${WINDOWS_UNINSTALL_KEY}'`));
  // The installer installs exactly the entries the updater replaces
  const installed = Array.from(iss.matchAll(/^Source: "\{#AppFolder\}\\([^"\\*]+)(?:\\\*)?"; DestDir: "\{app\}(?:\\[^"]+)?"/gm), (m) => m[1]);
  assert.deepEqual(installed.sort(), [...WINDOWS_INSTALL_ENTRIES].sort());
  // Removal on uninstall stays inside the app's own folder: never the data folder
  const section = (name) => (new RegExp(`^\\[${name}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, 'm').exec(iss) || [])[1] || '';
  for (const block of [section('UninstallDelete'), section('InstallDelete')]) {
    const names = Array.from(block.matchAll(/Name: "([^"]+)"/g), (m) => m[1]);
    assert.ok(names.length > 0);
    for (const name of names) assert.match(name, /^\{app\}(\\(app|runtime))?$/, name);
  }
  // The launcher's single-instance mutex, so a running copy is closed first
  assert.match(packagingLauncher(), /"Local\\\\ArtifactAtlasDesktop"/);
  assert.equal(setting('AppMutex'), 'Local\\ArtifactAtlasDesktop');
});

function packagingLauncher() {
  return repoFile('packaging', 'windows', 'Launcher.cs');
}

test('WU4. Windows signing runs only in manually started workflows, and only when its secrets are set', () => {
  const build = repoFile('.github', 'workflows', 'macos-build.yml');
  assert.doesNotMatch(build, /WINDOWS_SIGNING_|artifact-signing-action|secrets\./, 'push and pull request builds never see signing secrets');
  for (const file of ['macos-release.yml', 'macos-signing-check.yml']) {
    const workflow = repoFile('.github', 'workflows', file);
    const on = /^on:\n([\s\S]*?)\n(?=\S)/m.exec(workflow)[1];
    assert.match(on, /workflow_dispatch/);
    assert.doesNotMatch(on, /\b(push|pull_request|pull_request_target|schedule|workflow_run)\b/, file);
    // Every signing step waits for the check of its secrets
    const steps = workflow.split(/\n(?=      - name: )/);
    const signing = steps.filter((step) => step.includes('azure/artifact-signing-action'));
    assert.ok(signing.length >= 2, file);
    for (const step of signing) assert.match(step, /if: steps\.winsign\.outputs\.enabled == 'true'/, file);
  }
  const release = repoFile('.github', 'workflows', 'macos-release.yml');
  // The installer is published, listed in SHA256SUMS.txt, and built from the same folder as the ZIP
  assert.match(release, /dist\/ArtifactAtlas-Windows-Setup\.exe \\/);
  assert.match(release, /grep -q '  ArtifactAtlas-Windows-Setup\.exe\$' windows-release\/SHA256SUMS-Windows\.txt/);
  const installer = repoFile('scripts', 'package-windows-installer.ps1');
  assert.match(installer, /\$AppDir = Join-Path \$Dist 'ArtifactAtlas'/);
});
