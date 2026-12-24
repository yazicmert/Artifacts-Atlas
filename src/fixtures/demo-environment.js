import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Creates a deterministic, real-filesystem sandbox environment containing:
 * - 4 macOS .app bundles (Claude.app, Cursor.app, Codex.app, PixelCraft.app)
 * - Realistic AI project workspaces with .git metadata, source code, build outputs,
 *   model checkpoints, credentials, and stray unknown-provenance files
 * - Realistic multi-session JSONL transcripts where two conversations (Session Alpha
 *   and Session Beta) produce overlapping edits on shared files
 * - Regenerable application caches, diagnostic logs, and temporary shell snapshots
 * - Physical hardlinks and an out-of-boundary symlink for safety verification
 *
 * Clearly labeled as a deterministic Demo / Sandbox Fixture environment.
 */
export function createDeterministicDemoEnvironment(rootDir) {
  let baseDir = path.resolve(rootDir);
  fs.mkdirSync(baseDir, { recursive: true });
  try {
    baseDir = fs.realpathSync(baseDir);
  } catch {
    // Keep resolved path if realpath fails
  }

  const homeDir = path.join(baseDir, 'sandbox-home');
  const appsDir = path.join(baseDir, 'Applications');
  const externalSecretDir = path.join(baseDir, 'external-outside-boundary');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(externalSecretDir, { recursive: true });

  fs.writeFileSync(
    path.join(externalSecretDir, 'outside-secret.txt'),
    'DO NOT SCAN OUTSIDE BOUNDARY\n',
    'utf8'
  );

  // 1. Create macOS .app bundles with realistic Contents/Info.plist
  const appBundles = {
    claude: createMockAppBundle(appsDir, {
      bundleFolder: 'Claude.app',
      displayName: 'Claude Code',
      bundleId: 'com.anthropic.claudefordesktop',
      executable: 'Claude',
      version: '1.2.4',
      copyright: 'Copyright © 2026 Anthropic PBC. All rights reserved.',
      category: 'public.app-category.developer-tools'
    }),
    cursor: createMockAppBundle(appsDir, {
      bundleFolder: 'Cursor.app',
      displayName: 'Cursor',
      bundleId: 'com.todesktop.230313mzl4w4u92',
      executable: 'Cursor',
      version: '0.48.2',
      copyright: 'Copyright © 2026 Anysphere Inc.',
      category: 'public.app-category.developer-tools'
    }),
    codex: createMockAppBundle(appsDir, {
      bundleFolder: 'Codex.app',
      displayName: 'Codex CLI',
      bundleId: 'com.openai.codex',
      executable: 'codex',
      version: '0.19.0',
      copyright: 'Copyright © 2026 OpenAI.',
      category: 'public.app-category.developer-tools'
    }),
    unsupported: createMockAppBundle(appsDir, {
      bundleFolder: 'NebulaSketch.app',
      displayName: 'NebulaSketch',
      bundleId: 'com.example.nebulasketch',
      executable: 'NebulaSketch',
      version: '3.0.1',
      copyright: 'Copyright © 2026 Example Studio.',
      category: 'public.app-category.graphics-design'
    })
  };

  // 2. Create a realistic project workspace: ~/Projects/neural-search-engine
  const workspaceDir = path.join(homeDir, 'Projects', 'neural-search-engine');
  fs.mkdirSync(path.join(workspaceDir, '.git', 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'checkpoints'), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, 'models'), { recursive: true });

  // Protected Git & config files
  fs.writeFileSync(path.join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  fs.writeFileSync(
    path.join(workspaceDir, 'package.json'),
    JSON.stringify({ name: 'neural-search-engine', version: '1.0.0' }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(workspaceDir, '.env'),
    'VECTOR_DB_SECRET_KEY=demo_redacted_placeholder\n',
    'utf8'
  );

  // Source files created/modified by AI sessions
  const sharedSourceFile = path.join(workspaceDir, 'src', 'vector-index.ts');
  const queryRouterFile = path.join(workspaceDir, 'src', 'query-router.ts');
  const tokenizerFile = path.join(workspaceDir, 'src', 'tokenizer.ts');

  fs.writeFileSync(
    sharedSourceFile,
    '// Co-authored across Session Alpha (initial write) and Session Beta (SIMD optimization edit)\nexport class VectorIndex {\n  search(query: Float32Array) { return []; }\n}\n',
    'utf8'
  );
  fs.writeFileSync(
    queryRouterFile,
    '// Created in Session Alpha\nexport function routeQuery(q: string) { return q.trim(); }\n',
    'utf8'
  );
  fs.writeFileSync(
    tokenizerFile,
    '// Patched via Codex CLI\nexport function tokenize(input: string) { return input.split(/\\s+/); }\n',
    'utf8'
  );

  // Build outputs & derived data (dist/vector-index.bundle.js and source map)
  const bundleOutputFile = path.join(workspaceDir, 'dist', 'vector-index.bundle.js');
  const bundleMapFile = path.join(workspaceDir, 'dist', 'vector-index.bundle.js.map');
  fs.writeFileSync(
    bundleOutputFile,
    '/* Compiled bundle output from src/vector-index.ts */\n' + 'x'.repeat(24 * 1024),
    'utf8'
  );
  fs.writeFileSync(
    bundleMapFile,
    JSON.stringify({ version: 3, file: 'vector-index.bundle.js', sources: ['../src/vector-index.ts'] }) +
      ' '.repeat(8 * 1024),
    'utf8'
  );

  // High-risk checkpoint and model weight files
  const checkpointFile = path.join(workspaceDir, 'checkpoints', 'checkpoint-sess_alpha_01.json');
  const modelWeightsFile = path.join(workspaceDir, 'models', 'embedder-q4_k_m.gguf');
  fs.writeFileSync(
    checkpointFile,
    JSON.stringify({ sessionId: 'sess_alpha_01', step: 42, loss: 0.031 }) + ' '.repeat(16 * 1024),
    'utf8'
  );
  fs.writeFileSync(modelWeightsFile, 'GGUF_DEMO_MODEL_WEIGHTS_' + 'W'.repeat(96 * 1024), 'utf8');

  // Ambiguous .tmp file inside src/ (tests that extension .tmp alone NEVER makes a file LOW risk!)
  const ambiguousWorkspaceTmp = path.join(workspaceDir, 'src', 'draft-schema.tmp');
  fs.writeFileSync(
    ambiguousWorkspaceTmp,
    '// User draft schema with .tmp extension inside src/ directory\n',
    'utf8'
  );

  // Mystery file with NO session record (even though mtime is recent -> must be UNKNOWN provenance!)
  const mysteryUnknownFile = path.join(workspaceDir, 'untracked-experiment-notes.dat');
  fs.writeFileSync(
    mysteryUnknownFile,
    'Binary or unattributed data file with no tool call in any session transcript.\n' + 'U'.repeat(12 * 1024),
    'utf8'
  );

  // Symlink inside workspace pointing outside authorized boundary (must be skipped safely!)
  const escapeSymlinkPath = path.join(workspaceDir, 'escape-link');
  try {
    if (!fs.existsSync(escapeSymlinkPath)) {
      fs.symlinkSync(path.join(externalSecretDir, 'outside-secret.txt'), escapeSymlinkPath);
    }
  } catch {
    // Ignore if symlinks unsupported on host mount
  }

  // 3. Create Claude Code data directories & multi-session transcripts
  const claudeHome = path.join(homeDir, '.claude');
  const claudeProjectDir = path.join(claudeHome, 'projects', '-Users-demo-Projects-neural-search-engine');
  const claudeStatsigCacheDir = path.join(claudeHome, 'statsig');
  const claudeDebugLogDir = path.join(claudeHome, 'debug');
  const claudeShellSnapDir = path.join(claudeHome, 'shell-snapshots');
  const claudeDesktopCacheDir = path.join(
    homeDir,
    'Library',
    'Caches',
    'com.anthropic.claudefordesktop'
  );

  fs.mkdirSync(claudeProjectDir, { recursive: true });
  fs.mkdirSync(claudeStatsigCacheDir, { recursive: true });
  fs.mkdirSync(claudeDebugLogDir, { recursive: true });
  fs.mkdirSync(claudeShellSnapDir, { recursive: true });
  fs.mkdirSync(claudeDesktopCacheDir, { recursive: true });

  // Session Alpha: Creates vector-index.ts and query-router.ts
  const sessionAlphaJsonl = path.join(claudeProjectDir, 'sess_alpha_01.jsonl');
  const sessionAlphaLines = [
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_alpha_01',
      cwd: workspaceDir,
      timestamp: '2026-11-10T09:15:00.000Z',
      message: { role: 'user', content: 'Set up the core vector index and a query router for the search service.' }
    }),
    // The app loads the project's instructions into context: only the path is read
    JSON.stringify({
      type: 'attachment',
      sessionId: 'sess_alpha_01',
      cwd: workspaceDir,
      timestamp: '2026-11-10T09:15:00.000Z',
      attachment: { type: 'instructions', files: [{ path: path.join(workspaceDir, 'CLAUDE.md'), type: 'Project', content: 'Demo instructions.' }] }
    }),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'sess_alpha_01',
      summary: 'Session Alpha: Core Vector Index Architecture',
      cwd: workspaceDir,
      timestamp: '2026-11-10T09:15:00.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'I’ll build the index first, so the router has something to ask.' },
          {
            type: 'tool_use',
            name: 'Write',
            input: { file_path: sharedSourceFile, content: demoLines('export class VectorIndex {', 64) }
          },
          { type: 'thinking', thinking: 'The router only needs one search call. It can stay small and leave the vectors to the index.', signature: 'demo' },
          {
            type: 'tool_use',
            name: 'Write',
            input: { file_path: queryRouterFile, content: demoLines('export function routeQuery(q: string) {', 22) }
          },
          { type: 'tool_use', name: 'Skill', input: { skill: 'search-tools:bench-report' } },
          {
            type: 'tool_use',
            name: 'Write',
            input: {
              file_path: path.join(workspaceDir, 'docs', 'search-notes.md'),
              content:
                '# Search notes\n\n## Overview\nHow the index answers a query.\n\n## Benchmarks\n| Size | p50 |\n|---|---|\n| 10k | 2 ms |\n| 1M | 9 ms |\n\n## Next steps\n- [ ] Batch search\n- [x] Scalar fallback\n- Measure on older CPUs\n\nSee [the router](../src/query-router.ts).\n'
            }
          },
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: path.join(workspaceDir, 'package.json'), old_string: '"version"', new_string: '"scripts": { "bench": "node bench.js" },\n  "version"' }
          }
        ]
      }
    }),
    // Include one intentionally malformed line to prove graceful degradation
    '{malformed_jsonl_record_for_resilience_check: true'
  ];
  fs.writeFileSync(sessionAlphaJsonl, sessionAlphaLines.join('\n') + '\n', 'utf8');

  // Session Beta: Modifies vector-index.ts (creating multi-session shared provenance!) and writes build output
  const sessionBetaJsonl = path.join(claudeProjectDir, 'sess_beta_02.jsonl');
  const sessionBetaLines = [
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:40:00.000Z',
      message: { role: 'user', content: 'Speed up vector search with SIMD and shrink the production bundle.' }
    }),
    JSON.stringify({
      type: 'attachment',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:40:00.000Z',
      attachment: { type: 'instructions', files: [{ path: path.join(workspaceDir, 'CLAUDE.md'), type: 'Project', content: 'Demo instructions.' }] }
    }),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'sess_beta_02',
      summary: 'Session Beta: SIMD Search & Bundle Optimization',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:40:00.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', name: 'Read', input: { file_path: path.join(workspaceDir, 'docs', 'search-notes.md') } },
          { type: 'tool_use', name: 'Bash', input: { command: 'head -40 README.md' } },
          { type: 'thinking', thinking: 'The notes say large indexes are the slow ones. The search compares one number at a time; SIMD can compare several at once.', signature: 'demo' },
          { type: 'text', text: 'The slow part is the comparison in the vector index. I’ll add a SIMD search there and leave the old one in place.' },
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: sharedSourceFile, old_string: 'search(', new_string: demoLines('  searchSimd(query: Float32Array) {', 18) }
          },
          {
            type: 'tool_use',
            name: 'Write',
            input: { file_path: bundleOutputFile, content: demoLines('(function bundle() {', 40) }
          },
          { type: 'tool_use', name: 'Skill', input: { skill: 'search-tools:bench-report' } },
          { type: 'tool_use', name: 'Skill', input: { skill: 'release-notes' } },
          {
            type: 'tool_use',
            name: 'Write',
            input: {
              file_path: path.join(workspaceDir, 'README.md'),
              content: '# Neural Search Engine\n\n## Overview\nVector search with a query router.\n\n## Installation\n```sh\nnpm install\n```\n\n## Usage\n- `npm run bench`\n- `npm test`\n'
            }
          }
        ]
      }
    }),
    // A correction, a stop and a second try on the same file, for the Wrapped view
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:52:00.000Z',
      message: { role: 'user', content: 'Still slow on large indexes. Keep the SIMD path but add a scalar fallback for older CPUs.' }
    }),
    JSON.stringify({
      type: 'assistant',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:55:00.000Z',
      message: {
        id: 'msg_beta_2',
        role: 'assistant',
        model: 'demo-model',
        usage: { input_tokens: 5200, output_tokens: 900 },
        content: [
          { type: 'text', text: 'Older CPUs have no SIMD, so the index needs a scalar search to fall back to.' },
          {
            type: 'tool_use',
            id: 'tu_beta_2',
            name: 'Edit',
            input: { file_path: sharedSourceFile, old_string: 'searchSimd(', new_string: demoLines('  searchScalar(query: Float32Array) {', 12) }
          },
          {
            type: 'tool_use',
            name: 'Write',
            input: { file_path: path.join(workspaceDir, 'bench', 'batch_search.py'), content: demoLines('def batch_search(index, queries):', 26) }
          }
        ]
      }
    }),
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:56:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }
    }),
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T11:57:00.000Z',
      message: { role: 'user', content: 'That is not what I meant: the fallback must also cover the batch search benchmark.' }
    }),
    // A skill the user typed as a slash command; the app adds the skill's body after it (never read)
    JSON.stringify({
      type: 'user',
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T12:05:00.000Z',
      message: { role: 'user', content: '<command-message>release-notes</command-message>\n<command-name>/release-notes</command-name>\n<command-args>for 1.4</command-args>' }
    }),
    JSON.stringify({
      type: 'user',
      isMeta: true,
      sessionId: 'sess_beta_02',
      cwd: workspaceDir,
      timestamp: '2026-11-10T12:05:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'Demo skill body.' }] }
    })
  ];
  fs.writeFileSync(sessionBetaJsonl, sessionBetaLines.join('\n') + '\n', 'utf8');

  // Skills: two plugins from a marketplace on GitHub, and one skill added to the skills folder
  const pluginsDir = path.join(claudeHome, 'plugins');
  const searchToolsDir = path.join(pluginsDir, 'cache', 'demo-marketplace', 'search-tools', '1.2.0');
  const docsToolsDir = path.join(pluginsDir, 'cache', 'demo-marketplace', 'docs-tools', '0.4.1');
  for (const [dir, skills] of [
    [searchToolsDir, ['bench-report', 'index-tuning']],
    [docsToolsDir, ['api-docs']]
  ]) {
    for (const skill of skills) {
      fs.mkdirSync(path.join(dir, 'skills', skill), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\n---\n`, 'utf8');
    }
  }
  fs.writeFileSync(
    path.join(pluginsDir, 'known_marketplaces.json'),
    JSON.stringify({ 'demo-marketplace': { source: { source: 'github', repo: 'example-org/agent-plugins' }, installLocation: path.join(pluginsDir, 'marketplaces', 'demo-marketplace') } }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(pluginsDir, 'installed_plugins.json'),
    JSON.stringify(
      {
        version: 2,
        plugins: {
          'search-tools@demo-marketplace': [{ scope: 'user', installPath: searchToolsDir, version: '1.2.0' }],
          'docs-tools@demo-marketplace': [{ scope: 'user', installPath: docsToolsDir, version: '0.4.1' }]
        }
      },
      null,
      2
    ),
    'utf8'
  );
  const releaseNotesSkill = path.join(claudeHome, 'skills', 'release-notes');
  fs.mkdirSync(releaseNotesSkill, { recursive: true });
  fs.writeFileSync(path.join(releaseNotesSkill, 'SKILL.md'), '---\nname: release-notes\n---\n', 'utf8');

  // Low-risk regenerable caches, logs, and temp files for Claude
  const claudeCacheBlob = path.join(claudeDesktopCacheDir, 'gpu-shader-cache-v2.bin');
  const claudeStatsigFile = path.join(claudeStatsigCacheDir, 'statsig.cached.evaluations.json');
  const claudeDebugLogFile = path.join(claudeDebugLogDir, 'mcp-transport-sess_alpha_01.log');
  const claudeShellTmpFile = path.join(claudeShellSnapDir, 'zsh-snapshot-sess_beta_02.tmp');

  fs.writeFileSync(claudeCacheBlob, 'CACHE_BLOB_' + 'C'.repeat(68 * 1024), 'utf8');
  fs.writeFileSync(claudeStatsigFile, JSON.stringify({ gates: {} }) + ' '.repeat(14 * 1024), 'utf8');
  fs.writeFileSync(claudeDebugLogFile, '[INFO] MCP transport initialized\n'.repeat(450), 'utf8');
  fs.writeFileSync(claudeShellTmpFile, 'export PATH="/usr/local/bin:$PATH"\n'.repeat(220), 'utf8');

  // Create a physical hardlink of the cache blob to verify hardlink deduplication
  const claudeCacheHardlink = path.join(claudeDesktopCacheDir, 'gpu-shader-cache-v2-hardlink.bin');
  try {
    if (!fs.existsSync(claudeCacheHardlink)) {
      fs.linkSync(claudeCacheBlob, claudeCacheHardlink);
    }
  } catch {
    // Ignore if filesystem does not support hardlinks
  }

  // 4. Create Cursor IDE data directories & workspaceStorage composer ledger
  const cursorSupportDir = path.join(homeDir, 'Library', 'Application Support', 'Cursor');
  const cursorWsBucket = path.join(cursorSupportDir, 'User', 'workspaceStorage', 'ws_hash_98f1a');
  const cursorCachedDataDir = path.join(cursorSupportDir, 'CachedData', 'v0.48.2-bytecode');
  const cursorLogsDir = path.join(homeDir, 'Library', 'Logs', 'Cursor');

  fs.mkdirSync(cursorWsBucket, { recursive: true });
  fs.mkdirSync(cursorCachedDataDir, { recursive: true });
  fs.mkdirSync(cursorLogsDir, { recursive: true });

  fs.writeFileSync(
    path.join(cursorWsBucket, 'workspace.json'),
    JSON.stringify({ folder: `file://${workspaceDir}` }, null, 2),
    'utf8'
  );
  writeCursorChats(path.join(cursorSupportDir, 'User', 'globalStorage', 'state.vscdb'), 'cursor_comp_771', workspaceDir);
  writeCursorAgentTranscript(homeDir, workspaceDir);
  fs.writeFileSync(
    path.join(cursorWsBucket, 'composerData.json'),
    JSON.stringify(
      {
        allComposers: [
          {
            composerId: 'cursor_comp_771',
            name: 'Composer: Refactor VectorIndex & Router',
            createdAt: '2026-11-10T12:10:00.000Z',
            updatedAt: '2026-11-10T12:35:00.000Z',
            operations: [
              {
                tool: 'CursorComposerApply',
                action: 'edit',
                filePath: sharedSourceFile,
                timestamp: '2026-11-10T12:20:00.000Z'
              },
              {
                tool: 'CursorComposerApply',
                action: 'edit',
                filePath: queryRouterFile,
                timestamp: '2026-11-10T12:30:00.000Z'
              }
            ]
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(cursorCachedDataDir, 'v8-compile-cache.bin'),
    'V8_CACHE_' + 'V'.repeat(54 * 1024),
    'utf8'
  );
  fs.writeFileSync(
    path.join(cursorLogsDir, 'renderer-process.log'),
    '[Cursor Renderer] Extension host ready\n'.repeat(300),
    'utf8'
  );

  // 5. Create Codex CLI data directories & rollout JSONL
  const codexSessionsDir = path.join(homeDir, '.codex', 'sessions', '2026', '11', '10');
  const codexCacheDir = path.join(homeDir, '.codex', 'cache');
  const codexTmpDir = path.join(homeDir, '.codex', 'tmp');
  fs.mkdirSync(codexSessionsDir, { recursive: true });
  fs.mkdirSync(codexCacheDir, { recursive: true });
  fs.mkdirSync(codexTmpDir, { recursive: true });

  fs.writeFileSync(
    path.join(codexSessionsDir, 'rollout-20261110-codex_901.jsonl'),
    [
      JSON.stringify({
        session_id: 'codex_901',
        title: 'Codex CLI: Tokenizer Whitespace Patch',
        cwd: workspaceDir,
        timestamp: '2026-11-10T14:00:00.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'The tokenizer drops trailing whitespace. Find out why and patch it.' }]
        }
      }),
      JSON.stringify({
        session_id: 'codex_901',
        title: 'Codex CLI: Tokenizer Whitespace Patch',
        cwd: workspaceDir,
        timestamp: '2026-11-10T14:00:00.000Z',
        type: 'function_call',
        name: 'apply_patch',
        action: 'edit',
        target_file: tokenizerFile
      })
    ].join('\n') + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(codexCacheDir, 'ast-symbol-index.cache'),
    'CODEX_AST_CACHE_' + 'A'.repeat(32 * 1024),
    'utf8'
  );
  fs.writeFileSync(
    path.join(codexTmpDir, 'patch-staging-codex_901.tmp'),
    'DIFF_STAGING_' + 'D'.repeat(10 * 1024),
    'utf8'
  );

  // 6. Create Generic macOS App caches for NebulaSketch.app
  const genericCacheDir = path.join(homeDir, 'Library', 'Caches', 'com.example.nebulasketch');
  const genericSavedStateDir = path.join(
    homeDir,
    'Library',
    'Saved Application State',
    'com.example.nebulasketch.savedState'
  );
  fs.mkdirSync(genericCacheDir, { recursive: true });
  fs.mkdirSync(genericSavedStateDir, { recursive: true });
  fs.writeFileSync(
    path.join(genericCacheDir, 'thumbnail-atlas.cache'),
    'THUMBNAIL_CACHE_' + 'T'.repeat(28 * 1024),
    'utf8'
  );
  fs.writeFileSync(
    path.join(genericSavedStateDir, 'windows.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict></dict></plist>',
    'utf8'
  );

  // The sample sessions ended on 10 November 2026; their files carry that date, so the
  // sample shows them as finished sessions whose leftovers can be reviewed. Symlinks are
  // left alone (their own times cannot be set without following them).
  stampSampleTimes(homeDir, new Date('2026-11-10T15:00:00.000Z'));

  return {
    baseDir,
    homeDir,
    appsDir,
    workspaceDir,
    appBundles,
    sampleFiles: {
      sharedSourceFile,
      queryRouterFile,
      tokenizerFile,
      bundleOutputFile,
      bundleMapFile,
      checkpointFile,
      modelWeightsFile,
      ambiguousWorkspaceTmp,
      mysteryUnknownFile,
      claudeCacheBlob,
      claudeCacheHardlink,
      claudeStatsigFile,
      claudeDebugLogFile,
      claudeShellTmpFile
    }
  };
}

function createMockAppBundle(
  appsDir,
  { bundleFolder, displayName, bundleId, executable, version, copyright, category }
) {
  const bundlePath = path.join(appsDir, bundleFolder);
  const contentsDir = path.join(bundlePath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const codeSigDir = path.join(contentsDir, '_CodeSignature');

  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(codeSigDir, { recursive: true });

  const infoPlistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>${displayName}</string>
  <key>CFBundleName</key>
  <string>${displayName}</string>
  <key>CFBundleIdentifier</key>
  <string>${bundleId}</string>
  <key>CFBundleExecutable</key>
  <string>${executable}</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}.100</string>
  <key>NSHumanReadableCopyright</key>
  <string>${copyright}</string>
  <key>LSApplicationCategoryType</key>
  <string>${category}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
</dict>
</plist>
`;

  fs.writeFileSync(path.join(contentsDir, 'Info.plist'), infoPlistXml, 'utf8');
  fs.writeFileSync(
    path.join(macosDir, executable),
    '#!/bin/sh\n# Stub binary - Artifact Atlas NEVER executes .app binaries\nexit 1\n',
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(codeSigDir, 'CodeResources'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict></dict></plist>',
    'utf8'
  );

  return {
    name: displayName,
    bundleId,
    bundlePath,
    version
  };
}

function stampSampleTimes(dir, when) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      stampSampleTimes(full, when);
    } else if (entry.isFile()) {
      try {
        fs.utimesSync(full, when, when);
      } catch {
        // A file the tests made unreadable keeps its time
      }
    }
  }
}

/** Sample source text for the demo's tool calls: a first line and filler lines. */
function demoLines(first, count) {
  const lines = [first];
  for (let i = 1; i < count; i++) lines.push(`  // step ${i}`);
  return lines.join('\n') + '\n';
}

/**
 * Cursor's chat store as Cursor keeps it: `cursorDiskKV` in the global state database, a
 * `composerData:<id>` value with the chat's message list and a `bubbleId:<id>:<bubble>` value per
 * message (1 = the user, 2 = the AI, with its tool call in `toolFormerData`).
 */
function writeCursorChats(dbPath, composerId, workspaceDir) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const at = (min) => new Date(Date.UTC(2026, 10, 10, 12, 10 + min)).toISOString();
  const tool = (name, args, extra = {}) => ({ name, rawArgs: JSON.stringify(args), status: 'completed', result: '{"output":"demo tool result"}', ...extra });
  const bubbles = [
    {
      type: 1,
      createdAt: at(0),
      text: 'Refactor the VectorIndex and the router, and keep the search notes in mind.',
      context: { fileSelections: [{ uri: { fsPath: path.join(workspaceDir, 'docs', 'search-notes.md') } }] }
    },
    { type: 2, createdAt: at(1), text: 'Demo reply: the refactor check asks for one class at a time, so the index comes before the router.', tokenCount: { inputTokens: 4100, outputTokens: 300 }, toolFormerData: tool('read_file', { target_file: '.cursor/skills/refactor-check/SKILL.md' }) },
    { type: 2, createdAt: at(2), toolFormerData: tool('run_terminal_cmd', { command: 'cat AGENTS.md', is_background: false }) },
    { type: 2, createdAt: at(4), tokenCount: { inputTokens: 5200, outputTokens: 700 }, toolFormerData: tool('edit_file', { target_file: 'src/vector-index.ts', code_edit: demoLines('export class VectorIndex {', 30) }) },
    { type: 2, createdAt: at(6), toolFormerData: tool('edit_file', { target_file: 'src/query-router.ts', code_edit: demoLines('export function routeQuery(q: string) {', 8) }, { status: 'error' }) },
    { type: 1, createdAt: at(15), text: 'Still failing on the router, try again with smaller steps.' },
    { type: 2, createdAt: at(17), text: 'Demo reply: the router edit was too large to apply. I will move one function first.', tokenCount: { inputTokens: 6000, outputTokens: 900 }, toolFormerData: tool('search_replace', { file_path: 'src/query-router.ts', old_string: 'route(', new_string: demoLines('export function routeQuery(q: string) {', 14) }) },
    {
      type: 2,
      createdAt: at(20),
      toolFormerData: tool('write', { file_path: 'docs/refactor-notes.md', contents: '# Refactor notes\n\n## Router\n- Smaller steps\n- [x] Tests pass\n\n## Index\nUnchanged API.\n' })
    },
    { type: 2, createdAt: at(21), text: 'Demo summary: the router is split into smaller steps, and the notes say why.' }
  ].map((b, i) => ({ _v: 3, bubbleId: `b${i + 1}`, ...b }));
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    db.exec('CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)');
    const put = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
    put.run(
      `composerData:${composerId}`,
      JSON.stringify({
        _v: 3,
        composerId,
        name: 'Refactor VectorIndex & Router',
        createdAt: Date.parse(at(0)),
        lastUpdatedAt: Date.parse(at(21)),
        fullConversationHeadersOnly: bubbles.map((b) => ({ bubbleId: b.bubbleId, type: b.type }))
      })
    );
    for (const b of bubbles) put.run(`bubbleId:${composerId}:${b.bubbleId}`, JSON.stringify(b));
  } finally {
    db.close();
  }
}

/**
 * A chat of Cursor's agent as its transcript keeps it (~/.cursor/projects/<project>/
 * agent-transcripts/<id>/<id>.jsonl): `{ role, message: { content } }` per line, the user's text
 * inside `<user_query>`, tool calls as `tool_use` blocks, no times; a subagent in `subagents/`.
 */
function writeCursorAgentTranscript(homeDir, workspaceDir) {
  const id = '5e1f0c2a-7b3d-4e8f-9a10-2b3c4d5e6f70';
  const slug = workspaceDir.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const dir = path.join(homeDir, '.cursor', 'projects', slug, 'agent-transcripts', id);
  fs.mkdirSync(path.join(dir, 'subagents'), { recursive: true });
  const user = (text) => ({ role: 'user', message: { content: [{ type: 'text', text: `<user_info>Demo context.</user_info>\n<user_query>\n${text}\n</user_query>` }] } });
  const assistant = (say, ...tools) => ({ role: 'assistant', message: { content: [{ type: 'text', text: `Demo agent reply: ${say}` }, ...tools.map(([name, input]) => ({ type: 'tool_use', name, input }))] } });
  const lines = [
    user('Add a --batch-size flag to the benchmark and document it.'),
    assistant('I check the rules and the notes on the benchmark first.', ['Shell', { command: 'cat AGENTS.md', working_directory: workspaceDir }], ['Read', { path: path.join(workspaceDir, 'docs', 'search-notes.md') }]),
    assistant('The benchmark has a fixed batch, so the flag needs a parameter.', ['StrReplace', { path: path.join(workspaceDir, 'bench', 'batch_search.py'), old_string: 'def batch_search', new_string: demoLines('def batch_search(index, queries, batch_size=64):', 9) }]),
    assistant('Now I document it.', ['Write', { path: path.join(workspaceDir, 'docs', 'benchmark-flags.md'), contents: '# Benchmark flags\n\n## --batch-size\nQueries per batch.\n' }]),
    user('That did not work, the flag is still ignored.'),
    assistant('The flag was read but never passed on, so it was ignored.', ['StrReplace', { path: path.join(workspaceDir, 'bench', 'batch_search.py'), old_string: 'batch_size=64', new_string: demoLines('batch_size = args.batch_size', 3) }])
  ];
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'subagents', 'b7c8d9e0-1111-4222-8333-444455556666.jsonl'),
    [user('Check the refactor rules.'), assistant('I read the skill.', ['Read', { path: path.join(workspaceDir, '.cursor', 'skills', 'refactor-check', 'SKILL.md') }])].map((l) => JSON.stringify(l)).join('\n') + '\n',
    'utf8'
  );
}
