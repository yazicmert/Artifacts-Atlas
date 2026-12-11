// Prints how Node on Windows sees a WSL distribution's files through \\wsl.localhost and \\wsl$:
// whether the distributions are listed, what lstat, realpath and links look like there, and what
// Artifact Atlas's own path checks and a scan make of a Linux home. Used in CI to check the WSL
// reader against a real distribution, not only fixtures. Reads names, file details and the
// fixture's own session records only; nothing in the distribution is run.
import fs from 'node:fs';
import path from 'node:path';
import { PlatformServices } from '../src/platform/platform-services.js';

const [distro = 'Probe', user = 'dev'] = process.argv.slice(2);
const out = (label, value) => console.log(`${label}: ${JSON.stringify(value)}`);
const attempt = (label, fn) => {
  try {
    out(label, fn());
  } catch (err) {
    out(label, { error: err.code || err.message });
  }
};
const statInfo = (p, opts = {}) => {
  const st = fs.lstatSync(p, opts);
  return {
    file: st.isFile(), dir: st.isDirectory(), link: st.isSymbolicLink(),
    size: String(st.size), blocks: String(st.blocks), blksize: String(st.blksize),
    nlink: String(st.nlink), dev: String(st.dev), ino: String(st.ino), mode: Number(st.mode).toString(8),
    mtime: st.mtime.toISOString(), birthtime: st.birthtime.toISOString()
  };
};

for (const server of ['\\\\wsl.localhost\\', '\\\\wsl$\\']) {
  attempt(`readdir ${server}`, () => fs.readdirSync(server));
  attempt(`lstat ${server}`, () => statInfo(server));
}
for (const server of ['\\\\wsl.localhost', '\\\\wsl$']) {
  const root = `${server}\\${distro}\\`;
  attempt(`readdir ${root}`, () => fs.readdirSync(root).sort());
  attempt(`parse root ${root}home`, () => path.parse(`${root}home`));
}

const home = `\\\\wsl.localhost\\${distro}\\home\\${user}`;
attempt('readdir home', () => fs.readdirSync(home, { withFileTypes: true }).map((d) => `${d.name}${d.isDirectory() ? '/' : d.isSymbolicLink() ? '@' : ''}`).sort());
for (const rel of ['.claude', '.claude/projects', 'note.txt', 'hard.txt', 'link-inside', 'link-etc', 'dir-link', 'big.bin', 'sparse.bin']) {
  const p = path.join(home, rel);
  attempt(`lstat ${rel}`, () => statInfo(p));
  attempt(`lstat bigint ${rel}`, () => { const s = fs.lstatSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; });
  attempt(`realpath ${rel}`, () => fs.realpathSync(p));
  attempt(`realpath.native ${rel}`, () => fs.realpathSync.native(p));
  attempt(`readlink ${rel}`, () => fs.readlinkSync(p));
}
attempt('read note.txt', () => fs.readFileSync(path.join(home, 'note.txt'), 'utf8').trim());

const ps = new PlatformServices({ homeDir: home, platform: 'darwin', liveHome: false });
out('platform homeDir', ps.homeDir);
attempt('protected home', () => ps.isProtectedSystemPath(home));
attempt('protected .ssh', () => ps.isProtectedSystemPath(path.join(home, '.ssh')));
attempt('protected etc', () => ps.isProtectedSystemPath(`\\\\wsl.localhost\\${distro}\\etc`));
attempt('inspect note.txt', () => { const r = ps.inspectEntry(path.join(home, 'note.txt'), [home]); return { allowed: r.allowed, reason: r.reason, canonicalPath: r.canonicalPath, key: r.physicalInodeKey }; });
attempt('inspect link-etc', () => { const r = ps.inspectEntry(path.join(home, 'link-etc'), [home]); return { allowed: r.allowed, reason: r.reason, realTarget: r.realTarget }; });
attempt('inspect link-inside', () => { const r = ps.inspectEntry(path.join(home, 'link-inside'), [home]); return { allowed: r.allowed, reason: r.reason, realTarget: r.realTarget }; });
attempt('claudeConfigHomes', () => ps.claudeConfigHomes());

const t0 = Date.now();
let files = 0;
const walk = (dir) => {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p);
    else { fs.lstatSync(p); files += 1; }
  }
};
attempt('walk .claude', () => { walk(path.join(home, '.claude')); return { files, ms: Date.now() - t0 }; });
