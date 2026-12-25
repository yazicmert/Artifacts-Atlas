/**
 * Writes the parts of the project site that repeat what the app or the pages already say, so they
 * cannot drift apart: the folder lists of the guides (from the app's own table and classifier), and
 * site/llms-full.txt, the text of the pages in one file for people who read the site with an AI.
 * Run it after changing a page, src/classification/known-places.js or a label:
 *
 *   node scripts/site-text.js
 *
 * tests/site-text.test.js fails while a file is not what this writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClassificationEngine } from '../src/classification/classification-engine.js';
import { knownPlace } from '../src/classification/known-places.js';
import { PlatformServices } from '../src/platform/platform-services.js';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const ID = '99999999-2222-4333-8444-555555555555';
const P = 'projects/-Users-me-app';

/** Where each known place is, as people see it, and a file in it. A place of the app's table missing here fails the test. */
export const FOLDERS = {
  claude: {
    root: '.claude', app: 'Claude Code', places: {
      'claude-transcript': ['projects/<project>/<session>.jsonl', `${P}/${ID}.jsonl`],
      'claude-transcript-aside': ['projects/<project>/<session>.orphaned-….jsonl', `${P}/${ID}.orphaned-1.jsonl`],
      'claude-connector-downloads': ['projects/<project>/connector-downloads/', `${P}/connector-downloads/report.pdf`],
      'claude-tool-results': ['projects/<project>/<session>/tool-results/', `${P}/${ID}/tool-results/a.txt`],
      'claude-mcp-tasks': ['projects/<project>/<session>/mcp-tasks/', `${P}/${ID}/mcp-tasks/a.json`],
      'claude-file-history': ['file-history/', `file-history/${ID}/0123456789abcdef@v1`],
      'claude-plans': ['plans/', 'plans/quiet-river.md'],
      'claude-debug': ['debug/', `debug/${ID}.txt`],
      'claude-child-logs': ['child-logs/', 'child-logs/a.log'],
      'claude-paste-cache': ['paste-cache/', 'paste-cache/0a1b2c3d.txt'],
      'claude-image-cache': ['image-cache/', `image-cache/${ID}/1.png`],
      'claude-uploads': ['uploads/', `uploads/${ID}/photo.png`],
      'claude-dev-mods': ['dev-mods/', 'dev-mods/panel/index.js'],
      'claude-session-env': ['session-env/', 'session-env/a.sh'],
      'claude-tasks': ['tasks/', 'tasks/a/1.json'],
      'claude-shell-snapshots': ['shell-snapshots/', 'shell-snapshots/snapshot-zsh-1.sh'],
      'claude-backups': ['backups/', 'backups/.claude.json.backup.1'],
      'claude-feedback-bundles': ['feedback-bundles/', 'feedback-bundles/a.zip'],
      'claude-feedback-drafts': ['feedback/drafts/', 'feedback/drafts/a.md'],
      'claude-usage-data': ['usage-data/', 'usage-data/report.html'],
      'claude-legacy': ['todos/, statsig/, logs/', 'statsig/x'],
      'claude-changelog': ['cache/changelog.md', 'cache/changelog.md'],
      'claude-seed-admin': ['seed-admin/', 'seed-admin/a/config'],
      'claude-agent-memory': ['agent-memory/', 'agent-memory/reviewer/MEMORY.md'],
      'claude-daemon': ['daemon/', 'daemon/state.json'],
      'claude-personal': ['themes/, output-styles/, workflows/', 'themes/mine.json'],
      'claude-running': ['sessions/', 'sessions/123.json'],
      'claude-hooks': ['hooks/', 'hooks/notify.sh'],
      'claude-ide': ['ide/', 'ide/1234.lock'],
      'claude-telemetry': ['telemetry/', 'telemetry/a.json']
    }
  },
  codex: {
    root: '.codex', app: 'Codex', places: {
      'codex-worktree': ['worktrees/', 'worktrees/ab12/app/notes.txt'],
      'codex-transcript': ['sessions/, archived_sessions/', `sessions/2026/12/01/rollout-2026-12-01T10-00-00-${ID}.jsonl`],
      'codex-history': ['history.jsonl', 'history.jsonl'],
      'codex-memories': ['memories/', 'memories/summary.md'],
      'codex-hooks': ['hooks/', 'hooks/notify.sh'],
      'codex-sandbox-secrets': ['.sandbox-secrets/', '.sandbox-secrets/a'],
      'codex-log': ['log/', 'log/codex-tui.log'],
      'codex-automations': ['automations/', 'automations/daily/automation.toml'],
      'codex-themes': ['themes/', 'themes/mine.tmTheme'],
      'codex-attachments': ['attachments/', 'attachments/a/picture.png'],
      'codex-shell-snapshots': ['shell_snapshots/', `shell_snapshots/${ID}.sh`],
      'codex-program': ['packages/standalone/', 'packages/standalone/releases/1/codex'],
      'codex-curated-skills': ['vendor_imports/skills/', 'vendor_imports/skills/a/readme.txt'],
      'codex-logs-db': ['logs_….sqlite', 'logs_1.sqlite'],
      'codex-temp': ['.tmp/, tmp/', '.tmp/unpack/u.dat']
    }
  }
};

