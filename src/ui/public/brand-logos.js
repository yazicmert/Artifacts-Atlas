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

  // Every brand mark this file can name. Each one is a file logos/<slug>.svg.
  var FILES = [
    'apachemaven', 'bitbucket', 'bower', 'claude', 'claudecode', 'codeberg', 'css', 'cursor',
    'dart', 'deepseek', 'docker', 'elixir', 'git', 'github', 'githubcopilot', 'gitlab', 'go',
    'googlegemini', 'gradle', 'html5', 'huggingface', 'javascript', 'json', 'julia', 'kotlin',
    'lua', 'markdown', 'mistralai', 'nodedotjs', 'npm', 'php', 'pnpm', 'puppeteer', 'python',
    'qwen', 'r', 'ruby', 'rust', 'scala', 'subversion', 'svelte', 'swift', 'toml',
    'typescript', 'uv', 'xml', 'yaml', 'zig'
  ];

  // Languages as src/insights/written-content.js names them. Left out on purpose: Java
  // (no mark), C# (no mark), C/C++ (two languages in one), Vue (its mark is licensed for
  // non-commercial use only), Shell, PowerShell, SQL, Make (the "Make" mark is another
  // company's), Text, CSV and Other.
  var LANGUAGES = {
    TypeScript: 'typescript',
    JavaScript: 'javascript',
    Python: 'python',
    Swift: 'swift',
    Rust: 'rust',
    Go: 'go',
    Kotlin: 'kotlin',
    Ruby: 'ruby',
    PHP: 'php',
    Dart: 'dart',
    Lua: 'lua',
    Elixir: 'elixir',
    Scala: 'scala',
    R: 'r',
    Julia: 'julia',
    Zig: 'zig',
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

  // Dependency and version-control folders measured as a whole (PROJECT_BULK_DIRECTORIES in
  // src/scanner/scanner.js), by exact folder name. Left out: Pods (the CocoaPods mark is
  // licensed for non-commercial use only) and .hg (the Mercurial mark is GPL).
  var FOLDERS = {
    node_modules: 'nodedotjs',
    bower_components: 'bower',
    '.pnpm-store': 'pnpm',
    '.git': 'git',
    '.svn': 'subversion',
    '.venv': 'python',
    venv: 'python',
    '.gradle': 'gradle'
  };

  // Build files next to a project's build outputs (src/graph/project-leftovers.js), by name.
  var BUILD_FILES = {
    'package.json': 'npm',
    'Cargo.toml': 'rust',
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

  // A skill source ({ kind, label }) from src/insights/skill-sources.js. A Git address on a
  // known host gets that host's mark, any other Git address the Git mark; a web address on a
  // known host its mark. Local folders, projects and built-in skills get none.
  function forSkillSource(source) {
    if (!source) return null;
    if (source.kind === 'github') return 'github';
    if (source.kind !== 'git' && source.kind !== 'url') return null;
    var host = String(source.label || '').split('/')[0];
    return forHost(host) || (source.kind === 'git' ? 'git' : null);
  }

  function forSharedCache(id) {
    return own(SHARED_CACHES, id);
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
    buildFiles: BUILD_FILES,
    instructionFiles: INSTRUCTION_FILES,
    models: MODELS,
    forLanguage: forLanguage,
    forHost: forHost,
    forSkillSource: forSkillSource,
    forSharedCache: forSharedCache,
    forFolderName: forFolderName,
    forBuildFile: forBuildFile,
    forInstructionFile: forInstructionFile,
    forModel: forModel,
    url: url,
    html: html
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
