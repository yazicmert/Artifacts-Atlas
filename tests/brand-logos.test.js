import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SHARED_CACHES } from '../src/graph/shared-caches.js';
import { PROJECT_BULK_DIRECTORIES } from '../src/scanner/folder-walk.js';
import { languageOf } from '../src/insights/written-content.js';
import '../src/ui/public/icons.js';
import { AI_EXTENSIONS } from '../src/discovery/editor-extensions.js';
import { windowCode } from './window-code.js';
import '../src/ui/public/brand-logos.js';

const PUBLIC_DIR = path.resolve('src', 'ui', 'public');
const LOGO_DIR = path.join(PUBLIC_DIR, 'logos');
const SITE_DIR = path.resolve('site');
const Logos = globalThis.AtlasLogos;

// The marks of the applications and systems the site names, added at the owner's request; it gets no others.
const SITE_APP_LOGOS = ['claude', 'claudecode', 'cursor', 'githubcopilot', 'googlegemini', 'lmstudio', 'ollama', 'perplexity', 'trae', 'windsurf', 'zedindustries', 'visualstudiocode', 'codex', 'apple', 'windows11', 'antigravity', 'cline', 'goose', 'kilocode', 'kiro', 'openai', 'opencode', 'qwen', 'roocode', 'amp', 'cherrystudio', 'codebuddy', 'grok', 'hermesagent', 'junie', 'kimi', 'mistralai', 'openclaw', 'openhands', 'pi', 'qoder', 'warp'];

function appLogoSlugs() {
  const source = fs.readFileSync(path.join(PUBLIC_DIR, 'icons.js'), 'utf8');
  const block = source.slice(source.indexOf('var APP_LOGOS'), source.indexOf('];', source.indexOf('var APP_LOGOS')));
  return [...block.matchAll(/,\s*'([a-z0-9]+)'\]/g)].map((m) => m[1]);
}

function mappedSlugs() {
  return [
    ...Object.values(Logos.languages),
    ...Object.values(Logos.hosts),
    ...Object.values(Logos.sharedCaches),
    ...Object.values(Logos.extensions),
    ...Object.values(Logos.folders),
    ...Object.values(Logos.buildFiles),
    ...Object.values(Logos.instructionFiles),
    ...Logos.models.map(([, slug]) => slug)
  ];
}

function siteFiles(dir = SITE_DIR) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...siteFiles(full));
    else if (/\.(html|js|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('every logo the app can show is a vendored file listed in the logos README', () => {
  const readme = fs.readFileSync(path.join(LOGO_DIR, 'README.md'), 'utf8');
  const onDisk = fs.readdirSync(LOGO_DIR).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4));
  const used = new Set([...Logos.files, ...appLogoSlugs()]);
  for (const slug of mappedSlugs()) assert.ok(Logos.files.includes(slug), `${slug} is mapped but not in the file list`);
  for (const slug of used) {
    assert.ok(fs.existsSync(path.join(LOGO_DIR, `${slug}.svg`)), `${slug}.svg exists`);
    assert.ok(readme.includes(`\`${slug}.svg\``), `${slug}.svg is listed in logos/README.md`);
  }
  // No file sits there unused or unlisted
  for (const slug of onDisk) {
    assert.ok(used.has(slug), `${slug}.svg is used`);
    assert.ok(readme.includes(`\`${slug}.svg\``), `${slug}.svg is listed in logos/README.md`);
  }
  assert.match(readme, /Simple Icons\]\(https:\/\/simpleicons\.org\) 16\.37\.0/);
  assert.match(readme, /CC0/);
  assert.match(readme, /not affiliated with/);
  assert.match(readme, /Deliberately without a logo/);
  // Only CC0, MIT and Apache 2.0 marks: every row of the README names one of them
  const rows = readme.split('\n').filter((l) => /^\| `[\w-]+\.svg` \|/.test(l));
  assert.deepEqual([...new Set(rows.map((r) => r.split('`')[1].slice(0, -4)))].sort(), [...onDisk].sort(), 'a README row for every file');
  for (const row of rows) {
    const licence = row.split('|').slice(-2, -1)[0].trim().split(',')[0];
    assert.ok(['CC0', 'CC0-1.0', 'MIT', 'Apache-2.0'].includes(licence), `${row.split('|')[1].trim()}: ${licence}`);
  }
  for (const name of ['ChatGPT', 'Codex', 'OpenAI', 'Java', 'Playwright', 'Vue', 'CocoaPods', 'Mercurial', 'Make', 'Rust', 'Git', 'Zig']) {
    assert.ok(readme.includes(name), `the README says why ${name} has no logo`);
  }
});

