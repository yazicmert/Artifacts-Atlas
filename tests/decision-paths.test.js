import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClassificationEngine } from '../src/classification/classification-engine.js';
import { PlatformServices } from '../src/platform/platform-services.js';
import { suggestionContext, whyNotSuggested } from '../src/graph/cleanup-suggestions.js';
import { createQuarantineEntryModel } from '../src/models/entities.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';

const DAY = 86400000;
const APP = 'Library/Application Support';
const ID = '99999999-2222-4333-8444-555555555555';

/*
 * Places below the home folder with the label they must have, and whether Suggested cleanup may
 * offer them. [path, label, offered]. The first group holds what nobody makes again.
 */
const PATHS = [
  ['.gemini/antigravity/scratch/thesis.docx', 'HIGH', false],
  ['.gemini/antigravity/scratch/my-game/main.py', 'HIGH|PROTECTED', false],
  ['.gemini/antigravity-ide/playground/a/out/x.bin', 'HIGH', false],
  ['.gemini/antigravity-browser-profile/Default/Login Data', 'HIGH', false],
  ['.gemini/antigravity-browser-profile/Default/Preferences', 'HIGH', false],
  [`${APP}/Code/Local Storage/leveldb/000003.log`, 'HIGH', false],
  [`${APP}/Claude/IndexedDB/https_claude.ai_0.indexeddb.leveldb/000004.log`, 'HIGH', false],
  [`${APP}/Claude/Cookies`, 'HIGH', false],
  [`${APP}/Claude/local-agent-mode-sessions/a/b/outputs/out/report.docx`, 'HIGH', false],
  ['.cache/lm-studio/conversations/1750000000000.json', 'HIGH', false],
  ['.cache/lm-studio/config-presets/mine.preset.json', 'PROTECTED', false],
  ['.cache/lm-studio/user-files/pic.png', 'HIGH', false],
  ['.codex/worktrees/ab12/app/out/render-final.mov', 'HIGH', false],
  ['.codex/worktrees/ab12/app/logs/results.log', 'HIGH', false],
  ['.gemini/tmp/0f0f0f0f/shell_history', 'HIGH', false],
  ['.gemini/tmp/demo/.project_root', 'HIGH', false],
  ['.gemini/tmp/demo/tracker/a.json', 'HIGH', false],
  // Named by the table of known places (known-places.js): what you set up, wrote or cannot get back
  ['.claude/hooks/notify', 'HIGH', false],
  ['.claude/themes/mine.json', 'PROTECTED', false],
  ['.claude/output-styles/teach', 'PROTECTED', false],
  ['.claude/agent-memory/rev/data.json', 'PROTECTED', false],
  [`.claude/projects/-Users-me-app/${ID}.jsonl.superseded-1760000000000`, 'HIGH', false],
  [`.claude/file-history/${ID}/abcdef0123456789@v1`, 'HIGH', false],
  ['.local/share/claude/versions/2.1.300', 'HIGH', false],
  [`${APP}/Claude/vm_bundles/claudevm.bundle/rootfs.img`, 'HIGH', false],
  [`${APP}/Claude/Claude Extensions/ext.a/server/index.node`, 'HIGH', false],
  ['.codex/automations/daily/automation.toml', 'PROTECTED', false],
  ['.codex/themes/mine.tmTheme', 'PROTECTED', false],
  ['.codex/.tmp/x/leveldb/000003.log', 'HIGH', false],
  ['.cursor/worktrees/app/abc/photo.psd', 'HIGH', false],
  ['.cursor/chats/abc/def/store.db', 'HIGH', false],
  ['.gemini/antigravity/knowledge/topic/metadata.json', 'HIGH', false],
  ['.gemini/antigravity/mcp_config.json', 'PROTECTED', false],
  [`.gemini/antigravity/brain/${ID}/.system_generated/worktrees/a/logs/results.log`, 'HIGH', false],
  [`.gemini/antigravity/brain/${ID}/scratch/notes`, 'HIGH', false],
  ['.gemini/config/hooks.json', 'PROTECTED', false],
  ['.gemini/config/skills/a/data.bin', 'PROTECTED', false],
  ['.gemini/config/plugins/p/plugin.bin', 'HIGH', false],
  ['.codex/memories_v2/summary.bin', 'HIGH', false],
  ['.codex/.sandbox-secrets/a', 'PROTECTED', false],
  ['.gemini/history/0f0f0f0f/refs', 'PROTECTED', false],
  // Other coding tools and local AI apps (known-places-tools.js)
  [`${APP}/Zed/threads/threads.db`, 'HIGH', false],
  [`${APP}/Zed/threads/threads.db-wal`, 'HIGH', false],
  [`${APP}/Zed/db/0-stable/db.sqlite`, 'HIGH', false],
  ['Library/Group Containers/2BBY89MBSN.dev.warp/Library/Application Support/dev.warp.Warp-Stable/warp.sqlite', 'HIGH', false],
  ['.warp/themes/mine.yaml', 'PROTECTED', false],
  [`.kiro/sessions/cli/${ID}.jsonl`, 'HIGH', false],
  ['.kiro/steering/me.txt', 'PROTECTED', false],
  [`${APP}/Kiro/User/globalStorage/kiro.kiroagent/ab/cd.chat`, 'HIGH', false],
  [`${APP}/kiro-cli/data.sqlite3`, 'PROTECTED', false],
  [`${APP}/amazon-q/data.sqlite3`, 'PROTECTED', false],
  ['.factory/sessions/-a/x.settings.json', 'HIGH', false],
  ['.factory/auth.v2.file', 'PROTECTED', false],
  ['.factory/droids/a.txt', 'PROTECTED', false],
  ['.factory/artifacts/tool-outputs/a.txt', 'HIGH', false],
  ['.local/share/amp/threads/T-1.json', 'HIGH', false],
  ['.local/share/amp/secrets.json', 'PROTECTED', false],
  [`.augment/sessions/${ID}.json`, 'HIGH', false],
  ['.augment/session.json', 'PROTECTED', false],
  ['.augment/worktrees/a/logs/x.log', 'HIGH', false],
  ['.kimi/sessions/ab/cd/context.jsonl', 'HIGH', false],
  ['.kimi/credentials/kimi-code.json', 'PROTECTED', false],
  // A folder named logs that holds the conversations
  ['.vibe/logs/session/a/messages.jsonl', 'HIGH', false],
  ['.vibe/logs/session/unified/a/CURRENT', 'HIGH', false],
  ['.vibe/vibehistory', 'HIGH', false],
  ['.vibe/scratch/a.tmp', 'HIGH', false],
  ['.pi/agent/sessions/--a--/x.jsonl', 'HIGH', false],
  ['.pi/agent/auth.json', 'PROTECTED', false],
  ['.openclaw/agents/main/agent/openclaw-agent.sqlite', 'HIGH', false],
  ['.openclaw/agents/main/agent/auth-profiles.json', 'PROTECTED', false],
  ['.openclaw/workspace/tmp/a.txt', 'HIGH', false],
  ['.openclaw/openclaw.json', 'PROTECTED', false],
  ['.grok/sessions/%2Fa/x/updates.jsonl', 'HIGH', false],
  ['.openhands/conversations/a/events/event-00000-a.json', 'HIGH', false],
  ['.openhands/agent_settings.json', 'PROTECTED', false],
  ['.hermes/state.db', 'HIGH', false],
  ['.iflow/projects/a/session-1.jsonl', 'HIGH', false],
  ['.iflow/tmp/ab/shell_history', 'HIGH', false],
  ['.codebuddy/projects/a/b.jsonl', 'HIGH', false],
  ['.qoder/projects/a/b.jsonl', 'HIGH', false],
  ['.junie/sessions/a', 'HIGH', false],
  ['.letta/agents/a.json', 'PROTECTED', false],
  [`${APP}/nomic.ai/GPT4All/gpt4all-1.chat`, 'HIGH', false],
  [`${APP}/anythingllm-desktop/storage/anythingllm.db`, 'HIGH', false],
  [`${APP}/anythingllm-desktop/storage/documents/custom/a.json`, 'HIGH', false],
  ['work/app/.crush/crush.db', 'HIGH', false],
  ['work/app/.aider.chat.history.md', 'HIGH|PROTECTED', false],
  // What lies beside a session's record is part of it
  [`.claude/projects/-Users-me-app/${ID}/subagents/agent-a1.meta.json`, 'HIGH', false],
  [`.claude/projects/-Users-me-app/${ID}/subagents/agent-a1.prefix.json`, 'HIGH', false],
  [`.cursor/chats/abc/${ID}/meta.json`, 'HIGH', false],
  [`.qwen/projects/p/subagents/${ID}/a.meta.json`, 'HIGH', false],
  ['.qwen/tmp/0f0f0f0f/attachments/a.png', 'HIGH', false],
  [`.copilot/session-state/${ID}/workspace.yaml`, 'HIGH', false],
  [`.copilot/session-state/${ID}/files/logs/a.log`, 'HIGH', false],
  // A database and the part of it not written into it yet
  ['.local/share/opencode/opencode.db', 'HIGH', false],
  ['.local/share/opencode/opencode.db-wal', 'HIGH', false],
  ['.local/share/opencode/storage/message/ses_1/msg_1.json', 'HIGH', false],
  ['.local/share/opencode/snapshot/p/objects/aa/b', 'PROTECTED', false],
  ['.local/share/opencode/worktree/p/x/logs/results.log', 'HIGH', false],
  ['.local/share/opencode/mcp-auth.json', 'PROTECTED', false],
  ['.local/share/kilo/kilo.db', 'HIGH', false],
  ['.local/share/goose/sessions/sessions.db-wal', 'HIGH', false],
  [`.continue/sessions/${ID}.json`, 'HIGH', false],
  [`.codeium/windsurf/cascade/${ID}.pb`, 'HIGH', false],
  ['.codeium/windsurf/memories/a.pb', 'HIGH', false],
  ['.cline/data/db/sessions.db', 'HIGH', false],
  ['.cline/data/tasks/1700000000000/ui_messages.json', 'HIGH', false],
  ['.cline/data/settings/providers.json', 'PROTECTED', false],
  ['.cline/worktrees/ab12c/app/logs/results.log', 'HIGH', false],
  // What they write again is still offered
  ['.local/share/opencode/log/a.log', 'REVIEW', true],
  ['.copilot/logs/process-1.log', 'REVIEW', true],
  ['.cline/data/logs/a.log', 'REVIEW', true],
  ['.factory/logs/droid.log', 'REVIEW', true],
  ['.kimi/logs/kimi.log', 'REVIEW', true],
  ['.vibe/logs/vibe.log', 'REVIEW', true],
  ['.openclaw/logs/gateway.log', 'REVIEW', true],
  ['.cache/crush/a', 'LOW', true],
  ['.gemini/policies/p.toml', 'PROTECTED', false],
  ['.lmstudio/user-files/pic.png', 'HIGH', false],
  ['.lmstudio/extensions/backends/a/x.node', 'HIGH', false],
  ['.ollama/history', 'HIGH', false],
  [`${APP}/Ollama/db.sqlite`, 'HIGH', false],
  [`${APP}/Jan/data/threads/t1/thread.json`, 'HIGH', false],
  [`${APP}/com.openai.chat/recordings/r.m4a`, 'HIGH', false],
  // Known and explained, with the label it had
  ['.claude/paste-cache/0a1b2c3d.txt', 'REVIEW', false],
  ['.claude/usage-data/report', 'REVIEW', false],
  ['.cursor/projects/p/terminals/1.txt', 'REVIEW', false],
  // Named like a log or a build output only: kept for a look, not offered
  ['.claude/odd/run.log', 'REVIEW', false],
  ['.claude/odd/out/picture.png', 'REVIEW', false],
  // What the apps do make again is still offered
  ['.claude/debug/a.txt', 'LOW', true],
  // Keys and passwords, wherever a tool left them, and a name that only looks like one
  ['.claude/shell-snapshots/id_ecdsa', 'PROTECTED', false],
  ['.claude/debug/id_dsa', 'PROTECTED', false],
  ['.codex/tmp/id_ed25519_sk', 'PROTECTED', false],
  ['.codex/log/secrets.yaml', 'PROTECTED', false],
  ['.codex/tmp/.git-credentials', 'PROTECTED', false],
  ['.codex/tmp/credentials', 'PROTECTED', false],
  ['.cache/huggingface/token', 'PROTECTED', false],
  ['.cache/huggingface/stored_tokens', 'PROTECTED', false],
  // Model weights are stored under a hash, their names are only links to them
  ['.cache/huggingface/hub/models--org--name/blobs/0a1b2c', 'HIGH', false],
  ['.codex/tmp/hf/hub/datasets--org--name/blobs/0a1b2c', 'HIGH', false],
  // What a database has not taken in yet is labelled like the database
  [`${APP}/Code/User/globalStorage/state.vscdb-journal`, 'HIGH', false],
  [`${APP}/Cursor/User/globalStorage/state.vscdb-journal`, 'HIGH', false],
  [`${APP}/Cursor/User/workspaceStorage/ab12/state.vscdb-journal`, 'HIGH', false],
  ['.codex/sqlite/state_5.sqlite-journal', 'HIGH', false],
  [`${APP}/Ollama/db.sqlite-journal`, 'HIGH', false],
  [`${APP}/kiro-cli/data.sqlite3-journal`, 'HIGH|PROTECTED', false],
  ['.claude/shell-snapshots/snap-1.sh', 'LOW', true],
  ['.claude/statsig/x', 'LOW', true],
  ['.claude/logs/run.log', 'REVIEW', true],
  ['.codex/.tmp/unpack/u.dat', 'REVIEW', true],
  ['.gemini/tmp/0f0f0f0f/tool-outputs/a.txt', 'REVIEW', true],
  ['.codex/log/codex-tui.log', 'LOW', true],
  ['.codex/tmp/id_1234', 'LOW', true],
  ['.codex/tmp/token', 'LOW', true],
  ['.cache/lm-studio/server-logs/2026-01/a.log', 'REVIEW', true],
  [`${APP}/Claude/Cache/Cache_Data/f_1`, 'LOW', true],
  [`${APP}/Claude/Code Cache/js/a`, 'LOW', true],
  ['.gemini/antigravity-browser-profile/Default/Cache/Cache_Data/f_1', 'REVIEW', true]
];

