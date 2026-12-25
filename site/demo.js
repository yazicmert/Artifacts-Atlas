// Interactive preview of the Artifact Atlas window for the project site, with a walkthrough.
// It shows the app's own built-in sample (src/fixtures/demo-environment.js): the same files,
// sizes, labels and words a scan of the sample "Claude Code" gives. Nothing is read from the
// visitor's disk and nothing leaves the page.
(function () {
  'use strict';

  const root = document.getElementById('demo');
  const Icons = window.AtlasIcons;
  if (!root || !Icons || !document.createElementNS) return;
  const mac = document.getElementById('mac');
  const desktop = document.getElementById('mac-desktop');
  const SVG = 'http://www.w3.org/2000/svg';
  const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ---------- The sample ---------- */

  const RISKS = ['safe', 'review', 'high', 'protected'];
  const RISK = { safe: 'Safe to remove', review: 'Review first', high: 'High risk', protected: 'Protected' };
  const ORIGIN = { recorded: 'Recorded by a session', likely: 'Likely from this app', unknown: 'Unknown origin' };
  const KIND = {
    MODEL_DATA: 'Model Weights & Datasets', REGENERABLE_CACHE: 'Regenerable Caches', BUILD_OUTPUT: 'Build Outputs',
    CHECKPOINT: 'State Checkpoints', LOG: 'Diagnostic Logs', USER_CONTENT: 'Source & User Content',
    SESSION_HISTORY: 'Session Histories', DERIVED_DATA: 'Derived Data', TEMP_FILE: 'Temporary Files'
  };
  const FILE_KIND = {
    MODEL_DATA: 'Model data', REGENERABLE_CACHE: 'Regenerable cache', BUILD_OUTPUT: 'Build output', CHECKPOINT: 'Checkpoint',
    LOG: 'Log', USER_CONTENT: 'User content', SESSION_HISTORY: 'Session history', DERIVED_DATA: 'Derived data', TEMP_FILE: 'Temp file'
  };
  const PROJECT = '/Projects/neural-search-engine';
  const RECORDS = '/.claude/projects/-Users-demo-Projects-neural-search-engine';
  const PLUGINS = '/.claude/plugins';
  const SESSIONS = {
    A: { id: 'A', label: 'Set up the core vector…', at: 'Nov 10, 2026, 9:15 AM', prompt: 'Set up the core vector index and a query router for the search service.' },
    B: { id: 'B', label: 'Speed up vector search…', at: 'Nov 10, 2026, 11:40 AM', prompt: 'Speed up vector search with SIMD and shrink the production bundle.' }
  };
  // What speaks for and against removing a file, as the app words it
  const SAYS = {
    refill: 'It is in a folder the app fills again by itself.',
    likely: 'Its origin is likely, from the folder it is in.',
    recorded: 'Its origin is recorded: a session’s record names it.',
    unique: 'It may hold something that cannot be made again.',
    unknown: 'Its origin is not known, so it is never called safe.',
    git: 'It is inside a Git repository.',
    unproven: 'Its kind and place do not prove that the app can make it again.',
    shared: 'It is shared with something else on this disk.',
    setting: 'It may be a setting, a sign-in or something an app needs to work.',
    two: '2 sessions use it.'
  };
  const LOSE = {
    source: 'Deleting source code causes immediate loss of project files.',
    plugin: 'A plug-in or extension you installed in the app. You would have to install it again.',
    record: 'The conversation record. Without it, the link between this session and its files is gone.',
    cache: 'The app may take slightly longer on its next launch while it makes this again.',
    build: 'You would have to build the project again.',
    quiet: 'Nothing you would see in Claude Code.'
  };
  const SKILL = 'SKILL.md';
  let n = 0;
  const file = (path, size, risk, origin, type, sessions, pro, con, lose, extra) =>
    Object.assign({ id: 'f' + (n += 1), kind: 'file', path, label: path.slice(path.lastIndexOf('/') + 1), size, risk, origin, type, sessions: [...sessions], pro, con, lose }, extra);
  const files = [
    file(PROJECT + '/models/embedder-q4_k_m.gguf', 98328, 'high', 'unknown', 'MODEL_DATA', '', [], ['unique', 'unknown', 'git'], 'Local AI model weights. Removing them means a large download, or loses your own fine-tuning.'),
    file('/Library/Caches/com.anthropic.claudefordesktop/gpu-shader-cache-v2.bin', 69643, 'review', 'likely', 'REGENERABLE_CACHE', '', ['likely'], ['unproven', 'shared'], LOSE.cache),
    // A hardlink of the file above: the same data on disk, counted once
    file('/Library/Caches/com.anthropic.claudefordesktop/gpu-shader-cache-v2-hardlink.bin', 69643, 'review', 'likely', 'REGENERABLE_CACHE', '', ['likely'], ['unproven', 'shared'], LOSE.cache, { sameAs: 'f2' }),
    file('/.claude/statsig/statsig.cached.evaluations.json', 14348, 'safe', 'likely', 'REGENERABLE_CACHE', '', ['refill', 'likely'], [], 'Nothing Claude Code still uses.', { what: 'A folder current versions of Claude Code no longer write to.' }),
    file(PROJECT + '/dist/vector-index.bundle.js', 24630, 'review', 'recorded', 'BUILD_OUTPUT', 'B', ['recorded'], ['unproven', 'git'], LOSE.build),
    file(PROJECT + '/checkpoints/checkpoint-sess_alpha_01.json', 16436, 'high', 'likely', 'CHECKPOINT', 'A', ['likely'], ['unique', 'git'], 'Without it you cannot go back to this earlier state of the work.'),
    file('/.claude/debug/mcp-transport-sess_alpha_01.log', 14850, 'safe', 'likely', 'LOG', 'A', ['refill', 'likely'], [], LOSE.quiet, { what: 'Debug logs of sessions, written while debug logging is on.' }),
    file(PROJECT + '/src/vector-index.ts', 168, 'protected', 'recorded', 'USER_CONTENT', 'AB', ['recorded'], ['setting', 'git', 'two'], LOSE.source),
    file(PROJECT + '/src/tokenizer.ts', 96, 'protected', 'unknown', 'USER_CONTENT', '', [], ['setting', 'unknown', 'git'], LOSE.source),
    file(PROJECT + '/src/query-router.ts', 87, 'protected', 'recorded', 'USER_CONTENT', 'A', ['recorded'], ['setting', 'git'], LOSE.source),
    file(PROJECT + '/untracked-experiment-notes.dat', 12366, 'protected', 'unknown', 'USER_CONTENT', '', [], ['setting', 'unknown', 'git'], 'Your own work, in a project folder. It may exist nowhere else.'),
    file(PROJECT + '/package.json', 58, 'protected', 'recorded', 'USER_CONTENT', 'A', ['recorded'], ['setting', 'git'], 'The project needs it to build.'),
    file(PROJECT + '/.env', 47, 'protected', 'unknown', 'USER_CONTENT', '', [], ['setting', 'unknown', 'git'], 'Credentials. Removing them can break a sign-in.'),
    file(PLUGINS + '/cache/demo-marketplace/search-tools/1.2.0/skills/bench-report/' + SKILL, 27, 'high', 'likely', 'USER_CONTENT', '', ['likely'], ['unique'], LOSE.plugin),
    file(PLUGINS + '/cache/demo-marketplace/search-tools/1.2.0/skills/index-tuning/' + SKILL, 27, 'high', 'likely', 'USER_CONTENT', '', ['likely'], ['unique'], LOSE.plugin),
    file(PLUGINS + '/cache/demo-marketplace/docs-tools/0.4.1/skills/api-docs/' + SKILL, 23, 'high', 'likely', 'USER_CONTENT', '', ['likely'], ['unique'], LOSE.plugin),
    file(PLUGINS + '/installed_plugins.json', 581, 'high', 'likely', 'USER_CONTENT', '', ['likely'], ['unique'], LOSE.plugin),
    file(PLUGINS + '/known_marketplaces.json', 269, 'high', 'likely', 'USER_CONTENT', '', ['likely'], ['unique'], LOSE.plugin),
    file('/.claude/skills/release-notes/' + SKILL, 28, 'protected', 'likely', 'USER_CONTENT', '', ['likely'], ['setting'], 'A skill you added to the app. The app does not make it again.'),
    file(RECORDS + '/sess_beta_02.jsonl', 5949, 'high', 'recorded', 'SESSION_HISTORY', 'B', ['recorded'], ['unique'], LOSE.record),
    file(RECORDS + '/sess_alpha_01.jsonl', 3519, 'high', 'recorded', 'SESSION_HISTORY', 'A', ['recorded'], ['unique'], LOSE.record),
    file(PROJECT + '/dist/vector-index.bundle.js.map', 8274, 'review', 'likely', 'DERIVED_DATA', 'B', ['likely'], ['unproven', 'git'], LOSE.build),
    file('/.claude/shell-snapshots/zsh-snapshot-sess_beta_02.tmp', 7700, 'safe', 'likely', 'TEMP_FILE', 'B', ['refill', 'likely'], [], LOSE.quiet, { what: 'Your shell’s aliases and functions, kept for the commands Claude runs. Removed when a session ends normally.' }),
    file(PROJECT + '/src/draft-schema.tmp', 63, 'review', 'unknown', 'TEMP_FILE', '', [], ['unproven', 'unknown', 'git'], 'If something still uses it, that work may be interrupted.')
  ];
  const byId = Object.fromEntries(files.map((f) => [f.id, f]));
  const inProject = (f) => f.path.startsWith(PROJECT + '/');

  // The prompts and the files their tool calls looked at and changed, for the Network tab
  const NET_FILES = [
    ['src/vector-index.ts'], ['src/query-router.ts'], ['docs/search-notes.md', true], ['package.json'],
    ['README.md', true], ['dist/vector-index.bundle.js'], ['bench/batch_search.py', true]
  ];
  const NET_ORDER = [6, 0, 4, 5, 2, 1, 3];
  const PROMPTS = [
    { text: SESSIONS.A.prompt, meta: '4 changed', changed: [0, 1, 2, 3], read: [], calls: '5 tool calls', path: [['Changed', [0, 1, 2, 3]]], after: 1, again: 'changed again: vector-index.ts · looked at: search-notes.md' },
    { text: SESSIONS.B.prompt, meta: '3 changed, 1 looked at', changed: [0, 5, 4], read: [2], calls: '7 tool calls', path: [['Looked at', [2]], ['Ran a command', []], ['Changed', [0, 5, 4]]], after: 2, again: 'changed again: vector-index.ts' },
    { text: 'Still slow on large indexes. Keep the SIMD path but add a scalar fallback for older CPUs.', meta: '2 changed', changed: [0, 6], read: [], calls: '2 tool calls', path: [['Changed', [0, 6]]] }
  ];

  const SAMPLE_APPS = [['Claude Code', 'logo:claudecode'], ['Cursor', 'logo:cursor'], ['Codex CLI', 'logo:codex'], ['VS Code', 'logo:visualstudiocode']];
  // The Claude Code mark as path data, for the app's mark inside the map
  const APP_LOGO_PATH = 'M21 10.5h3v3h-3v3h-1.5v3H18v-3h-1.5v3H15v-3H9v3H7.5v-3H6v3H4.5v-3H3v-3H0v-3h3v-6h18Zm-15 0h1.5v-3H6Zm10.5 0H18v-3h-1.5z';
  // Artifact Atlas's own mark, on the 64-unit tile of favicon.svg and the Mac app's icon
  // (scripts/generate-app-icon.swift). In the Dock the tile stays dark in both themes.
  const ATLAS_MARK = '<svg viewBox="0 0 64 64" aria-hidden="true">' +
    '<path d="M33.5 19 20.5 42.5 46.5 38.5" fill="none" stroke="#fcfcfb" stroke-width="5"/>' +
    '<circle cx="33.5" cy="19" r="8.125" fill="#0ca30c" stroke="#1b1b1a" stroke-width="1.75"/>' +
    '<circle cx="46.5" cy="38.5" r="5" fill="#1b1b1a" stroke="#fcfcfb" stroke-width="4"/>' +
    '<circle cx="20.5" cy="42.5" r="8.75" fill="#fcfcfb"/></svg>';

  /* ---------- Small helpers ---------- */

  const el = (name, attrs, text) => {
    const node = document.createElementNS(SVG, name);
    for (const key in attrs) node.setAttribute(key, attrs[key]);
    if (text != null) node.textContent = text;
    return node;
  };
  const h = (tag, cls, ...children) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    children.forEach((c) => c && node.append(c));
    return node;
  };
  const button = (cls, text, onClick) => {
    const b = h('button', cls, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  };
  const icon = (name, size) => {
    const span = h('span', 'demo-icon');
    span.innerHTML = Icons.svg(name, size || 14);
    return span;
  };
  const option = (value, text) => {
    const o = h('option', null, text);
    o.value = value;
    return o;
  };
  const select = (label, options, onChange) => {
    const s = h('select', 'demo-select', ...options.map(([v, t]) => option(v, t)));
    s.setAttribute('aria-label', label);
    s.addEventListener('change', () => onChange(s.value));
    return s;
  };
  // An application tile: a glyph on an ink square, like the app's own fallback icon.
  // `name` is a glyph name, `logo:<slug>` for a product logo in site/logos/, or `atlas`.
  const appTile = (name, size) => {
    const t = h('span', 'demo-appicon');
    if (name.startsWith('logo:')) {
      const mark = h('i', 'demo-logo');
      const url = `url(logos/${name.slice(5)}.svg)`;
      mark.style.webkitMaskImage = url;
      mark.style.maskImage = url;
      t.append(mark);
    } else if (name === 'atlas') {
      t.classList.add('demo-atlas');
      t.innerHTML = ATLAS_MARK;
    } else {
      t.innerHTML = Icons.svg(name, size || 15);
    }
    return t;
  };
  const formatBytes = (bytes) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
  const plural = (count, word) => `${count} ${count === 1 ? word : word + 's'}`;
  // Hardlinked files share their data, so it is counted once
  const bytesOf = (list) => list.reduce((sum, f) => sum + (f.sameAs && list.includes(byId[f.sameAs]) ? 0 : f.size), 0);
  const countAndSize = (list) => `${plural(list.length, 'file')} · ${formatBytes(bytesOf(list))}`;
  const now = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  /* ---------- State ---------- */

  // level: which part of the map is open; open: the file whose details are shown; picked: the
  // files the toolbar acts on; vault: what was moved to the Quarantine, newest first
  const state = { level: 'root', open: null, picked: [], view: 'map', vault: [], risk: '', origin: '', search: '', prompt: null, order: 'size', row: null };
  const isHeld = (id) => state.vault.some((v) => v.id === id && v.held);
  const live = () => files.filter((f) => !isHeld(f.id));
  const ofSession = (id) => live().filter((f) => f.sessions.includes(id));
  // What a file is to its session: its output in the project, its own record, or kept for it
  const partOf = (f) => (f.type === 'SESSION_HISTORY' ? 'record' : inProject(f) && f.origin === 'recorded' ? 'output' : 'kept');
  // Its leftovers: kept by the app for this session alone, in the app's own folders
  const leftoversOf = (id) => ofSession(id).filter((f) => f.sessions.length === 1 && partOf(f) === 'kept' && !inProject(f));

  /* ---------- Levels of the map ---------- */

  const GROUPINGS = {
    kind: null,
    risk: { label: 'Cleanup risk', keyOf: (f) => f.risk, names: RISK },
    origin: { label: 'Origin', keyOf: (f) => f.origin, names: ORIGIN }
  };

  // A level is named by what it holds and, after "|", the folder that is open in it
  function scopeOf(scope) {
    const [type, a, b] = scope.split(':');
    if (type === 'kind') return { title: KIND[a], kind: 'group', type: a, grouping: 'kind', parents: ['root'], files: live().filter((f) => f.type === a) };
    if (type === 'session') return { title: SESSIONS[a].label, kind: 'session', grouping: 'kind', parents: ['root', 'sessions'], files: ofSession(a) };
    if (type === 'by') return { title: GROUPINGS[a].names[b], kind: 'folder', grouping: a, parents: [`root:${a}`], files: live().filter((f) => GROUPINGS[a].keyOf(f) === b) };
    return null;
  }

  const folderOf = (f) => f.path.slice(0, f.path.lastIndexOf('/'));
  // The deepest folder that holds all of these files
  function commonFolder(list) {
    let parts = folderOf(list[0]).split('/');
    list.forEach((f) => {
      const other = folderOf(f).split('/');
      let i = 0;
      while (i < parts.length && parts[i] === other[i]) i += 1;
      parts = parts.slice(0, i);
    });
    return parts.join('/');
  }
  // Files directly in a folder, and its subfolders, each opened up to where it splits
  function childrenOf(list, folder) {
    const folders = new Map();
    const out = [];
    list.forEach((f) => {
      const rest = f.path.slice(folder.length + 1);
      if (!rest.includes('/')) return out.push({ file: f });
      const first = rest.slice(0, rest.indexOf('/'));
      folders.set(first, [...(folders.get(first) || []), f]);
    });
    folders.forEach((inside) => out.push({ folder: commonFolder(inside), files: inside }));
    return out.sort((a, b) => bytesOf(b.files || [b.file]) - bytesOf(a.files || [a.file]));
  }

  function buildLevel(id) {
    const all = live();
    const app = { kind: 'app', label: 'Claude Code', files: all };
    const appCrumb = (levelId) => ({ id: levelId, title: 'Claude Code' });
    if (id === 'sessions') {
      const linked = all.filter((f) => f.sessions.length);
      return {
        id, grouping: 'kind', crumbs: [appCrumb('root'), { id, title: 'Sessions' }], center: { kind: 'session', label: 'Sessions (2)', files: linked },
        children: Object.values(SESSIONS).map((s) => ({ kind: 'session', label: s.label, files: ofSession(s.id), go: `session:${s.id}` }))
      };
    }
    if (id.startsWith('root:') && GROUPINGS[id.slice(5)]) {
      const key = id.slice(5);
      const g = GROUPINGS[key];
      const children = Object.keys(g.names)
        .map((k) => ({ kind: 'folder', label: g.names[k], files: all.filter((f) => g.keyOf(f) === k), go: `by:${key}:${k}` }))
        .filter((c) => c.files.length);
      return { id, grouping: key, crumbs: [appCrumb(id)], center: app, children };
    }
    const [scopeId, folder] = id.split('|');
    const scope = scopeId === 'root' ? null : scopeOf(scopeId);
    if (!scope || !scope.files.length) {
      const kinds = Object.keys(KIND)
        .map((type) => ({ kind: 'group', type, label: KIND[type], files: all.filter((f) => f.type === type), go: `kind:${type}` }))
        .filter((c) => c.files.length)
        .sort((a, b) => bytesOf(b.files) - bytesOf(a.files));
      kinds.push({ kind: 'session', label: 'Sessions (2)', files: all.filter((f) => f.sessions.length), go: 'sessions' });
      return { id: 'root', grouping: 'kind', crumbs: [appCrumb('root')], center: app, children: kinds };
    }
    const crumbs = scope.parents.map((p) => (p === 'sessions' ? { id: p, title: 'Sessions' } : appCrumb(p)));
    crumbs.push({ id: scopeId, title: scope.title });
    // Down through the folders to the one that is open
    let at = commonFolder(scope.files);
    let inside = scope.files;
    let center = { kind: scope.kind, type: scope.type, label: scope.title, files: inside };
    while (folder && at !== folder) {
      const step = childrenOf(inside, at).find((c) => c.folder && (folder === c.folder || folder.startsWith(c.folder + '/')));
      if (!step) break;
      const title = step.folder.slice(at.length + 1);
      crumbs.push({ id: `${scopeId}|${step.folder}`, title });
      at = step.folder;
      inside = step.files;
      center = { kind: 'folder', label: title.slice(title.lastIndexOf('/') + 1), files: inside, path: at };
    }
    return {
      id: center.path ? `${scopeId}|${at}` : scopeId,
      session: scopeId.startsWith('session:') && !center.path ? scopeId.slice(8) : null,
      grouping: scope.grouping, crumbs, center,
      children: childrenOf(inside, at).map((c) =>
        c.file
          ? { kind: 'file', label: c.file.label, file: c.file, files: [c.file] }
          : { kind: 'folder', label: c.folder.slice(at.length + 1), files: c.files, go: `${scopeId}|${c.folder}` })
    };
  }

  /* ---------- The window ---------- */

  root.textContent = '';
  const notInPreview = (what) => () => toast(`${what} is in the app. This preview only has the sample.`);

  const chooseAnother = button('demo-link optional', 'Choose Another App', notInPreview('Choosing another app'));
  const mark = h('span', 'demo-mark');
  mark.innerHTML = ATLAS_MARK;
  const titlebar = h('div', 'demo-titlebar',
    h('div', 'demo-title-group', mark, h('strong', null, 'Artifact Atlas'), h('span', 'demo-muted', 'Sample data')),
    h('div', 'demo-links', chooseAnother, button('demo-link', 'Settings', notInPreview('Settings'))));

  const totals = h('span', 'demo-muted', countAndSize(files));
  const VIEWS = [['map', 'Map'], ['sizes', 'Sizes'], ['insights', 'Insights'], ['wrapped', 'Wrapped'], ['network', 'Network'], ['quarantine', 'Quarantine']];
  const tabs = h('div', 'demo-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Views');
  const tabOf = {};
  VIEWS.forEach(([id, label]) => {
    const tab = button('demo-tab', label, () => show(id));
    tab.id = `demo-tab-${id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'demo-stage');
    tabOf[id] = tab;
    tabs.append(tab);
  });
  const held = h('span', 'demo-count');
  tabOf.quarantine.append(' ', held);
  tabs.addEventListener('keydown', (ev) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    const at = VIEWS.findIndex(([id]) => id === state.view);
    const next = VIEWS[(at + step + VIEWS.length) % VIEWS.length][0];
    show(next);
    tabOf[next].focus();
  });

  const search = h('input', 'demo-search');
  search.type = 'search';
  search.placeholder = 'Search';
  search.setAttribute('aria-label', 'Search the sample files');
  search.addEventListener('input', () => { state.search = search.value.trim(); filterChanged(); });
  const riskFilter = select('Filter by risk', [['', 'Any risk'], ...RISKS.map((r) => [r, RISK[r]])], (v) => { state.risk = v; filterChanged(); });
  const originFilter = select('Filter by origin', [['', 'Any origin'], ...Object.entries(ORIGIN)], (v) => { state.origin = v; filterChanged(); });
  // Each view has its own tools, as in the app
  const partsOf = () => [...page.querySelectorAll('.demo-card h4')];
  const goTo = select('Go to a part of this page', [['', 'Go to…']], (v) => {
    if (v !== '') partsOf()[v].closest('.demo-card').scrollIntoView({ block: 'nearest' });
    goTo.value = '';
  });
  const TOOLS = {
    sizes: [select('Order', [['size', 'Largest first'], ['files', 'Most files first'], ['name', 'By name']], (v) => { state.order = v; render(); })],
    insights: [goTo, button('demo-link', 'Export Report', notInPreview('The report'))],
    wrapped: [goTo],
    network: [select('Period', [['', 'All time']], () => {}), select('Project', [['', 'neural-search-engine']], () => {})],
    quarantine: [select('If a file already exists', [['', 'If a file exists: don’t restore'], ['both', 'If a file exists: keep both']], () => {}), button('demo-link', 'Empty Old Files…', () => toast('Files can be emptied after 30 days, from a list you confirm.'))]
  };
  const viewTools = h('div', 'demo-filters');
  function renderTools() {
    mapTools.hidden = state.view !== 'map';
    viewTools.hidden = state.view === 'map';
    if (!viewTools.hidden && viewTools.dataset.view !== state.view) viewTools.replaceChildren(...TOOLS[state.view]);
    viewTools.dataset.view = state.view;
    goTo.replaceChildren(option('', 'Go to…'), ...partsOf().map((el, i) => option(String(i), el.textContent)));
  }
  const mapTools = h('div', 'demo-filters', search, riskFilter, originFilter,
    button('demo-link', 'Select Safe', () => {
      const safe = live().filter((f) => f.risk === 'safe');
      if (!safe.length) return toast('No file here is safe to remove.');
      pick(safe, `Selected ${plural(safe.length, 'file')} that ${safe.length === 1 ? 'is' : 'are'} safe to remove.`);
    }));
  const toolbar = h('div', 'demo-bar',
    h('div', 'demo-app', appTile('logo:claudecode'), h('strong', null, 'Claude Code'), totals),
    tabs,
    mapTools, viewTools);

  const crumbBar = h('nav', 'demo-crumbbar');
  crumbBar.setAttribute('aria-label', 'Map level');
  const svg = el('svg', { class: 'demo-map', role: 'group', 'aria-label': 'Map of the sample files' });
  const edgeLayer = el('g', {});
  const nodeLayer = el('g', {});
  svg.append(edgeLayer, nodeLayer);
  const mapNote = h('p', 'demo-map-note');
  const canvas = h('div', 'demo-canvas', svg, mapNote);
  const legend = h('div', 'demo-legend',
    ...RISKS.map((r) => h('span', null, h('i', 'dot ' + r), RISK[r])),
    ...[['recorded', 'Recorded'], ['likely', 'Likely'], ['unknown', 'Unknown']].map(([k, t]) => h('span', null, h('i', 'demo-line ' + k), t)));
  const mapView = h('div', 'demo-mapview', crumbBar, canvas, legend);
  const page = h('div', 'demo-page');
  const action = h('div', 'demo-action');
  action.setAttribute('role', 'toolbar');
  action.setAttribute('aria-label', 'Selection');
  const stage = h('div', 'demo-stage', mapView, page, action);
  stage.id = 'demo-stage';
  stage.setAttribute('role', 'tabpanel');
  const panel = h('aside', 'demo-panel');
  panel.setAttribute('aria-label', 'Details');
  panel.tabIndex = 0;
  const body = h('div', 'demo-body', stage, panel);

  // The opening screens, shown while the walkthrough plays
  const dropzone = h('div', 'demo-dropzone',
    h('strong', 'demo-drop-title', 'Drop an app to see what it left behind.'),
    h('p', null, 'Artifact Atlas finds the app’s caches, logs, models and session files, and lets you remove them safely. The app itself is never opened.'),
    h('div', 'demo-drop-buttons', h('span', 'demo-btn primary', 'Choose App…'), h('span', 'demo-link', 'Scan a project folder')),
    h('span', 'demo-drop-caption', 'Sample apps'),
    h('div', 'demo-samples', ...SAMPLE_APPS.map(([name, mark]) => h('div', 'demo-sample', appTile(mark, 15), h('span', null, name), h('span', 'demo-muted', 'Sample')))));
  const scanMap = el('svg', { class: 'demo-scanmap' });
  const scanTitle = h('strong', null, 'Scanning Claude Code…');
  const scanPath = h('code', null, 'Preparing…');
  const scanMetrics = h('div', 'demo-scan-metrics');
  const scanView = h('div', 'demo-scan', scanMap, h('div', 'demo-scan-card', scanTitle, h('div', 'demo-scan-track', h('i')), scanPath, scanMetrics, h('span', 'demo-link', 'Cancel')));
  const intro = h('div', 'demo-intro', h('div', 'demo-drop', dropzone), scanView);
  intro.hidden = true;
  intro.setAttribute('aria-hidden', 'true');

  const review = h('div', 'demo-scrim');
  review.hidden = true;
  const toastBox = h('div', 'demo-toast');
  toastBox.setAttribute('role', 'status');
  root.append(titlebar, h('div', 'demo-main', toolbar, body, intro), review, toastBox);

  let toastTimer = 0;
  function toast(text) {
    clearTimeout(toastTimer);
    toastBox.textContent = text;
    toastBox.classList.add('on');
    toastTimer = setTimeout(() => toastBox.classList.remove('on'), 2600);
  }

  /* ---------- Drawing the map ---------- */

  const HALF_LABEL = 2.95; // half the width of a letter at the label's size, roughly
  const GLYPH = { app: null, session: 'session', folder: 'folder' };
  const iconFor = (item) => (item.kind === 'group' ? Icons.forArtifactType(item.type) : item.kind === 'file' ? Icons.forArtifactType(item.file.type) : GLYPH[item.kind]);
  const radiusOf = (item) =>
    item.kind === 'app' ? 30 : item.kind === 'file' ? Math.max(11, Math.min(18, 6 + Math.log10(Math.max(item.file.size, 100)) * 1.6)) : 6 + Math.log10(Math.max(bytesOf(item.files), 1000)) * 3;
  // A long name loses its middle, so its start and its ending stay readable
  const fit = (text, width) => {
    const max = Math.max(8, Math.floor(width / (HALF_LABEL * 2)));
    return text.length <= max ? text : `${text.slice(0, Math.ceil(max / 2) - 1)}…${text.slice(-Math.floor(max / 2))}`;
  };

  // In a narrow window a name of several words may take two lines
  function linesOf(item, layout) {
    const text = item.label;
    if (!layout.small || item.kind === 'file' || text.length * HALF_LABEL * 2 <= layout.labelWidth) return [text];
    const at = text.lastIndexOf(' ', Math.floor(layout.labelWidth / (HALF_LABEL * 2)));
    return at > 0 ? [text.slice(0, at), text.slice(at + 1)] : [text];
  }

  // Around the middle where there is room for a ring; in rows of three in a narrow window
  function placeMarks(children, width, height) {
    const count = children.length;
    // The lowest names stay above the bar a selection brings
    const cy = height / 2 - 24;
    if (width >= 520 || count < 3) {
      const room = Math.min(190, width / 2);
      const half = Math.max(...children.map((c) => Math.min(room / 2, c.label.length * HALF_LABEL)), 40);
      const rx = Math.max(0, Math.min(width * 0.38, width / 2 - half - 12));
      const ry = height / 2 - 60;
      return {
        center: [width / 2, cy], labelWidth: room, small: false,
        spots: children.map((c, i) => {
          const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
          return [width / 2 + Math.cos(angle) * rx, cy + Math.sin(angle) * ry];
        })
      };
    }
    const rows = Math.max(3, Math.ceil((count + 1) / 3));
    const cell = [width / 3, (height - 24) / rows];
    const middle = Math.floor((rows - 1) / 2) * 3 + 1;
    const at = (i) => [((i % 3) + 0.5) * cell[0], (Math.floor(i / 3) + 0.5) * cell[1] - 14];
    const free = Array.from({ length: rows * 3 }, (_, i) => i).filter((i) => i !== middle);
    const order = count === 4 ? [free[0], free[2], free[5], free[7]] : children.map((c, i) => free[Math.floor((i * free.length) / count)]);
    return { center: at(middle), labelWidth: cell[0] - 6, small: true, spots: order.map(at) };
  }

  let nodeEls = {};
  function drawNode(item, [x, y], index, layout, matches = null) {
    const isFile = item.kind === 'file';
    const isCenter = index < 0;
    const r = radiusOf(item) * (layout.small ? (item.kind === 'app' ? 0.62 : 0.82) : 1);
    const g = el('g', { class: `demo-node ${item.kind}${isFile ? ' ' + item.file.risk : ''}${isCenter ? ' center' : ''}` });
    g.append(el('circle', { cx: x, cy: y, r: r + 9, class: 'demo-hit' }));
    if (isFile && item.file.sessions.length > 1) g.append(el('circle', { cx: x, cy: y, r: r + 4, class: 'demo-shared' }));
    if (isFile) g.append(el('circle', { cx: x, cy: y, r: r + 5, class: 'demo-ring' }));
    g.append(item.kind === 'group' || item.kind === 'folder'
      ? el('rect', { x: x - r, y: y - r, width: r * 2, height: r * 2, rx: 5, class: 'demo-shape' })
      : el('circle', { cx: x, cy: y, r, class: 'demo-shape' }));
    const size = r * (item.kind === 'app' ? 1.15 : isFile ? 1.2 : 1.1);
    const glyph = el('g', { class: 'demo-glyph', transform: `translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})` });
    (item.kind === 'app' ? [APP_LOGO_PATH] : Icons.paths[iconFor(item)]).forEach((d) => glyph.append(el('path', { d })));
    g.append(glyph);

    let base = y + r + 14;
    if (!isFile) {
      // The share of each risk level, as in the app
      const width = Math.max(r * 2, 44);
      let bx = x - width / 2;
      RISKS.forEach((risk) => {
        const share = item.files.filter((f) => f.risk === risk).length / item.files.length;
        if (!share) return;
        g.append(el('rect', { x: bx, y: y + r + 5, width: Math.max(1, width * share - 1), height: 3, class: `demo-share-bar ${risk}` }));
        bx += width * share;
      });
      base += 7;
    }
    linesOf(item, layout).forEach((line, i) => {
      if (i) base += 13;
      g.append(el('text', { x, y: base, 'text-anchor': 'middle' }, fit(line, layout.labelWidth)));
    });
    const meta = matches === null ? countAndSize(item.files) : `${matches} of ${plural(item.files.length, 'file')}`;
    if (!isFile) g.append(el('text', { x, y: base + 14, 'text-anchor': 'middle', class: 'meta' }, meta));
    g.style.setProperty('--d', `${isCenter ? 0 : 0.08 + index * 0.05}s`);

    const activate = isFile ? () => openFile(item.file) : !isCenter && item.go ? () => go(item.go) : null;
    if (activate) {
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', isFile ? `${item.label}, ${RISK[item.file.risk]}` : `${item.label}, ${meta}, open`);
      g.addEventListener('click', activate);
      g.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        activate();
      });
    }
    nodeLayer.append(g);
    return g;
  }

  const isFiltered = () => Boolean(state.search || state.risk || state.origin);
  // As in the app: every word of the search is somewhere in the path, whatever its case or accents
  const searchKey = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\u0131/g, 'i');
  const matching = () => {
    const words = searchKey(state.search).split(/\s+/).map((w) => w.replace(/^~(?=\/)/, '')).filter(Boolean);
    return live().filter((f) =>
      (!state.risk || f.risk === state.risk) && (!state.origin || f.origin === state.origin) && words.every((w) => searchKey(f.path).includes(w)));
  };

  let level = null;
  function drawLevel(animate) {
    level = buildLevel(state.level);
    state.level = level.id;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    renderCrumbs();
    if (!width || !height) return;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    edgeLayer.textContent = '';
    nodeLayer.textContent = '';
    nodeEls = {};
    const found = matching();
    mapNote.hidden = !isFiltered();
    if (isFiltered()) {
      // As in the app: the files are listed in the details, and a mark stays while a file it
      // stands for matches
      const what = state.search ? `“${state.search}”` : 'these filters';
      const here = level.children.some((c) => c.files.some((f) => found.includes(f)));
      mapNote.textContent = found.length ? `${plural(found.length, 'file')} ${found.length === 1 ? 'matches' : 'match'} ${what}${here ? '' : ', but not in the part of the map that is open'}. Listed in the details.` : `No files in this scan match ${what}.`;
    }
    const countOf = (c) => c.files.filter((f) => found.includes(f)).length;
    const hides = (c) => isFiltered() && !countOf(c);
    const layout = placeMarks(level.children, width, height);
    level.children.forEach((c, i) => {
      if (hides(c)) return;
      const [x, y] = layout.spots[i];
      const line = el('line', { x1: layout.center[0], y1: layout.center[1], x2: x, y2: y, class: `demo-edge ${c.kind === 'file' ? c.file.origin : 'recorded'}` });
      line.style.setProperty('--d', `${0.08 + i * 0.05}s`);
      edgeLayer.append(line);
    });
    drawNode(level.center, layout.center, -1, layout);
    level.children.forEach((c, i) => {
      if (hides(c)) return;
      const g = drawNode(c, layout.spots[i], i, layout, isFiltered() ? countOf(c) : null);
      if (c.kind === 'file') nodeEls[c.file.id] = g;
    });
    svg.classList.remove('enter');
    if (animate && !reducedMotion) {
      void svg.getBoundingClientRect();
      svg.classList.add('enter');
    }
    markPicked();
  }

  function markPicked() {
    svg.classList.toggle('traced', Boolean(state.open && nodeEls[state.open]));
    for (const id in nodeEls) nodeEls[id].classList.toggle('picked', state.picked.includes(id));
  }

  function renderCrumbs() {
    const parent = level.crumbs[level.crumbs.length - 2];
    crumbBar.textContent = '';
    if (parent) {
      const up = button('demo-crumb-up', '←', () => go(parent.id));
      up.setAttribute('aria-label', 'Up one level');
      crumbBar.append(up);
    }
    const trail = h('div', 'demo-crumbs');
    level.crumbs.forEach((c, i) => {
      if (i) trail.append(h('span', 'demo-crumb-sep', '/'));
      trail.append(i === level.crumbs.length - 1 ? h('span', 'demo-crumb current', c.title) : button('demo-crumb', c.title, () => go(c.id)));
    });
    const by = select('Group the map by', [['kind', 'Kind'], ['risk', 'Cleanup risk'], ['origin', 'Origin']], (v) => go(v === 'kind' ? 'root' : `root:${v}`));
    by.value = level.grouping;
    crumbBar.append(trail, h('span', 'demo-crumb-note', 'Click a mark to open it.'), h('span', 'demo-groupby', h('span', null, 'Group by'), by));
  }

  /* ---------- Details ---------- */

  const kv = (key, value, cls) => h('div', `demo-kv ${cls || ''}`, h('span', 'demo-key', ...[].concat(key)), h('span', 'demo-val', value));
  const section = (title, ...children) => h('section', 'demo-section', title && h('h4', null, ...[].concat(title)), ...children);
  const note = (text) => h('p', 'demo-note', text);
  const riskLabel = (risk) => h('span', 'demo-risk', h('i', 'dot ' + risk), RISK[risk]);
  const head = (iconName, kind, title) => [h('div', 'demo-kind', icon(iconName, 14), kind), h('h3', 'demo-title', title)];
  const riskRows = (list) => RISKS.filter((r) => list.some((f) => f.risk === r)).map((r) => kv([h('i', 'dot ' + r), RISK[r]], plural(list.filter((f) => f.risk === r).length, 'file')));

  function promptCards(ids) {
    if (!ids.length) return null;
    return section(ids.length > 1 ? 'Starting prompts' : 'Starting prompt',
      ...ids.map((id) => h('div', 'demo-prompt', h('div', null, h('strong', null, 'Session'), h('span', null, SESSIONS[id].at)), h('p', null, SESSIONS[id].prompt))),
      note('Read from the session’s own record just now. Artifact Atlas does not keep it.'));
  }

  function matchesHtml() {
    const found = matching();
    const clear = button('demo-textlink', 'Clear', () => {
      search.value = riskFilter.value = originFilter.value = '';
      state.search = state.risk = state.origin = '';
      filterChanged();
    });
    return h('section', 'demo-matches',
      h('div', 'demo-matches-head', h('strong', null, found.length ? `${plural(found.length, 'file')} ${found.length === 1 ? 'matches' : 'match'} · ${formatBytes(bytesOf(found))}` : 'No files match'), clear),
      ...found.map((f) => {
        const b = button('demo-match', null, () => { state.level = `kind:${f.type}`; state.level = levelWith(f); drawLevel(false); openFile(f); });
        b.append(h('i', 'dot ' + f.risk), h('span', null, f.label), h('span', 'demo-muted', formatBytes(f.size)));
        return b;
      }),
      found.length ? button('demo-btn wide', `Select All ${plural(found.length, 'File')}`, () => pick(found)) : null);
  }
  // The level of a file's kind in which the file itself has a mark
  function levelWith(f) {
    let id = `kind:${f.type}`;
    for (let i = 0; i < 8; i++) {
      const next = buildLevel(id).children.find((c) => c.kind !== 'file' && c.files.includes(f));
      if (!next) break;
      id = next.go;
    }
    return id;
  }

  function scanSummary() {
    const all = live();
    const total = bytesOf(all);
    const own = all.filter((f) => !inProject(f));
    const recorded = all.filter((f) => inProject(f) && f.origin === 'recorded');
    const bar = h('div', 'demo-share');
    ['safe', 'review', 'high'].forEach((r) => {
      const seg = h('i', r);
      seg.style.width = `${(bytesOf(all.filter((f) => f.risk === r)) / total) * 100}%`;
      bar.append(seg);
    });
    const largest = all.reduce((a, b) => (b.size > a.size ? b : a));
    return [
      h('h3', 'demo-title', 'Details'),
      note('Select an item to see where it came from and whether it is safe to remove.'),
      section('This scan', h('div', 'demo-total', h('strong', null, formatBytes(total)), h('span', 'demo-muted', `${plural(all.length, 'file')} · 2 sessions`)), bar),
      section('Where it is',
        kv('Made with Claude Code', `${formatBytes(bytesOf(recorded))} recorded + 0 B likely`),
        kv('Claude Code’s own folders', countAndSize(own)),
        kv('Your project folders', countAndSize(all.filter((f) => inProject(f) && f.origin !== 'recorded')))),
      section('Traced to a prompt',
        kv('From a session', countAndSize(all.filter((f) => f.sessions.length))),
        kv('The app as a whole', countAndSize(own.filter((f) => !f.sessions.length))),
        kv('Your project files', countAndSize(all.filter((f) => inProject(f) && !f.sessions.length))),
        note('Open Sessions on the map: each is named by the prompt that started it and shows what it cost.')),
      section('By cleanup risk', ...RISKS.map((r) => kv([h('i', 'dot ' + r), RISK[r]], countAndSize(all.filter((f) => f.risk === r))))),
      section('By origin', ...Object.keys(ORIGIN).map((o) => kv([h('i', 'demo-line ' + o), o === 'unknown' ? 'Unknown, in your project folders' : ORIGIN[o]], plural(all.filter((f) => f.origin === o).length, 'file')))),
      section('By kind', ...Object.keys(KIND)
        .map((type) => [type, all.filter((f) => f.type === type)])
        .filter(([, list]) => list.length)
        .sort((a, b) => bytesOf(b[1]) - bytesOf(a[1]))
        .map(([type, list]) => kv([icon(Icons.forArtifactType(type), 14), KIND[type]], countAndSize(list)))),
      section('Largest file', kv(largest.label, formatBytes(largest.size)))
    ];
  }

  function groupDetails() {
    const c = level.center;
    const s = level.session && SESSIONS[level.session];
    const out = [
      ...head(iconFor(c), c.kind === 'session' ? 'Session' : c.kind === 'group' ? 'Kind' : c.path ? 'Folder' : 'Group', c.label),
      h('div', 'demo-kvs', kv('Files', String(c.files.length)), kv('Size', formatBytes(bytesOf(c.files))), ...riskRows(c.files), c.path ? kv('Path', `~${c.path}`, 'mono') : null)
    ];
    if (!s) {
      out.push(note('Cleanup moves files one by one; protected files are never moved.'), button('demo-btn wide', `Select These ${plural(c.files.length, 'File')}`, () => pick(c.files)));
      const from = /^session:(\w)/.exec(level.id);
      if (from) out.push(promptCards([from[1]]));
      return out;
    }
    const parts = { output: [], kept: [], record: [] };
    c.files.forEach((f) => parts[partOf(f)].push(f));
    const cost = [...parts.kept, ...parts.record];
    const shared = c.files.filter((f) => f.sessions.length > 1).length;
    out.push(
      section('What this prompt cost',
        h('div', 'demo-cost', h('strong', null, formatBytes(bytesOf(cost))), h('span', 'demo-muted', `at least ${plural(cost.length, 'file')} beyond its output${shared ? ` · ${shared} shared with other sessions` : ''}`)),
        kv('Its output', countAndSize(parts.output)), kv('Created elsewhere', '0 files · 0 B'), kv('Kept by the app for it', countAndSize(parts.kept)), kv('Its own record', countAndSize(parts.record)),
        leftoversButton(s.id),
        note('Selects files it created outside your projects and files the app keeps for this session only. Its record, your project files and files shared with other sessions stay. Every file is reviewed before it moves.')),
      promptCards([s.id]));
    return out;
  }

  function leftoversButton(id) {
    const b = button('demo-btn wide', 'Select What It Left Behind', () => selectLeftovers(id));
    b.id = 'demo-leftovers';
    return b;
  }
  function selectLeftovers(id) {
    const left = leftoversOf(id);
    if (!left.length) return toast('Nothing left behind to select.');
    pick(left, `Selected ${plural(left.length, 'file')} this session left behind. Review ${left.length === 1 ? 'it' : 'them'} before moving.`);
  }

  function fileDetails(f) {
    const reasons = (title, keys) => (keys.length ? h('div', 'demo-why', h('strong', null, title), h('ul', null, ...keys.map((k) => h('li', null, SAYS[k])))) : null);
    const how = f.origin === 'recorded'
      ? f.type === 'SESSION_HISTORY' ? 'The session’s own record on this disk.' : 'A tool call in the session’s record names this exact file.'
      : f.origin === 'likely'
        ? f.sessions.length ? 'The session’s ID is in the file’s path, or it belongs to a file the session wrote. No tool call names it.' : 'It is in one of the app’s own folders. No session record names it.'
        : 'No session record names this file. A matching time is not treated as evidence.';
    return [
      ...head(Icons.forArtifactType(f.type), FILE_KIND[f.type], f.label),
      h('div', 'demo-meta', riskLabel(f.risk), h('span', null, ORIGIN[f.origin])),
      h('div', 'demo-kvs', kv('Size', formatBytes(f.size)), kv('Modified', 'Nov 10, 2026, 3:00 PM'), kv('Sessions', String(f.sessions.length)), kv('Path', `~${f.path}`, 'mono')),
      promptCards(f.sessions),
      f.what ? section(['What it is', h('span', 'demo-tag', 'Documented')], note(f.what)) : null,
      section(`Why “${RISK[f.risk]}”`, reasons('Speaks for removing it', f.pro), reasons('Speaks for keeping it', f.con)),
      section('If you remove it', note(f.lose)),
      section('How we know', h('div', 'demo-evidence', h('strong', null, f.sessions.length ? `Session ${SESSIONS[f.sessions[0]].label}` : f.origin === 'likely' ? 'Claude Code' : 'No session found'), h('span', 'demo-strength ' + f.origin, f.origin[0].toUpperCase() + f.origin.slice(1))), note(how))
    ];
  }

  // Sizes: what the chosen row consists of
  function rowDetails() {
    const list = live().filter((f) => f.type === state.row).sort((a, b) => b.size - a.size);
    return [
      ...head(iconFor({ kind: 'group', type: state.row }), 'Kind', KIND[state.row]),
      h('div', 'demo-kvs', kv('Files', String(list.length)), kv('Size', formatBytes(bytesOf(list))), ...riskRows(list)),
      button('demo-btn wide', list.length === 1 ? 'Select Its File' : 'Select Its Files', () => pick(list)),
      button('demo-textlink', 'Show on Map', () => { state.view = 'map'; go(`kind:${state.row}`); }),
      section(list.length === 1 ? 'Its file' : 'Its files', ...list.map((f) => {
        const b = button('demo-match', null, () => openFile(f));
        b.append(h('i', 'dot ' + f.risk), h('span', null, f.label), h('span', 'demo-muted', formatBytes(f.size)));
        return b;
      }))
    ];
  }

  function renderPanel() {
    // Beside the map and the sizes; the other views have the whole window
    panel.hidden = state.view !== 'map' && state.view !== 'sizes';
    body.classList.toggle('wide', panel.hidden);
    if (panel.hidden) return panel.replaceChildren();
    if (state.view === 'sizes') {
      panel.replaceChildren(...(state.open ? [button('demo-textlink', 'Close Details', () => { state.open = null; render(); }), ...fileDetails(byId[state.open])] : rowDetails()).filter(Boolean));
      panel.scrollTop = 0;
      return;
    }
    const parts = state.open ? fileDetails(byId[state.open]) : level.id.startsWith('root') ? scanSummary() : groupDetails();
    panel.replaceChildren(...(isFiltered() ? [matchesHtml()] : []), ...parts.filter(Boolean));
    panel.scrollTop = 0;
  }

  /* ---------- The other tabs ---------- */

  const pageHead = (title, text, ...extra) => h('div', 'demo-pagehead', h('div', null, h('h3', null, title), h('p', null, text)), ...extra);
  const card = (title, ...children) => h('section', 'demo-card', h('h4', null, title), ...children);
  const figure = (value, label) => h('div', 'demo-figure', h('strong', null, value), h('span', null, label));

  function sizesPage() {
    const all = live();
    const group = (rs) => bytesOf(all.filter((f) => rs.includes(f.risk)));
    const bar = h('div', 'demo-share tall');
    [['safe', ['safe']], ['review', ['review']], ['high', ['high', 'protected']]].forEach(([cls, rs]) => {
      const seg = h('i', cls);
      seg.style.width = `${(group(rs) / bytesOf(all)) * 100}%`;
      bar.append(seg);
    });
    const sum = (value, label, cls) => h('div', 'demo-figure small', h('strong', null, formatBytes(value)), h('span', null, cls ? h('i', 'dot ' + cls) : null, label));
    const kinds = Object.keys(KIND).map((type) => [type, all.filter((f) => f.type === type)]).filter(([, l]) => l.length);
    const most = Math.max(...kinds.map(([, l]) => bytesOf(l)));
    const ORDER = { size: (a, b) => bytesOf(b[1]) - bytesOf(a[1]), files: (a, b) => b[1].length - a[1].length || ORDER.size(a, b), name: (a, b) => KIND[a[0]].localeCompare(KIND[b[0]]) };
    kinds.sort(ORDER[state.order]);
    if (!kinds.some(([type]) => type === state.row)) state.row = kinds[0][0];
    // A kind has the color of the risk most of its space has
    const main = (list) => RISKS.reduce((a, b) => (bytesOf(list.filter((f) => f.risk === b)) > bytesOf(list.filter((f) => f.risk === a)) ? b : a));
    return [
      pageHead('Disk space', 'Real space on disk. Files that share the same data are counted once.'),
      h('div', 'demo-figures', sum(bytesOf(all), 'Total'), sum(group(['safe']), RISK.safe, 'safe'), sum(group(['review']), RISK.review, 'review'), sum(group(['high', 'protected']), 'High risk or protected', 'high')),
      bar,
      h('div', 'demo-rows', ...kinds.map(([type, list]) => {
        const fill = h('i', main(list));
        fill.style.width = `${Math.max(2, (bytesOf(list) / most) * 100)}%`;
        const row = button(`demo-row${type === state.row ? ' on' : ''}`, null, () => { state.row = type; state.open = null; render(); });
        row.setAttribute('aria-pressed', String(type === state.row));
        row.append(h('span', 'demo-row-name', h('strong', null, icon(Icons.forArtifactType(type), 14), KIND[type]), h('span', 'demo-muted', plural(list.length, 'file'))), h('span', 'demo-row-bar', fill), h('span', 'demo-row-size', formatBytes(bytesOf(list))));
        return row;
      }))
    ];
  }

  function insightsPage() {
    const suggested = live().filter((f) => !inProject(f) && (f.risk === 'safe' || f.type === 'REGENERABLE_CACHE'));
    const folders = [...new Set(suggested.map(folderOf))].map((d) => [d, suggested.filter((f) => folderOf(f) === d)]).sort((a, b) => bytesOf(b[1]) - bytesOf(a[1]));
    const built = live().filter((f) => folderOf(f) === PROJECT + '/dist');
    return [
      pageHead('Insights', 'What changed since the last scan, the larger leftovers of your projects, and files with identical content.'),
      card('Space you can get back', figure(formatBytes(bytesOf(suggested)), 'once it is deleted from the Quarantine'),
        note('Safe files, and the folders suggested below. Moving a file to the Quarantine frees nothing yet: its space comes back when it is deleted there, after 7 days for a suggested cleanup, or when you empty old files after 30.')),
      card('Suggested cleanup', figure(formatBytes(bytesOf(suggested)), `${plural(folders.length, 'folder')} the app has left untouched for at least 7 days`),
        button('demo-btn primary', 'Clean Up…', () => toast('In the app, this lists every file and the day it is deleted before anything moves.')),
        ...folders.map(([d, list]) => h('div', 'demo-folder', h('code', null, `~${d}`), h('span', 'demo-muted', countAndSize(list)))),
        note('Only files the app keeps for itself and can make again: never your projects, settings, skills, session records, protected or high-risk files.')),
      card('Since the last scan', note('This is the first scan of this app. The next one shows what changed.')),
      built.length ? card('Build outputs', figure(formatBytes(bytesOf(built)), `${plural(built.length, 'file')} in neural-search-engine/dist, usually rebuilt with npm run build`)) : null,
      card('Identical files', note('Files with exactly the same content in different places. Compared only when you ask, by reading them; nothing is changed.'))
    ];
  }

  // One bar of parts with their names below, as Wrapped draws them
  function partsBar(parts) {
    const bar = h('div', 'demo-parts');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', parts.map(([name, share]) => `${name} ${share}%`).join(', '));
    parts.forEach(([, share], i) => {
      const seg = h('i', `s${i + 1}`, share > 9 ? `${share}%` : '');
      seg.style.flexGrow = share;
      bar.append(seg);
    });
    return [bar, h('div', 'demo-partnames', ...parts.map(([name], i) => h('span', null, h('i', `s${i + 1}`), name)))];
  }

  function wrappedPage() {
    return [
      pageHead('Wrapped', 'How the work went: how many prompts each step took, where it got stuck, and the words you added after a first prompt. Prompts are read from this app’s records now and shown only here; nothing of them is kept.'),
      card('Claude Code in all recorded time',
        h('div', 'demo-figures', figure('2', 'sessions'), figure('5', 'prompts'), figure('5 min', 'active time'), figure('7', 'files written')),
        h('p', 'demo-say', 'You worked with Claude Code in 2 sessions: 5 prompts over about 5 minutes of active time.')),
      card('How requests went', h('p', 'demo-say', 'A request usually took one follow-up prompt. In 1 of 3 requests (33%) you seem to have had to correct it, going by your wording.')),
      card('What stayed', h('p', 'demo-say', 'Of the 7 files it wrote, 4 were changed by you or another program while no session ran and 3 are gone.'), ...partsBar([['Changed outside sessions', 57], ['Gone', 43]])),
      card('What it wrote', h('p', 'demo-say', 'Most of what it wrote was TypeScript: 54% of 214 lines.'), ...partsBar([['TypeScript', 54], ['JavaScript', 19], ['Markdown', 14], ['Python', 12], ['JSON', 1]]))
    ];
  }

  const baseName = (name) => name.slice(name.lastIndexOf('/') + 1);
  function fileMeta([name, gone]) {
    const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
    return [dir, gone ? 'not there any more' : ''].filter(Boolean).join(' · ');
  }
  function promptRow(i, meta) {
    const b = button('demo-netrow', null, () => openPrompt(i));
    b.dataset.prompt = i;
    b.append(h('span', null, PROMPTS[i].text), h('span', 'demo-muted', `10 Nov · ${meta || PROMPTS[i].meta}`));
    return b;
  }
  const netLegend = (parts) => h('div', 'demo-legend net', ...parts.map(([cls, text]) => h('span', null, h('i', 'demo-netkey ' + cls), text)));

  function networkPage() {
    const intro = pageHead('Network', 'Which files each prompt looked at and changed, and which later prompt came back to them. Open a prompt to see what the app did for it, step by step.');
    if (state.prompt !== null) {
      const p = PROMPTS[state.prompt];
      return [
        intro,
        button('demo-textlink back', '‹ All Prompts', () => openPrompt(null)),
        h('p', 'demo-asked', p.text), h('span', 'demo-muted', '10 Nov · neural-search-engine'),
        h('h4', 'demo-colhead', 'What it did, in order'),
        note(`${p.calls}. In the app you also see what the AI wrote and thought between these steps, where the record has it.`),
        h('ol', 'demo-path', ...p.path.map(([title, list]) => h('li', title === 'Changed' ? 'changed' : null, h('span', null, title), ...list.map((f) => h('span', 'demo-chip', baseName(NET_FILES[f][0])))))),
        note('No test, build or check is recorded after its last change.'),
        p.after ? h('h4', 'demo-colhead', 'Later prompts that came back to its files') : null,
        p.after ? promptRow(p.after, p.again) : null
      ];
    }
    const links = el('svg', { class: 'demo-links-svg', 'aria-hidden': 'true' });
    return [
      intro,
      h('p', 'demo-say', '3 of 5 prompts changed files, 7 files in all. 2 came back to a file an earlier prompt had changed.'),
      h('div', 'demo-net', links,
        h('div', 'demo-netcol', h('h4', 'demo-colhead', 'Prompts, newest first'), ...[2, 1, 0].map((i) => promptRow(i))),
        h('div', 'demo-netcol', h('h4', 'demo-colhead', 'Files'), ...NET_ORDER.map((i) => {
          const row = h('div', 'demo-netrow file', h('span', null, baseName(NET_FILES[i][0])));
          const meta = fileMeta(NET_FILES[i]);
          if (meta) row.append(h('span', 'demo-muted', meta));
          row.dataset.file = i;
          return row;
        }))),
      netLegend([['changed', 'Changed'], ['read', 'Looked at'], ['back', 'Came back to its file']])
    ];
  }

  // The curves between prompts and files, from where the rows are now
  function drawLinks() {
    const net = page.querySelector('.demo-net');
    if (!net || page.hidden) return;
    const links = net.querySelector('svg');
    const box = net.getBoundingClientRect();
    links.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    links.textContent = '';
    const side = (selector, right) => {
      const r = net.querySelector(selector).getBoundingClientRect();
      return [(right ? r.right : r.left) - box.left, r.top + r.height / 2 - box.top];
    };
    PROMPTS.forEach((p, i) => {
      const a = side(`[data-prompt="${i}"]`, true);
      const link = (f, cls) => {
        const b = side(`[data-file="${f}"]`, false);
        const mid = (a[0] + b[0]) / 2;
        links.append(el('path', { d: `M${a[0]} ${a[1]}C${mid} ${a[1]} ${mid} ${b[1]} ${b[0]} ${b[1]}`, class: cls, 'data-p': i }));
      };
      p.read.forEach((f) => link(f, 'read'));
      p.changed.forEach((f) => link(f, 'changed'));
      if (!p.after) return;
      const [x, y1] = side(`[data-prompt="${i}"]`, false);
      const y2 = side(`[data-prompt="${p.after}"]`, false)[1];
      const reach = Math.min(22, x);
      links.append(el('path', { d: `M${x} ${y1}C${x - reach} ${y1} ${x - reach} ${y2} ${x} ${y2}`, class: 'back', 'data-p': i }));
    });
  }
  // A prompt under the pointer or the keyboard keeps its own links, the others step back
  const trace = (ev) => {
    const row = ev.type === 'pointerover' || ev.type === 'focusin' ? ev.target.closest('.demo-net [data-prompt]') : null;
    page.querySelectorAll('.demo-links-svg path').forEach((p) => p.classList.toggle('dim', Boolean(row) && p.dataset.p !== row.dataset.prompt));
  };
  ['pointerover', 'pointerleave', 'focusin', 'focusout'].forEach((type) => page.addEventListener(type, trace));

  function openPrompt(i) {
    state.prompt = i;
    render();
    if (!tour.running) {
      const next = i === null ? page.querySelector('[data-prompt]') : page.querySelector('.back');
      if (next) next.focus();
    }
  }

  function quarantinePage() {
    const now30 = new Date(Date.now() + 30 * 86400000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const inside = state.vault.filter((v) => v.held);
    return [
      pageHead('Quarantine', 'Removed files are kept here and can be put back. A cleanup you scheduled is deleted on its date; anything else can be emptied after 30 days, from a list you confirm.'),
      inside.length ? h('p', 'demo-heldline', h('span', null, h('strong', null, formatBytes(bytesOf(inside.map((v) => byId[v.id])))), ` still on this disk, in ${plural(inside.length, 'file')}`), h('span', 'demo-muted', `The next file can be emptied on ${now30}`)) : null,
      h('div', 'demo-vault', ...(state.vault.length
        ? state.vault.map((v) => {
          const f = byId[v.id];
          const row = h('div', 'demo-qrow', h('div', null,
            h('p', null, h('strong', null, f.label), h('span', null, formatBytes(f.size)), h('span', 'demo-muted', `${v.held ? 'Removed' : 'Restored'} ${v.at}`)),
            h('code', null, `~${f.path}`),
            f.sessions.length ? h('p', 'demo-from', 'From the session ', h('strong', null, SESSIONS[f.sessions[0]].label)) : null));
          if (v.held) {
            const back = button('demo-btn', 'Put Back', () => putBack(v.id));
            back.setAttribute('aria-label', `Put back ${f.label}`);
            row.append(back);
          }
          return row;
        })
        : [h('p', 'demo-empty', 'Nothing in Quarantine. Select files on the map and choose Move to Quarantine.')]))
    ];
  }

  const PAGES = { sizes: sizesPage, insights: insightsPage, wrapped: wrappedPage, network: networkPage, quarantine: quarantinePage };

  /* ---------- What the visitor and the walkthrough do ---------- */

  function go(id) {
    const hadFocus = mapView.contains(document.activeElement) && document.activeElement.tagName !== 'SELECT';
    state.level = id;
    state.open = null;
    state.view = 'map';
    render();
    drawLevel(true);
    renderPanel();
    // The mark or crumb that was used is gone: the keyboard goes on at the first mark
    const first = nodeLayer.querySelector('[tabindex]');
    if (hadFocus && first) first.focus({ preventScroll: true });
  }
  function show(view) {
    state.view = view;
    state.prompt = null;
    // A file's details close with the view they were opened in
    if (view !== 'map') state.open = null;
    render();
  }
  function openFile(f) {
    state.open = f.id;
    state.picked = [f.id];
    render();
  }
  function pick(list, message) {
    state.picked = list.map((f) => f.id);
    state.open = null;
    render();
    if (message) toast(message);
  }
  function filterChanged() {
    state.open = null;
    if (state.view !== 'map') state.view = 'map';
    render();
    drawLevel(false);
    renderPanel();
  }

  function renderAction() {
    const list = state.picked.map((id) => byId[id]).filter((f) => !isHeld(f.id));
    state.picked = list.map((f) => f.id);
    action.hidden = !list.length || state.view === 'quarantine';
    if (action.hidden) return;
    const move = button('demo-btn primary', 'Move to Quarantine…', () => openReview());
    move.id = 'demo-move';
    action.replaceChildren(
      h('div', null, h('strong', null, `${plural(list.length, 'file')} selected`), h('span', 'demo-muted', formatBytes(bytesOf(list)))),
      h('div', null,
        button('demo-link optional', 'Show in Finder', () => toast('The app opens the folder in Finder or File Explorer. These sample files are not on your disk.')),
        button('demo-link', 'Deselect', () => { state.picked = []; state.open = null; render(); }),
        move));
  }

  // The review before anything moves: what goes, what stays and why
  let reviewed = [];
  let focusBefore = null;
  function openReview(anyway) {
    const list = state.picked.map((id) => byId[id]);
    const bulk = list.length > 1;
    const why = (f) =>
      f.risk === 'protected' ? 'Protected files are never moved.'
        : f.risk === 'high' || (bulk && f.origin === 'unknown')
          ? bulk ? 'High-risk files and files of unknown origin are not moved together with others. Select this one on its own.' : 'A high-risk file moves only after you confirm it.'
          : '';
    const stays = list.filter((f) => why(f) && !(anyway && f.risk !== 'protected'));
    reviewed = list.filter((f) => !stays.includes(f));
    const item = (f, text) => h('div', 'demo-reviewed', h('p', null, h('strong', null, f.label), h('span', null, formatBytes(f.size))), h('p', null, riskLabel(f.risk), h('span', 'demo-muted', ORIGIN[f.origin])), h('code', null, `~${f.path}`), note(text));
    const confirm = button('demo-btn primary', 'Move to Quarantine', moveReviewed);
    confirm.id = 'demo-confirm';
    confirm.disabled = !reviewed.length;
    const title = h('h3', null, 'Move to Quarantine');
    title.id = 'demo-review-title';
    const dialog = h('div', 'demo-dialog',
      h('header', null, title, button('demo-link', 'Close', closeReview)),
      h('div', 'demo-dialog-body',
        h('div', 'demo-sum', h('p', null, h('strong', null, `${plural(reviewed.length, 'file')} will be moved`), h('strong', null, formatBytes(bytesOf(reviewed)))), note('Each file is checked again right before it moves. You can put files back from Quarantine at any time.')),
        reviewed.length ? h('h4', null, 'To be moved') : null, ...reviewed.map((f) => item(f, f.what || f.lose)),
        stays.length ? h('h4', null, `Not moved (${stays.length})`) : null, ...stays.map((f) => item(f, why(f))),
        !bulk && stays.length && stays[0].risk === 'high' ? button('demo-btn', 'Move It Anyway', () => openReview(true)) : null),
      h('footer', null, button('demo-link', 'Cancel', closeReview), confirm));
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', title.id);
    if (review.hidden) focusBefore = document.activeElement;
    review.replaceChildren(dialog);
    review.hidden = false;
    if (!tour.running) (reviewed.length ? confirm : dialog.querySelector('button')).focus();
  }
  function closeReview() {
    review.hidden = true;
    if (!tour.running && focusBefore && focusBefore.isConnected) focusBefore.focus();
  }
  review.addEventListener('click', (ev) => { if (ev.target === review) closeReview(); });
  // Tab stays inside the dialog, as in the app's
  review.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab') return;
    const all = [...review.querySelectorAll('button:not(:disabled)')];
    const edge = ev.shiftKey ? all[0] : all[all.length - 1];
    if (document.activeElement !== edge) return;
    ev.preventDefault();
    (ev.shiftKey ? all[all.length - 1] : all[0]).focus();
  });

  function moveReviewed() {
    const count = reviewed.length;
    const at = now();
    state.vault = [...reviewed.map((f) => ({ id: f.id, at, held: true })), ...state.vault.filter((v) => !reviewed.some((f) => f.id === v.id))];
    state.picked = [];
    state.open = null;
    state.view = 'quarantine';
    review.hidden = true;
    render();
    toast(`Moved ${plural(count, 'file')} to Quarantine. The space is freed when you empty old files there.`);
    if (!tour.running) tabOf.quarantine.focus();
  }
  function putBack(id) {
    Object.assign(state.vault.find((v) => v.id === id), { held: false, at: now() });
    render();
    toast('Put back.');
    if (!tour.running) tabOf.quarantine.focus();
  }

  /* ---------- Render ---------- */

  let drawnFor = '';
  function render() {
    held.textContent = state.vault.filter((v) => v.held).length;
    VIEWS.forEach(([id]) => {
      const on = state.view === id;
      tabOf[id].setAttribute('aria-selected', String(on));
      tabOf[id].tabIndex = on ? 0 : -1;
    });
    stage.setAttribute('aria-labelledby', tabOf[state.view].id);
    mapView.hidden = state.view !== 'map';
    page.hidden = !mapView.hidden;
    // The map is drawn again only when it shows something else
    const key = [state.level, live().length, canvas.clientWidth, canvas.clientHeight].join();
    if (!mapView.hidden && key !== drawnFor) {
      drawLevel(false);
      drawnFor = [state.level, live().length, canvas.clientWidth, canvas.clientHeight].join();
    } else {
      level = buildLevel(state.level);
    }
    markPicked();
    page.className = `demo-page ${state.view}`;
    if (!page.hidden) {
      page.replaceChildren(...PAGES[state.view]().filter(Boolean));
      page.scrollTop = 0;
      drawLinks();
    } else {
      page.textContent = '';
    }
    renderTools();
    renderPanel();
    renderAction();
  }

  // Escape closes the review, or goes up a level, while the pointer or the focus is in the window
  let pointerInside = false;
  root.addEventListener('pointerenter', () => { pointerInside = true; });
  root.addEventListener('pointerleave', () => { pointerInside = false; });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !(pointerInside || root.contains(document.activeElement))) return;
    if (!review.hidden) closeReview();
    else if (state.view === 'map' && level.crumbs.length > 1) go(level.crumbs[level.crumbs.length - 2].id);
  });

  /* ---------- The Mac around the window ---------- */

  let finderSource = null;
  const pointerSvg = () => {
    const cursor = el('svg', { viewBox: '0 0 16 20', class: 'demo-cursor' });
    cursor.append(el('path', { d: 'M1 1v15l4-3.6 2.7 6 2.4-1.1-2.7-5.9H13z' }));
    return cursor;
  };
  const tile = h('div', 'demo-tile', appTile('logo:claudecode', 24), h('span', 'demo-tile-name', 'Claude Code'), pointerSvg());
  tile.hidden = true;
  tile.setAttribute('aria-hidden', 'true');
  // The pointer that shows what the walkthrough clicks
  const hand = h('div', 'demo-hand', pointerSvg());
  hand.setAttribute('aria-hidden', 'true');
  root.append(hand);

  if (desktop) {
    const bar = h('div', 'window-bar', h('i'), h('i'), h('i'), h('span', null, 'Applications'));
    const grid = h('div', 'finder-grid', ...SAMPLE_APPS.map(([name, mark], i) => {
      const t = appTile(mark, 22);
      if (i === 0) finderSource = t;
      return h('div', 'finder-item', t, h('span', null, name));
    }));
    const finder = h('div', 'finder', bar, grid);
    finder.setAttribute('aria-hidden', 'true');
    desktop.append(finder, tile);
    const dock = document.getElementById('mac-dock');
    if (dock) {
      [['folder', ''], ['logo:claudecode', ''], ['logo:cursor', ''], ['logo:codex', ''], ['logo:visualstudiocode', ''], ['atlas', 'running']].forEach(([name, cls]) => dock.append(h('span', 'dock-item ' + cls, appTile(name, 20))));
    }
    const clock = document.getElementById('mac-clock');
    if (clock) {
      const d = new Date();
      clock.textContent = `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    }
  }

  /* ---------- Walkthrough ---------- */

  const STEPS = ['Drop an app', 'Scan', 'See the totals', 'Open a prompt', 'Follow its files', 'Review leftovers', 'Quarantine', 'Put back'];
  const steps = h('ol', 'demo-steps', ...STEPS.map((label) => h('li', null, h('span', null, label))));
  const replay = button('demo-replay', '', () => (tour.running ? stopTour() : playTour()));
  replay.id = 'demo-replay';
  const guide = h('div', 'demo-guide', steps, replay);
  if (mac) mac.before(guide);
  else root.prepend(guide);

  // Folders as the scan meets them, with where they stand on the scan's own map
  const SCAN = [
    ['projects/…', '~/.claude/projects', 2], ['.claude/debug', '~/.claude/debug', 1], ['.claude/plugins', '~/.claude/plugins', 5], ['shell-snapshots', '~/.claude/shell-snapshots', 1],
    ['Library/Caches', '~/Library/Caches/com.anthropic.claudefordesktop', 2], ['src', '~/Projects/neural-search-engine/src', 4], ['dist', '~/Projects/neural-search-engine/dist', 2], ['models', '~/Projects/neural-search-engine/models', 1]
  ];

  function drawScan(count) {
    const width = scanView.clientWidth;
    const height = scanMap.clientHeight;
    if (!width || !height) return;
    scanMap.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const cx = width / 2;
    const cy = height / 2 - 4;
    const rx = Math.min(250, width / 2 - 48);
    const ry = Math.min(height / 2 - 40, rx * 1.4);
    const lines = el('g', {});
    const marks = el('g', {});
    SCAN.slice(0, count).forEach(([label, , found], i) => {
      const angle = ((i * 3) % SCAN.length / SCAN.length) * Math.PI * 2 - Math.PI / 2.6;
      const x = cx + Math.cos(angle) * rx;
      const y = cy + Math.sin(angle) * ry;
      const cls = i === count - 1 ? ' now' : '';
      const r = 14;
      lines.append(el('line', { x1: cx, y1: cy, x2: x, y2: y, class: 'demo-scan-line' + cls }));
      const g = el('g', { class: 'demo-scan-node' + cls });
      const glyph = el('g', { class: 'demo-glyph', transform: `translate(${x - 7.5} ${y - 7.5}) scale(${15 / 24})` });
      Icons.paths.folder.forEach((d) => glyph.append(el('path', { d })));
      g.append(el('rect', { x: x - r, y: y - r, width: r * 2, height: r * 2, rx: 6, class: 'demo-shape' }), glyph, el('text', { x, y: y + r + 13, 'text-anchor': 'middle' }, label), el('text', { x, y: y + r + 25, 'text-anchor': 'middle', class: 'meta' }, plural(found, 'file')));
      marks.append(g);
    });
    const app = el('g', { class: 'demo-node app' });
    const logo = el('g', { class: 'demo-glyph', transform: `translate(${cx - 14} ${cy - 14}) scale(${28 / 24})` });
    logo.append(el('path', { d: APP_LOGO_PATH }));
    app.append(el('circle', { cx, cy, r: 24, class: 'demo-shape' }), logo);
    scanMap.replaceChildren(lines, marks, app);
  }

  // The walkthrough's own clock: it stands still while the window is off screen or the tab is hidden
  const tour = { running: false, paused: false, queue: [], clock: 0, since: 0, timer: 0, drag: null };
  const later = (ms, fn) => {
    tour.queue.push({ at: tour.clock + ms, fn });
    tour.queue.sort((a, b) => a.at - b.at);
  };
  function tick() {
    clearTimeout(tour.timer);
    if (!tour.running || tour.paused) return;
    tour.clock += performance.now() - tour.since;
    tour.since = performance.now();
    while (tour.running && tour.queue.length && tour.queue[0].at <= tour.clock) tour.queue.shift().fn();
    if (tour.running && tour.queue.length) tour.timer = setTimeout(tick, Math.max(0, tour.queue[0].at - tour.clock));
  }
  function setPaused(paused) {
    if (!tour.running || tour.paused === paused) return;
    if (paused) tour.clock += performance.now() - tour.since;
    tour.paused = paused;
    tour.since = performance.now();
    root.classList.toggle('paused', paused);
    if (tour.drag) paused ? tour.drag.pause() : tour.drag.play();
    tick();
  }

  function setStep(index) {
    steps.classList.toggle('playing', index != null);
    [...steps.children].forEach((li, i) => {
      li.classList.toggle('current', i === index);
      li.classList.toggle('done', index != null && i < index);
      if (i === index) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
    });
  }
  function showIntro(view) {
    intro.hidden = view == null;
    intro.className = 'demo-intro' + (view ? ' ' + view : '');
    root.classList.toggle('opening', view != null);
  }

  // Moves the pointer onto something, presses it, then does what it does
  function click(find, fn) {
    const target = find();
    if (target && hand.offsetParent !== null) {
      const box = root.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      hand.style.transform = `translate(${r.left + r.width * 0.5 - box.left}px, ${r.top + Math.min(r.height * 0.55, 24) - box.top}px)`;
      hand.classList.add('on');
    }
    later(620, () => hand.classList.add('press'));
    later(780, () => { hand.classList.remove('press'); fn(); });
  }
  const nodeNamed = (text) => () => [...nodeLayer.children].find((g) => g.textContent.startsWith(text) && !g.classList.contains('center'));

  // The app's icon goes from the Finder window (or the corner of the desktop) into the window
  function playDrag() {
    if (!desktop || !tile.animate) return;
    tile.hidden = false;
    const d = desktop.getBoundingClientRect();
    const to = dropzone.getBoundingClientRect();
    const from = finderSource && finderSource.offsetParent ? finderSource.getBoundingClientRect() : null;
    const w = tile.offsetWidth;
    const start = [(from ? from.left + from.width / 2 : d.left + d.width * 0.14) - d.left - w / 2, (from ? from.top + from.height / 2 : d.top + d.height * 0.8) - d.top - 20];
    const end = [to.left + to.width / 2 - d.left - w / 2, to.top + to.height * 0.42 - d.top - 20];
    const at = ([x, y], scale) => `translate(${x}px,${y}px) scale(${scale})`;
    tour.drag = tile.animate(reducedMotion
      ? [{ transform: at(end, 1), opacity: 1 }, { transform: at(end, 1), opacity: 1 }]
      : [
        { transform: at(start, 0.85), opacity: 0, offset: 0 },
        { transform: at(start, 1.08), opacity: 1, offset: 0.12 },
        { transform: at(end, 1.08), opacity: 1, offset: 0.7 },
        { transform: at(end, 1), opacity: 1, offset: 0.84 },
        { transform: at(end, 0.5), opacity: 0, offset: 1 }
      ], { duration: 2300, easing: 'ease-in-out', fill: 'forwards' });
  }

  function reset() {
    state.vault = [];
    state.picked = [];
    state.open = null;
    state.prompt = null;
    state.view = 'map';
    state.level = 'root';
    state.search = state.risk = state.origin = '';
    search.value = riskFilter.value = originFilter.value = '';
    review.hidden = true;
  }
  function stopTour() {
    clearTimeout(tour.timer);
    Object.assign(tour, { running: false, paused: false, queue: [] });
    if (tour.drag) tour.drag.cancel();
    tour.drag = null;
    tile.hidden = true;
    hand.classList.remove('on', 'press');
    toastBox.classList.remove('on');
    if (mac) mac.classList.remove('finder-open');
    showIntro(null);
    svg.classList.remove('enter');
    root.classList.remove('touring', 'paused');
    setStep(null);
    replay.textContent = 'Replay';
  }

  function playTour() {
    stopTour();
    reset();
    Object.assign(tour, { running: true, clock: 0, since: performance.now() });
    root.classList.add('touring');
    replay.textContent = 'Stop';
    render();

    // 1. The opening screen: an app is dragged from Finder into the window
    setStep(0);
    showIntro('drop');
    if (mac) mac.classList.add('finder-open');
    later(450, playDrag);
    later(1950, () => intro.classList.add('over'));
    later(2750, () => mac && mac.classList.remove('finder-open'));

    // 2. The scan names the folder being read, with running totals
    later(3000, () => {
      setStep(1);
      tile.hidden = true;
      showIntro('scan');
      let seen = 0;
      SCAN.forEach(([, path, found], i) => later(i * 330, () => {
        const done = (i + 1) / SCAN.length;
        seen += found;
        scanPath.textContent = path;
        const metric = (value, word) => h('span', null, h('strong', null, value), word);
        const last = i === SCAN.length - 1;
        scanMetrics.replaceChildren(metric(String(last ? 26 : (i + 1) * 3), ' folders'), metric(String(last ? files.length : seen), ' files'), metric(formatBytes(Math.round(bytesOf(files) * done)), ''));
        drawScan(i + 1);
      }));
    });

    // 3. The result: the map draws itself beside the totals of the scan
    later(5900, () => { setStep(2); showIntro(null); go('root'); });
    // 4. Sessions, each named by the prompt that started it; one is opened
    later(8000, () => click(nodeNamed('Sessions'), () => { setStep(3); go('sessions'); }));
    later(10000, () => click(nodeNamed('Set up'), () => go('session:A')));
    // 5. Which files that prompt changed, and which later prompt came back to them
    later(13400, () => click(() => tabOf.network, () => { setStep(4); show('network'); }));
    later(15600, () => click(() => page.querySelector('[data-prompt="0"]'), () => openPrompt(0)));
    later(17900, () => click(() => tabOf.map, () => show('map')));
    // 6. Back on the map, in its details: what it left behind is selected and reviewed
    later(19400, () => click(() => panel.querySelector('#demo-leftovers'), () => { setStep(5); state.view = 'map'; state.prompt = null; selectLeftovers('A'); }));
    later(21100, () => click(() => action.querySelector('#demo-move'), () => openReview()));
    // 7. The review is confirmed, and the file waits in the Quarantine
    later(23600, () => click(() => review.querySelector('#demo-confirm'), () => { setStep(6); moveReviewed(); }));
    // 8. It can be put back
    later(26400, () => click(() => page.querySelector('.demo-qrow button'), () => { setStep(7); putBack(leftBehind); }));
    const leftBehind = leftoversOf('A')[0].id;
    later(29600, () => { stopTour(); reset(); render(); });
    tick();
  }

  // A click or a key hands control to the visitor. Scrolling over the window does not: the
  // wheel or a finger that only passes by must not end the walkthrough.
  ['click', 'keydown'].forEach((type) => root.addEventListener(type, () => { if (tour.running) stopTour(); }, { capture: true }));
  root.addEventListener('focusin', () => { if (tour.running) stopTour(); });

  root.classList.add('ready');
  replay.textContent = 'Play walkthrough';
  render();
  if ('ResizeObserver' in window) {
    let size = '';
    new ResizeObserver(() => {
      const next = `${canvas.clientWidth}x${canvas.clientHeight}`;
      if (state.view === 'map' && next !== size) {
        size = next;
        drawLevel(false);
      }
      drawLinks();
    }).observe(stage);
  }

  if ('IntersectionObserver' in window) {
    let visible = 0;
    let started = reducedMotion;
    if (!started) showIntro('drop');
    const update = () => {
      if (tour.running) setPaused(document.hidden || visible < 0.12);
      else if (!started && !document.hidden && visible >= 0.35) {
        started = true;
        playTour();
      }
    };
    new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].intersectionRatio;
      update();
    }, { threshold: [0, 0.12, 0.35, 0.6] }).observe(root);
    document.addEventListener('visibilitychange', update);
  }
})();