test('logo files are single-ink Simple Icons marks with nothing active in them', () => {
  for (const file of fs.readdirSync(LOGO_DIR).filter((f) => f.endsWith('.svg'))) {
    const svg = fs.readFileSync(path.join(LOGO_DIR, file), 'utf8');
    assert.match(svg, /^<svg role="img" viewBox="0 0 24 24" xmlns="http:\/\/www\.w3\.org\/2000\/svg"><title>[^<]+<\/title>(<path d="[^"]+"\/>)+<\/svg>\s*$/, file);
    assert.doesNotMatch(svg, /fill=|stroke=|style=|<image|<script|href|url\(/i, file);
  }
});

test('logos are drawn in one ink through a mask, hidden from screen readers, and never as a colored image', () => {
  const markup = Logos.html('python');
  assert.match(markup, /^<i class="brand-logo" aria-hidden="true" style="-webkit-mask-image:url\(\/logos\/python\.svg\);mask-image:url\(\/logos\/python\.svg\)"><\/i>$/);
  assert.equal(Logos.html('not-a-logo'), '');
  assert.equal(Logos.html('python.svg) ; background:red'), '');
  assert.equal(Logos.html(null), '');
  assert.equal(Logos.url('../server'), null);

  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const rule = /\.brand-logo \{([^}]+)\}/.exec(css);
  assert.ok(rule, 'styles.css has a .brand-logo rule');
  assert.match(rule[1], /background: currentColor/);
  assert.match(rule[1], /mask: center \/ contain no-repeat/);
  assert.match(rule[1], /width: 14px/);

  const app = windowCode();
  assert.doesNotMatch(app, /<img[^>]*logos/i, 'no logo is put in the page as an image');
  // The map draws logos on its canvas: each one is tinted to a single color before use (an
  // installed extension's own icon is not one of them: it comes from the user's copy as it is)
  const loads = app.match(/\.src = (`\/logos\/|src;)/g) || [];
  const tints = app.match(/globalCompositeOperation = 'source-in'/g) || [];
  assert.ok(loads.length >= 2 && tints.length >= loads.length, 'every logo drawn on the map is tinted');

  const index = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const order = ['/icons.js', '/brand-logos.js', '/app.js'].map((s) => index.indexOf(`src="${s}"`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'brand-logos.js loads between icons.js and app.js');
});

test('a logo is chosen only for an exact, known name', () => {
  assert.equal(Logos.forLanguage(languageOf('/p/tool.py')), 'python');
  assert.equal(Logos.forLanguage(languageOf('/p/app.tsx')), 'typescript');
  // Marks under CC BY or CC BY-SA are not used
  for (const name of ['Rust', 'Ruby', 'PHP', 'R', 'Zig']) assert.equal(Logos.forLanguage(name), null, name);
  assert.equal(Logos.forLanguage(languageOf('/p/Dockerfile')), 'docker');
  for (const name of ['Java', 'C#', 'C/C++', 'Vue', 'Make', 'Shell', 'SQL', 'Other', 'python', 'toString', '__proto__']) {
    assert.equal(Logos.forLanguage(name), null, name);
  }
  // Every mapped language is one the written-content reader names
  const written = fs.readFileSync(path.resolve('src', 'insights', 'written-content.js'), 'utf8');
  for (const name of Object.keys(Logos.languages)) {
    assert.ok(written.includes(`${/^\w+$/.test(name) ? name : `'${name}'`}:`) || written.includes(`'${name}'`), `${name} is a language written-content.js names`);
  }

  assert.equal(Logos.forSkillSource({ kind: 'github', label: 'owner/repo' }), 'github');
  assert.equal(Logos.forSkillSource({ kind: 'git', label: 'gitlab.com/team/skills' }), 'gitlab');
  assert.equal(Logos.forSkillSource({ kind: 'git', label: 'codeberg.org/me/skills' }), 'codeberg');
  assert.equal(Logos.forSkillSource({ kind: 'git', label: 'git.example.com/me/skills' }), null);
  assert.equal(Logos.forSkillSource({ kind: 'git', label: 'github.com.example.net/x/y' }), null);
  assert.equal(Logos.forSkillSource({ kind: 'url', label: 'example.com/skills' }), null);
  for (const kind of ['local', 'own', 'linked', 'builtin', 'project', 'unknown', 'none']) {
    assert.equal(Logos.forSkillSource({ kind, label: 'github.com/a/b' }), null, kind);
  }

  const cacheIds = SHARED_CACHES.map((c) => c.id);
  for (const id of Object.keys(Logos.sharedCaches)) assert.ok(cacheIds.includes(id), `${id} is a shared cache`);
  const extensionKeys = AI_EXTENSIONS.map((e) => e.key);
  for (const key of Object.keys(Logos.extensions)) assert.ok(extensionKeys.includes(key), `${key} is an AI extension`);
  assert.equal(Logos.forExtension('codex'), null);
  assert.equal(Logos.forSharedCache('npx'), 'npm');
  assert.equal(Logos.forSharedCache('playwright'), null);

  for (const name of Object.keys(Logos.folders)) assert.ok(PROJECT_BULK_DIRECTORIES.has(name), `${name} is a measured folder`);
  assert.equal(Logos.forFolderName('node_modules'), 'nodedotjs');
  assert.equal(Logos.forFolderName('.git'), null);
  for (const name of ['Pods', '.hg', 'target', 'dist', '.build', 'Node_Modules']) assert.equal(Logos.forFolderName(name), null, name);

  const leftovers = fs.readFileSync(path.resolve('src', 'graph', 'project-leftovers.js'), 'utf8');
  for (const name of Object.keys(Logos.buildFiles)) assert.ok(leftovers.includes(`['${name}',`), `${name} is a build file project-leftovers.js checks`);
  assert.equal(Logos.forBuildFile('Cargo.toml'), null);
  assert.equal(Logos.forBuildFile('Makefile'), null);

  assert.equal(Logos.forInstructionFile('my-app/CLAUDE.md'), 'claudecode');
  assert.equal(Logos.forInstructionFile('~/.gemini/GEMINI.md'), 'googlegemini');
  assert.equal(Logos.forInstructionFile('AGENTS.md'), null);
  assert.equal(Logos.forInstructionFile('docs/CLAUDE.md.bak'), null);

  assert.equal(Logos.forModel('claude-opus-4-5-20251101'), 'claude');
  assert.equal(Logos.forModel('gemini-2.5-pro'), 'googlegemini');
  assert.equal(Logos.forModel('qwen3-coder:30b'), 'qwen');
  for (const id of ['gpt-5-codex', 'o3', 'codex-mini-latest', 'claudette-1', '<synthetic>', 'default', '']) {
    assert.equal(Logos.forModel(id), null, id);
  }
});

test('no OpenAI, ChatGPT or Codex logo exists or is mapped anywhere, but for the two the project site shows', () => {
  const banned = /openai|chatgpt|codex|gpt/i;
  for (const file of fs.readdirSync(LOGO_DIR)) assert.doesNotMatch(file, banned, file);
  for (const file of fs.existsSync(path.join(SITE_DIR, 'logos')) ? fs.readdirSync(path.join(SITE_DIR, 'logos')) : []) {
    if (!['codex.svg', 'openai.svg'].includes(file)) assert.doesNotMatch(file, banned, file);
  }
  // The owner's one exception, with the license its file came under
  assert.match(fs.readFileSync(path.join(SITE_DIR, 'logos', 'LICENSE-devicon.txt'), 'utf8'), /MIT License/);
  for (const slug of [...Logos.files, ...mappedSlugs(), ...appLogoSlugs()]) assert.doesNotMatch(slug, banned, slug);
  for (const name of ['ChatGPT', 'Codex', 'Codex CLI', 'OpenAI']) {
    assert.equal(globalThis.AtlasIcons.logoForApp({ name }), null, name);
  }
});

test('the project site shows no logos beyond the application marks it already had', () => {
  const siteLogos = fs.readdirSync(path.join(SITE_DIR, 'logos')).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual(siteLogos, [...SITE_APP_LOGOS].sort());
  const appOnly = Logos.files.filter((slug) => !SITE_APP_LOGOS.includes(slug));
  for (const file of siteFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(SITE_DIR, file);
    assert.doesNotMatch(text, /["'(]\/logos\//, `${rel} does not load the app's /logos/ path`);
    assert.ok(!text.includes('brand-logos'), `${rel} does not load brand-logos.js`);
    // Static references, and the demo's `logo:<slug>` tiles
    for (const m of [...text.matchAll(/logos\/([a-z0-9]+)\.svg/g), ...text.matchAll(/'logo:([a-z0-9]+)'/g)]) {
      assert.ok(SITE_APP_LOGOS.includes(m[1]), `${rel} references logos/${m[1]}.svg`);
    }
    for (const slug of appOnly) {
      assert.ok(!text.includes(`logos/${slug}.svg`), `${rel} does not show ${slug}`);
    }
  }
});

test('the notices page names every logo that comes from LobeHub', () => {
  const readme = fs.readFileSync(new URL('../site/logos/README.md', import.meta.url), 'utf8');
  const from = /16\.41\.0 \(CC0 1\.0\)\. ([\s\S]*?) come from\s+\[LobeHub/.exec(readme)[1];
  const slugs = [...from.matchAll(/`([a-z]+)\.svg`/g)].map((m) => (m[1] === 'openai' ? 'chatgpt' : m[1]));
  const notice = /LobeHub icons\.<\/strong> The logos of ([^<]*?) on this site/.exec(fs.readFileSync(new URL('../site/legal/notices/index.html', import.meta.url), 'utf8'))[1];
  assert.deepEqual(notice.split(/, | and /).map((n) => n.toLowerCase().replace(/ /g, '')).sort(), slugs.sort());
});