const artifact = (home, rel, extra = {}) => {
  const canonicalPath = path.join(home, ...rel.split('/'));
  const old = new Date(Date.now() - 60 * DAY).toISOString();
  return {
    id: rel, name: path.basename(rel), canonicalPath, parentDir: path.dirname(canonicalPath), extension: path.extname(rel), sizeBytes: 10,
    provenanceConfidence: 'INFERRED', evidence: [], sessionIds: [], operationIds: [], sharedDependencyIndicators: [], workspaceId: null, modifiedAt: old, ...extra
  };
};

// A folder above the home folder, or the user's name, must never say what a file is
for (const home of ['me', 'scratch/me', 'build', '.cache/logs', 'src/out']) {
  test(`DP1. What nobody makes again is never offered, what the app makes again still is (home folder ${home})`, () => {
    const homeDir = path.join(path.resolve(path.sep), 'Users', ...home.split('/'));
    const engine = new ClassificationEngine({ platformServices: new PlatformServices({ homeDir }) });
    const folders = ['.local/share/opencode', '.local/share/kilo', '.local/share/goose', '.gemini', '.claude', '.codex', '.cursor', '.lmstudio', '.ollama', '.local/share/claude', '.cache/lm-studio', `${APP}/Claude`, `${APP}/Code`, `${APP}/Ollama`, `${APP}/Jan`, `${APP}/com.openai.chat`,
      '.kiro', '.factory', '.augment', '.kimi', '.vibe', '.pi', '.openclaw', '.grok', '.openhands', '.hermes', '.iflow', '.codebuddy', '.qoder', '.junie', '.letta', '.warp', '.copilot', '.qwen', '.cline', '.continue', '.codeium', '.cache/crush', '.local/share/amp',
      `${APP}/Zed`, `${APP}/Kiro`, `${APP}/kiro-cli`, `${APP}/amazon-q`, `${APP}/nomic.ai`, `${APP}/anythingllm-desktop`, 'Library/Group Containers/2BBY89MBSN.dev.warp'];
    const state = {
      application: { knownDataDirectories: folders.map((f) => ({ path: path.join(homeDir, ...f.split('/')) })) },
      artifacts: [], sessions: [], workspaces: [], operations: [], scan: { completedAt: new Date().toISOString() }
    };
    const context = suggestionContext(state);
    for (const [rel, label, offered] of PATHS) {
      const a = artifact(homeDir, rel);
      const result = engine.classifySingleArtifact(a);
      assert.ok(label.split('|').includes(result.riskCategory), `${rel}: ${result.riskCategory}, expected ${label}`);
      const reason = whyNotSuggested({ ...a, artifactType: result.artifactType, cleanupClassification: result.riskCategory }, context);
      assert.equal(!reason, offered, `${rel}: ${reason || 'offered'}`);
    }
    // The user's own scratch folder in a project, even when a session wrote the file
    const own = engine.classifySingleArtifact(artifact(homeDir, 'scratch/thesis/chapter1.tex', { workspaceId: 'ws', provenanceConfidence: 'VERIFIED' }));
    assert.notEqual(own.riskCategory, 'LOW');
  });
}