const HOME = path.join(path.resolve(path.sep), 'Users', 'me');
const engine = new ClassificationEngine({ platformServices: new PlatformServices({ homeDir: HOME, platform: 'darwin' }) });

/** The label the app gives an older file at this place tied to the app by its place. */
export function labelOf(rel) {
  const canonicalPath = path.join(HOME, ...rel.split('/'));
  return engine.classifySingleArtifact({
    id: rel, name: path.basename(rel), canonicalPath, parentDir: path.dirname(canonicalPath), extension: path.extname(rel), sizeBytes: 10,
    provenanceConfidence: 'INFERRED', evidence: [], sessionIds: [], operationIds: [], sharedDependencyIndicators: [], workspaceId: null, modifiedAt: '2026-01-01T00:00:00.000Z'
  }).riskCategory;
}

const LABELS = [
  ['PROTECTED', 'protected', 'Protected', 'Settings, and notes or scripts that may be yours. The app does not move them.'],
  ['HIGH', 'high', 'High risk', 'Records, and things that exist only here. Nobody makes them again.'],
  ['REVIEW', 'review', 'Review first', 'Often no longer needed, but look before they go.'],
  ['LOW', 'safe', 'Safe to remove', 'Made again when they are needed, or no longer used.']
];
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '’');

export function placesOf(name) {
  const { root, places } = FOLDERS[name];
  return Object.entries(places).map(([id, [shown, file]]) => {
    const rel = `${root}/${file}`;
    return { id, shown, rel, rule: knownPlace(`/${rel}`.toLowerCase())?.rule, label: labelOf(rel) };
  });
}

function folderList(name) {
  const { root } = FOLDERS[name];
  const all = placesOf(name);
  return LABELS.map(([label, dot, title, note]) => {
    const rows = all.filter((p) => p.label === label);
    if (!rows.length) return '';
    return `  <section class="places">
    <h3><i class="dot ${dot}" aria-hidden="true"></i>${title}</h3>
    <p>${note}</p>
    <dl>
${rows.map(({ shown, rule }) => `      <div><dt><code>~/${root}/${html(shown)}</code></dt><dd>${html(rule.what)} <span>Without it: ${html(rule.lose.charAt(0).toLowerCase() + rule.lose.slice(1))}${sweepText(rule)}</span></dd></div>`).join('\n')}
    </dl>
  </section>
`;
  }).join('');
}

function sweepText({ sweep, sweepNote }) {
  if (!sweep) return '';
  const note = sweepNote ? ` ${html(sweepNote)}` : '';
  if (sweep.text) return ` ${html(sweep.text)}`;
  return sweep.days ? ` Goes by itself after ${sweep.days} days.${note}` : ` Goes by itself.${note}`;
}

export const withFolders = (page) => page.replace(/(<!-- folders:(\w+) -->\n)[\s\S]*?(<!-- \/folders -->)/g, (_, start, name, end) => start + folderList(name) + end);

// ---------- The pages as text ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
const plain = (s) => s.replace(/&(\w+);/g, (m, name) => ENTITIES[name] ?? m).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));

