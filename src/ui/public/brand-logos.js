// Logos of the languages, tools and code hosts the app names, so a user recognises their own
// things in their own data. Only the desktop app loads this file; the project site does not.
//
// The SVG files are in logos/ (Simple Icons, see logos/README.md). A logo is chosen only by
// an exact, known name: a language name, a cache id, a dependency folder's name, a build
// file's or an instruction file's name, the host of a skill source, the start of a model's
// ID. Never by what a file says. Anything else gets no logo. A logo is always drawn in one ink (a CSS mask in the text color), always next to the
// name written out, and always hidden from screen readers. Color stays reserved for cleanup
// risk. Applications use AtlasIcons.logoForApp (icons.js) after their own icon.
(function (global) {
  'use strict';

  // Every brand mark this file can name. Each one is a file logos/<slug>.svg, under CC0, MIT
  // or Apache 2.0 only: a mark under CC BY or CC BY-SA (Git, Rust, Ruby, PHP, R, Zig) is not
  // used, and neither is one under a non-commercial or GPL licence.
  var FILES = [
    'apachemaven', 'bitbucket', 'bower', 'claude', 'claudecode', 'cline', 'codeberg', 'css', 'cursor',
    'dart', 'deepseek', 'docker', 'elixir', 'github', 'githubcopilot', 'gitlab', 'go',
    'googlegemini', 'gradle', 'html5', 'huggingface', 'javascript', 'json', 'julia', 'kotlin',
    'lua', 'markdown', 'mistralai', 'nodedotjs', 'npm', 'opencode', 'pnpm', 'puppeteer', 'python',
    'qodo', 'qwen', 'scala', 'subversion', 'svelte', 'swift', 'toml', 'typescript', 'uv', 'windsurf', 'xml', 'yaml'
  ];

  // Languages as src/insights/written-content.js names them. Left out on purpose: Java
  // (no mark), C# (no mark), C/C++ (two languages in one), Vue (its mark is licensed for
  // non-commercial use only), Rust, Ruby, PHP, R and Zig (their marks are under CC BY-SA),
  // Shell, PowerShell, SQL, Make (the "Make" mark is another company's), Text, CSV and Other.
  var LANGUAGES = {
    TypeScript: 'typescript',
    JavaScript: 'javascript',
    Python: 'python',
    Swift: 'swift',
    Go: 'go',
    Kotlin: 'kotlin',
    Dart: 'dart',
    Lua: 'lua',
    Elixir: 'elixir',
    Scala: 'scala',
    Julia: 'julia',
    HTML: 'html5',
    CSS: 'css',
    Svelte: 'svelte',
    Markdown: 'markdown',
    JSON: 'json',
    YAML: 'yaml',
    TOML: 'toml',
    XML: 'xml',
    Docker: 'docker'
  };

  // Code hosts of a skill source, by exact host name.
  var HOSTS = {
    'github.com': 'github',
    'gitlab.com': 'gitlab',
    'bitbucket.org': 'bitbucket',
    'codeberg.org': 'codeberg'
  };

  // Caches AI tools share (src/graph/shared-caches.js), by id. Playwright has no mark.
  var SHARED_CACHES = {
    npx: 'npm',
    uv: 'uv',
    puppeteer: 'puppeteer',
    huggingface: 'huggingface'
  };

  // AI extensions of VS Code, by their key in src/discovery/editor-extensions.js, for when the
  // icon the installed extension carries cannot be read. Codex has none. Sourcegraph's Amp is
  // not the AMP of Simple Icons (amp.dev).
  var EXTENSIONS = {
    'github-copilot': 'githubcopilot',
    'claude-code': 'claudecode',
    cline: 'cline',
    gemini: 'googlegemini',
    opencode: 'opencode',
    qodo: 'qodo',
    'windsurf-plugin': 'windsurf',
    'qwen-code': 'qwen',
    huggingface: 'huggingface'
  };

  // Dependency and version-control folders measured as a whole (PROJECT_BULK_DIRECTORIES in
  // src/scanner/folder-walk.js), by exact folder name. Left out: Pods (the CocoaPods mark is
  // licensed for non-commercial use only), .hg (the Mercurial mark is GPL) and .git (the Git
  // mark is under CC BY).
  var FOLDERS = {
    node_modules: 'nodedotjs',
    bower_components: 'bower',
    '.pnpm-store': 'pnpm',
    '.svn': 'subversion',
    '.venv': 'python',
    venv: 'python',
    '.gradle': 'gradle'
  };

  // Build files next to a project's build outputs (src/graph/project-leftovers.js), by name.
  var BUILD_FILES = {
    'package.json': 'npm',
    'Package.swift': 'swift',
    'go.mod': 'go',
    'pom.xml': 'apachemaven',
    'build.gradle': 'gradle',
    'build.gradle.kts': 'gradle',
    'pyproject.toml': 'python'
  };

  // Instruction files an app reads by name (src/insights/written-content.js), by file name in
  // lower case. AGENTS.md belongs to no one app and gets none.
  var INSTRUCTION_FILES = {
    'claude.md': 'claudecode',
    'gemini.md': 'googlegemini',
    '.cursorrules': 'cursor',
    'copilot-instructions.md': 'githubcopilot'
  };

  // Model families by the start of the model's ID. OpenAI's models (gpt-, o3, codex) have no
  // mark and get none.
  var MODELS = [
    [/^claude(-|$)/i, 'claude'],
    [/^gemini(-|$)/i, 'googlegemini'],
    [/^(mistral|codestral|devstral|magistral)(-|$)/i, 'mistralai'],
    [/^deepseek(-|$)/i, 'deepseek'],
    [/^qwen[\d.]*(-|:|$)/i, 'qwen']
  ];

  function own(map, key) {
    return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  }

  function forLanguage(name) {
    return own(LANGUAGES, name);
  }

  function forHost(host) {
    return own(HOSTS, String(host || '').toLowerCase());
  }

  // A skill source ({ kind, label }) from src/insights/skill-sources.js. A Git or web address
  // on a known host gets that host's mark; any other address, local folders, projects and
  // built-in skills get none.
  function forSkillSource(source) {
    if (!source) return null;
    if (source.kind === 'github') return 'github';
    if (source.kind !== 'git' && source.kind !== 'url') return null;
    var host = String(source.label || '').split('/')[0];
    return forHost(host);
  }

  function forSharedCache(id) {
    return own(SHARED_CACHES, id);
  }

  function forExtension(key) {
    return own(EXTENSIONS, key);
  }

  function forFolderName(name) {
    return own(FOLDERS, name);
  }

  function forBuildFile(name) {
    return own(BUILD_FILES, name);
  }

  // A file shown by name or by a path with / (the last part counts).
  function forInstructionFile(name) {
    var base = String(name || '').split('/').pop().toLowerCase();
    return own(INSTRUCTION_FILES, base);
  }

  function forModel(id) {
    var text = String(id || '');
    for (var i = 0; i < MODELS.length; i++) {
      if (MODELS[i][0].test(text)) return MODELS[i][1];
    }
    return null;
  }

  function url(slug) {
    return FILES.indexOf(slug) >= 0 ? '/logos/' + slug + '.svg' : null;
  }

  // Inline markup for a logo in one ink, or '' when there is none. Decorative: the name it
  // stands next to is always written out.
  function html(slug, className) {
    var u = url(slug);
    if (!u) return '';
    return (
      '<i class="' + (className || 'brand-logo') + '" aria-hidden="true" style="-webkit-mask-image:url(' + u +
      ');mask-image:url(' + u + ')"></i>'
    );
  }

  global.AtlasLogos = {
    files: FILES.slice(),
    languages: LANGUAGES,
    hosts: HOSTS,
    sharedCaches: SHARED_CACHES,
    folders: FOLDERS,
    extensions: EXTENSIONS,
    buildFiles: BUILD_FILES,
    instructionFiles: INSTRUCTION_FILES,
    models: MODELS,
    forLanguage: forLanguage,
    forHost: forHost,
    forSkillSource: forSkillSource,
    forSharedCache: forSharedCache,
    forFolderName: forFolderName,
    forExtension: forExtension,
    forBuildFile: forBuildFile,
    forInstructionFile: forInstructionFile,
    forModel: forModel,
    url: url,
    html: html
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