test('DP1b. The same file gets the same label on Windows, also in the folders of a Microsoft Store app', () => {
  const root = path.join(path.resolve(path.sep), 'Users', 'me');
  const label = (platform, rel) => {
    const engine = new ClassificationEngine({ platformServices: new PlatformServices({ homeDir: root, platform }) });
    const { riskCategory, artifactType } = engine.classifySingleArtifact(artifact(root, rel));
    return `${riskCategory} ${artifactType}`;
  };
  for (const [rel] of PATHS) {
    const mac = label('darwin', rel);
    const places = [rel.replace(APP, 'AppData/Roaming')];
    if (rel.startsWith(`${APP}/Claude/`)) places.push(rel.replace(APP, 'AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming'));
    for (const place of places) assert.equal(label('win32', place), mac, place);
  }
});

test('DP2. A file moved before the rules became more careful is not deleted on its date: it stays in the Quarantine and can be put back', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-paths-')));
  const homeDir = path.join(dir, 'home');
  const service = new ArtifactAtlasService({ homeDir, dbPath: path.join(dir, 'a.sqlite'), quarantineRoot: path.join(dir, 'vault') });
  try {
    const { sqliteStore, cleanupEngine } = service;
    const quarantinedAt = new Date(Date.now() - 8 * DAY).toISOString();
    const autoPurgeAt = new Date(Date.now() - DAY).toISOString();
    const files = {
      thesis: ['.gemini/antigravity/scratch/thesis.docx', 'TEMP_FILE', 'LOW'],
      database: [`${APP}/Code/Local Storage/leveldb/000003.log`, 'LOG', 'REVIEW'],
      oddLog: ['.claude/odd/run.log', 'LOG', 'REVIEW'],
      cache: ['.claude/statsig/x', 'REGENERABLE_CACHE', 'LOW'],
      realLog: ['.claude/logs/run.log', 'LOG', 'REVIEW']
    };
    const entries = Object.entries(files).map(([id, [rel, artifactType, riskCategory]]) => {
      const at = path.join(dir, 'vault', 'batches', 'b1', id);
      const entry = createQuarantineEntryModel({
        id, batchId: 'b1', artifactId: id, artifactName: path.basename(rel), quarantinePath: path.join(at, 'payload'), manifestPath: path.join(at, 'manifest.json'), originalPath: path.join(homeDir, ...rel.split('/')), status: 'QUARANTINED', artifactType, riskCategory,
        quarantinedAt, autoPurgeAt, scheduledBy: 'suggested-cleanup', sizeBytes: 4
      });
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(entry.quarantinePath, 'data');
      fs.writeFileSync(entry.manifestPath, JSON.stringify(entry));
      return entry;
    });
    sqliteStore.saveQuarantineEntries(entries);
    const result = await cleanupEngine.runScheduledDeletions();
    const left = (id) => fs.existsSync(path.join(dir, 'vault', 'batches', 'b1', id, 'payload'));
    assert.deepEqual(Object.keys(files).filter(left), ['thesis', 'database', 'oddLog'], JSON.stringify(result));
    assert.deepEqual([result.deleted, result.unscheduled], [2, 3]);
    const thesis = sqliteStore.getQuarantineEntryById('thesis');
    assert.deepEqual([thesis.status, thesis.autoPurgeAt, thesis.scheduledBy], ['QUARANTINED', null, null]);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'vault', 'batches', 'b1', 'thesis', 'manifest.json'), 'utf8'));
    assert.deepEqual([manifest.status, manifest.autoPurgeAt], ['QUARANTINED', null]);
    assert.ok(sqliteStore.quarantineOverview({}).entries.some((e) => e.id === 'thesis'), 'listed on its own, to be put back');
    assert.equal((await cleanupEngine.runScheduledDeletions()).unscheduled, 0, 'told once');
  } finally {
    service.sqliteStore.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