const LEFT_OUT = new Set(['svg', 'script', 'style', 'form', 'button', 'picture', 'nav']);
const ITEMS = new Set(['li', 'dt', 'tr']);
const BLOCKS = new Set(['p', 'ul', 'ol', 'dl', 'div', 'section', 'figure', 'figcaption', 'summary', 'table', 'caption']);
const INLINE = new Set(['span', 'strong', 'b', 'em', 'i', 'code']);

const withoutComments = (s) => s.split('<!--').map((part, i) => (i ? part.slice(part.indexOf('-->') + 3) : part)).join('');

/** What a page says, as Markdown: its headings, paragraphs, lists and links; no pictures, menus or controls. */
export function pageText(page, url) {
  const main = withoutComments(page.slice(page.indexOf('<main'), page.indexOf('</main>')));
  const code = [];
  const open = []; // the links and headings being read: where their text starts in `out`
  let out = [];
  let left = null; // the element being left out, with how many of its kind are open
  let pre = null;
  let after = ''; // the inline element that ended just before
  let cells = 0;
  // A tag, or text up to the next tag, in the order they stand
  for (const [token, close, name, attributes] of main.matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>|[^<]+/g)) {
    if (left) {
      if (name === left.name) left.open += close ? -1 : 1;
      if (!left.open) left = null;
      continue;
    }
    if (!name) {
      if (pre !== null) pre += token;
      else out.push(token.replace(/\s+/g, ' '));
      after = '';
      continue;
    }
    if (!close && (LEFT_OUT.has(name) || attributes.includes('class="shot"'))) { left = { name, open: 1 }; continue; }
    if (name === 'pre') {
      if (!close) { pre = ''; continue; }
      out.push(`\n\n\u0001${code.push(pre) - 1}\u0001\n\n`);
      pre = null;
      continue;
    }
    if (pre !== null) continue;
    const heading = /^h([1-4])$/.exec(name);
    if (heading || name === 'a') {
      if (!close) { open.push({ from: out.length, href: /\bhref="([^"]+)"/.exec(attributes)?.[1] }); continue; }
      const { from, href } = open.pop();
      const text = out.slice(from).join('').replace(/\s+/g, ' ').trim();
      out = out.slice(0, from);
      // A heading inside a link is the start of the link's text
      if (heading && open.length) out.push(`${text}: `);
      else out.push(heading ? `\n\n${'#'.repeat(Number(heading[1]) + 1)} ${text}\n\n` : href ? `[${text}](${new URL(href, url)})` : text);
    } else if (ITEMS.has(name)) {
      if (!close) out.push('\n- ');
      else if (name === 'dt') out.push(': ');
      cells = 0;
    } else if (name === 'td' || name === 'th') {
      if (!close && cells++) out.push(' | ');
    } else if (BLOCKS.has(name)) {
      if (close) out.push('\n\n');
      after = '';
    } else if (INLINE.has(name)) {
      // Two marks side by side are two words
      if (!close && after) out.push(attributes.includes('class="tag') ? ', ' : ' ');
      if (name === 'code') out.push('`');
      after = close ? name : '';
    }
  }
  const text = out.join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(\n- [^\n]*)\n\n(?=- )/g, '$1\n')
    .replace(/^- *$\n?/gm, '')
    .replace(/\u0001(\d+)\u0001/g, (_, n) => `\`\`\`\n${code[n].trim()}\n\`\`\``);
  return plain(text).trim();
}

export function llmsFull(read) {
  const base = read('index.html').match(/<link rel="canonical" href="([^"]+)"/)[1];
  const urls = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const pages = urls.map((url) => {
    const page = read(`${url.slice(base.length)}index.html`);
    const title = plain(page.match(/<title>([^<]+)<\/title>/)[1]);
    return `# ${title}\n\nSource: ${url}\n\n${pageText(page, url)}`;
  });
  return `${read('llms.txt').split('\n## ')[0].trim()}\n\nThis file holds the text of every page of the site, made from the pages themselves. The short version is ${base}llms.txt\n\n---\n\n${pages.join('\n\n---\n\n')}\n`;
}

export const GUIDES = ['guides/claude-folder/index.html', 'guides/codex-folder/index.html'];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = (f) => fs.readFileSync(path.join(site, f), 'utf8');
  for (const guide of GUIDES) fs.writeFileSync(path.join(site, guide), withFolders(read(guide)));
  fs.writeFileSync(path.join(site, 'llms-full.txt'), llmsFull(read));
}
