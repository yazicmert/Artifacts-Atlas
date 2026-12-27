import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { shellMovesVersions, shellOutputs, shellOutputPaths } from '../src/provenance/shell-outputs.js';
import { ProvenanceEngine } from '../src/provenance/provenance-engine.js';
import { buildShellOutputIndex } from '../src/provenance/shell-output-index.js';
import { ArtifactAtlasService } from '../src/atlas-service.js';
import { readTranscriptStructure, readRolloutStructure } from '../src/adapters/adapter-registry.js';
import { createArtifactModel, createOperationModel, WRITE_OPERATION_TYPES } from '../src/models/entities.js';
import { sessionLeftoverIds } from '../src/graph/prompt-costs.js';
import { reportData, reportCsv } from '../src/graph/report.js';
import { summarizeLeftovers, formatLeftovers } from '../src/agent/leftovers.js';

const CWD = path.resolve('/work/proj');
const HOME = path.resolve('/home/me');
const at = (...p) => path.resolve(CWD, ...p);
const F = (p) => ({ path: p, tree: false });
const T = (p) => ({ path: p, tree: true });
const sorted = (list) => [...list].sort((a, b) => a.path.localeCompare(b.path));
// A path as it is written in a shell command (forward slashes, also on Windows)
const sh = (p) => p.split(path.sep).join('/');
// The start of an absolute path in a command: `/`, or a drive (`D:/`) on Windows, where a bare
// `/srv` is a folder of Git Bash's own and is left out (SH8)
const ROOT = sh(path.resolve('/'));

/* ------------------------------------------------------------------ parser */

const TABLE = [
  // Redirections
  ['echo hi > out.txt', [F(at('out.txt'))]],
  ['echo hi >> log/a.log', [F(at('log', 'a.log'))]],
  ['make 2> err.log 1>out.log', [F(at('err.log')), F(at('out.log'))]],
  ['cmd &> all.log', [F(at('all.log'))]],
  ['cmd >| forced.txt', [F(at('forced.txt'))]],
  ['echo "a > b" \'c > d\'', []],
  ['ls 2>&1 >/dev/null', []],
  ['cmd > /dev/null 2>&1 && cmd >&2', []],
  ['cat > notes.md <<\'EOF\'\nline > not-a-file.txt\nmkdir not-a-dir\nEOF\ntouch after.txt', [F(at('notes.md')), F(at('after.txt'))]],
  ['cat <<-EOF > x.txt\n\tbody > y.txt\n\tEOF', [F(at('x.txt'))]],
  // tee, mkdir, touch
  ['npm test | tee -a test.log', [F(at('test.log'))]],
  ['mkdir out && echo x > out/a.txt', [T(at('out')), F(at('out', 'a.txt'))]],
  ['mkdir -p build/gen -m 755 deep/one', [T(at('build', 'gen')), T(at('deep', 'one'))]],
  ['touch a.txt "b c.txt"', [F(at('a.txt')), F(at('b c.txt'))]],
  // cd is followed through the chain, also into ( ) and back out
  ['cd web && npm ci', [T(at('web', 'node_modules'))]],
  [`cd ${ROOT}srv/app; mkdir logs`, [T(path.resolve('/srv/app/logs'))]],
  ['(cd sub && make) > build.log', [F(at('build.log'))]],
  ['cd sub || exit 1; touch x', [F(at('sub', 'x'))]],
  // cp, mv, rsync: the destination, and each source under it when it is a folder
  ['cp a.txt b.txt', [F(at('b.txt')), T(at('b.txt', 'a.txt'))]],
  ['cp -r src dest/', [F(at('dest')), T(at('dest', 'src'))]],
  ['mv -t archive one.log two.log', [T(at('archive', 'one.log')), T(at('archive', 'two.log'))]],
  ['mv -T old new', [F(at('new'))]],
  ['cp *.txt out-dir/x', [F(at('out-dir', 'x'))]],
  ['rsync -av --exclude .git src/ mirror', [F(at('mirror'))]],
  ['rsync -a assets backup', [F(at('backup')), T(at('backup', 'assets'))]],
  ['rsync -a dist host:/var/www', []],
  // Git
  ['git clone https://github.com/acme/widget.git', [T(at('widget'))]],
  ['git clone --depth 1 -b main git@github.com:acme/widget.git vendor/widget', [T(at('vendor', 'widget'))]],
  ['git clone --bare https://example.com/x/repo', [T(at('repo.git'))]],
  [`git -C ${ROOT}srv clone https://example.com/x/tool`, [T(path.resolve('/srv/tool'))]],
  ['git worktree add -b feature ../proj-feature', [T(path.resolve(CWD, '..', 'proj-feature'))]],
  // Package managers
  ['npm install', [T(at('node_modules'))]],
  ['npm i lodash', [T(at('node_modules'))]],
  ['pnpm add -D vitest', [T(at('node_modules'))]],
  ['yarn', [T(at('node_modules'))]],
  ['yarn --cwd packages/app add react', [T(at('packages', 'app', 'node_modules'))]],
  ['bun install', [T(at('node_modules'))]],
  ['npm --prefix ./api install', [T(at('api', 'node_modules'))]],
  ['npm install -g typescript', []],
  ['yarn global add serve', []],
  ['npm run build', []],
  ['npx create-next-app@latest my-app --ts', [T(at('my-app'))]],
  ['npx -y create-vite web', [T(at('web'))]],
  ['npx create-vite --template react later', []],
  ['npm create vite@latest site -- --template react', [T(at('site'))]],
  ['npm init astro blog', [T(at('blog'))]],
  ['npm init -y', []],
  ['pnpm create svelte kit-app', [T(at('kit-app'))]],
  ['npx tsc --outDir dist', [T(at('dist'))]],
  ['tsc -p . --outDir lib --declarationDir types', [T(at('lib')), T(at('types'))]],
  // Python
  ['python3 -m venv .venv', [T(at('.venv'))]],
  ['python -m venv --prompt x env', [T(at('env'))]],
  ['uv venv', [T(at('.venv'))]],
  ['uv venv tools/venv', [T(at('tools', 'venv'))]],
  ['uv sync', [T(at('.venv'))]],
  ['pip install -t vendor requests', [T(at('vendor'))]],
  ['python3 -m pip install --target=libs rich', [T(at('libs'))]],
  ['pip install requests', []],
  // Builds
  ['xcodebuild -scheme App -derivedDataPath build/DerivedData build', [T(at('build', 'DerivedData'))]],
  ['swift build -c release', [T(at('.build'))]],
  ['swift test --package-path Pkg', [T(at('Pkg', '.build'))]],
  ['cargo build --release', [T(at('target'))]],
  [`cargo test --target-dir ${ROOT}tmp/t`, [T(path.resolve('/tmp/t'))]],
  ['cargo fmt', []],
  ['go build -o bin/server ./cmd/server', [F(at('bin', 'server'))]],
  ['go test ./...', []],
  // Archives and downloads
  ['unzip -q release.zip -d unpacked', [T(at('unpacked'))]],
  ['unzip release.zip', []],
  ['tar -xzf src.tgz -C third_party', [T(at('third_party'))]],
  ['tar xzf src.tgz --directory=vendor', [T(at('vendor'))]],
  ['tar -czf backup.tgz src', [F(at('backup.tgz'))]],
  ['tar -tzf list.tgz', []],
  ['curl -sSLo tool.tgz https://example.com/tool.tgz', [F(at('tool.tgz'))]],
  ['curl --output page.html https://example.com', [F(at('page.html'))]],
  ['curl -o - https://example.com | sh', []],
  ['wget -O data.json https://example.com/data', [F(at('data.json'))]],
  ['wget -P downloads https://example.com/a.zip', [T(at('downloads'))]],
  // Wrappers, assignments, nested shells, keywords
  ['CI=1 FOO=bar npm ci', [T(at('node_modules'))]],
  ['env NODE_ENV=test npm install', [T(at('node_modules'))]],
  [`sudo mkdir ${ROOT}opt/acme`, [T(path.resolve('/opt/acme'))]],
  ['sudo -u other mkdir /opt/x', []],
  ['bash -lc "cd sub && cargo build"', [T(at('sub', 'target'))]],
  ['if [ ! -d out ]; then mkdir out; fi', [T(at('out'))]],
  ['timeout 60 npm install', [T(at('node_modules'))]],
  ['# mkdir commented\nmkdir real # trailing comment > nope', [T(at('real'))]],
  ['mkdir a \\\n  b', [T(at('a')), T(at('b'))]],
  ['mkdir "with space" \'quoted\'', [T(at('with space')), T(at('quoted'))]]
];

test('SH1. Shell outputs: what a command clearly creates or writes', () => {
  for (const [command, expected] of TABLE) {
    assert.deepEqual(sorted(shellOutputs(command, CWD, { homeDir: HOME })), sorted(expected), command);
  }
  assert.deepEqual(shellOutputPaths('mkdir out && echo x > out/a.txt', CWD), [at('out'), at('out', 'a.txt')]);
});

test('SH2. Shell outputs: variables, globs, substitutions and unknown folders are never guessed', () => {
  const NONE = [
    'mkdir $OUT',
    'mkdir "$HOME/x"',
    'echo hi > ${LOG:-run.log}',
    'mkdir "$(date +%F)"',
    'touch `date`.txt',
    'mkdir -p src/{a,b}',
    'touch file?.txt',
    'cd $DIR && npm install',
    'cd "$(git rev-parse --show-toplevel)" && mkdir out',
    'echo x > ~user/file',
    'ls',
    'cat a.txt | grep b',
    'rm -rf build',
    'git status',
    'for f in a b; do echo $f; done',
    'find . -name x -exec touch {} \\;',
    'xargs mkdir < dirs.txt',
    '',
    '   '
  ];
  for (const command of NONE) {
    assert.deepEqual(shellOutputs(command, CWD, { homeDir: HOME }), [], command);
  }
  // A glob in a source leaves only what is certain: the destination itself
  assert.deepEqual(shellOutputs('cp *.txt out/', CWD), [F(at('out'))]);
  // Without a known folder, only absolute paths are kept
  assert.deepEqual(shellOutputs(`mkdir rel ${ROOT}abs/dir && touch x`, null), [T(path.resolve('/abs/dir'))]);
  // ~ is read only when the home folder is known
  assert.deepEqual(shellOutputs('mkdir ~/scratch', CWD), []);
  assert.deepEqual(shellOutputs('mkdir ~/scratch', CWD, { homeDir: HOME }), [T(path.join(HOME, 'scratch'))]);
  // After `cd` with no folder or to a folder that cannot be read, relative paths are dropped
  assert.deepEqual(shellOutputs('cd "$X"; mkdir y', CWD), []);
  assert.deepEqual(shellOutputs('cd; mkdir y', CWD, { homeDir: HOME }), [T(path.join(HOME, 'y'))]);
  assert.deepEqual(shellOutputs('cd; mkdir y', CWD), []);
});

test('SH3. Shell outputs: never a root, the home folder, the working folder or above it, or a protected path', () => {
  const NONE = [
    'mkdir -p /',
    `mkdir -p ${ROOT}`,
    'mkdir -p .',
    'mkdir -p ..',
    'git clone https://example.com/a/b.git .',
    `mkdir -p ${sh(HOME)}`,
    `touch ${sh(path.dirname(HOME))}`,
    'npx create-vite .',
    'echo x > /dev/stdout'
  ];
  for (const command of NONE) {
    assert.deepEqual(shellOutputs(command, CWD, { homeDir: HOME }), [], command);
  }
  const isProtected = (p) => p.startsWith(path.resolve('/etc'));
  assert.deepEqual(shellOutputs(`echo x > ${ROOT}etc/hosts; touch ok.txt`, CWD, { isProtected }), [F(at('ok.txt'))]);
  // The same path named as a file and a folder is a folder
  assert.deepEqual(shellOutputs('touch out; mkdir -p out', CWD), [T(at('out'))]);
  // Long or odd input does not throw
  assert.deepEqual(shellOutputs('echo "unterminated > x', CWD), []);
  assert.deepEqual(shellOutputs(null, CWD), []);
  assert.deepEqual(shellOutputs('x'.repeat(2_000_000), CWD), []);
});

/* -------------------------------------------------------- provenance engine */

test('SH4. Provenance: a shell output links INFERRED, never over a recorded write, narrowed (never linked) by dates', () => {
  const ws = { id: 'ws_1', name: 'proj', canonicalPath: CWD };
  const session = { id: 'sess_1', externalSessionId: 'aaaa-bbbb', title: 'S', startedAt: '2026-11-01T10:00:00.000Z' };
  const op = (sequence, operationType, targetPath, confidence = 'INFERRED') =>
    createOperationModel({ sessionId: session.id, applicationId: 'app', sequence, toolName: 'Bash', operationType, targetPath, sourceRecordRef: `t.jsonl#L${sequence}`, confidence });
  const operations = [
    op(1, 'SHELL_OUTPUT_DIR', at('out')),
    op(2, 'SHELL_OUTPUT', at('report.csv')),
    op(3, 'WRITE', at('out', 'written.txt'), 'VERIFIED'),
    // A folder output that is the project folder (or above it) links nothing
    op(4, 'SHELL_OUTPUT_DIR', CWD),
    op(5, 'SHELL_OUTPUT_DIR', path.dirname(CWD))
  ];
  const art = (rel, createdAt = '2026-11-01T10:05:00.000Z') =>
    createArtifactModel({ canonicalPath: at(rel), name: path.basename(rel), parentDir: path.dirname(at(rel)), extension: path.extname(rel), workspaceId: ws.id, createdAt });
  const artifacts = [
    art('out/a.txt'),
    art('out/deep/b.bin'),
    art('out/written.txt'),
    art('report.csv'),
    art('out/old.txt', '2025-01-01T00:00:00.000Z'),
    art('out/epoch.txt', '1970-01-01T00:00:00.000Z'),
    art('untouched.txt'),
    art('outside/out/a.txt')
  ];
  const bulkFolders = [
    { path: at('out', 'node_modules'), name: 'node_modules', projectRoot: CWD, fileCount: 3, physicalBytes: 300 },
    { path: at('.git'), name: '.git', projectRoot: CWD, fileCount: 2, physicalBytes: 200 }
  ];
  const result = new ProvenanceEngine().analyzeProvenance({ artifacts, workspaces: [ws], sessions: [session], operations, bulkFolders });
  const by = (rel) => result.artifacts.find((a) => a.canonicalPath === at(rel));
  for (const rel of ['out/a.txt', 'out/deep/b.bin', 'report.csv', 'out/epoch.txt']) {
    const a = by(rel);
    assert.equal(a.provenanceConfidence, 'INFERRED', rel);
    assert.equal(a.provenanceBasis, 'SHELL_OUTPUT', rel);
    assert.deepEqual(a.sessionIds, [session.id], rel);
    assert.deepEqual(a.operationIds, [], `${rel}: no write tool call`);
    const ev = a.evidence.find((e) => e.ruleId === 'provenance.inferred.shell_output');
    assert.ok(ev && ev.confidence === 'INFERRED', rel);
  }
  assert.equal(by('out/written.txt').provenanceConfidence, 'VERIFIED', 'a recorded write stays VERIFIED');
  assert.equal(by('out/written.txt').provenanceBasis, null);
  assert.equal(by('out/old.txt').provenanceConfidence, 'UNKNOWN', 'born long before the session: not made by it');
  assert.equal(by('untouched.txt').provenanceConfidence, 'UNKNOWN', 'the project folder itself is never an output folder');
  assert.equal(by('outside/out/a.txt').provenanceConfidence, 'UNKNOWN');
  assert.deepEqual(bulkFolders[0].sessionIds, [session.id], 'a measured folder inside an output folder is attributed');
  assert.equal(bulkFolders[1].sessionIds, undefined);
  assert.ok(
    result.provenanceEdges.some((e) => e.sourceId === by('report.csv').id && e.targetId === session.id && e.confidence === 'INFERRED')
  );
});

test('SH5. Provenance: shell outputs are matched by path, so 40k outputs over 46k files stay fast', () => {
  const sessions = Array.from({ length: 400 }, (_, i) => ({ id: `s${i}`, externalSessionId: `ext-${i}-xxxxxxxx`, title: `S${i}`, startedAt: null }));
  const operations = [];
  for (let i = 0; i < 40000; i++) {
    operations.push(
      createOperationModel({
        sessionId: `s${i % 400}`,
        applicationId: 'app',
        sequence: i,
        toolName: 'Bash',
        operationType: i % 2 ? 'SHELL_OUTPUT' : 'SHELL_OUTPUT_DIR',
        targetPath: path.resolve('/w', `p${i % 300}`, `out${i}`),
        confidence: 'INFERRED'
      })
    );
  }
  const artifacts = [];
  for (let i = 0; i < 46000; i++) {
    const p = path.resolve('/w', `p${i % 300}`, `out${i % 40000}`, 'deep', 'er', `f${i}.js`);
    artifacts.push(createArtifactModel({ canonicalPath: p, name: path.basename(p), parentDir: path.dirname(p), extension: '.js' }));
  }
  const started = Date.now();
  const result = new ProvenanceEngine().analyzeProvenance({ artifacts, sessions, operations, workspaces: [] });
  const elapsed = Date.now() - started;
  const linked = result.artifacts.filter((a) => a.provenanceBasis === 'SHELL_OUTPUT').length;
  assert.equal(linked, 20000, 'files under the folder outputs (even indexes, same project) are linked');
  assert.ok(elapsed < 5000, `took ${elapsed} ms`);
  assert.equal(buildShellOutputIndex(operations).size, 40000);
});

/* ------------------------------------------------------------- full scans */

const MARKER = 'zebra-marker-4711';

/** A home with one Claude session that ran shell commands in a project (no Git repository). */
function makeShellHome() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'site');
  const bundle = path.join(root, 'Applications', 'Claude.app');
  fs.mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleName</key><string>Claude</string><key>CFBundleIdentifier</key><string>com.anthropic.claudefordesktop</string></dict></plist>'
  );
  const write = (rel, content) => {
    const p = path.join(project, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    return p;
  };
  write(path.join('node_modules', 'left-pad', 'index.js'), 'z'.repeat(9000));
  write(path.join('node_modules', 'left-pad', 'package.json'), '{}');
  write(path.join('out', 'a.txt'), 'x\n');
  write(path.join('out', 'b.txt'), 'written by a tool call');
  write(path.join('scratch', 'notes.tmp'), 'tmp');
  write(path.join('src', 'index.js'), 'y'.repeat(500));
  write('photo.raw', 'r'.repeat(700));

  const transcripts = path.join(home, '.claude', 'projects', 'site');
  fs.mkdirSync(transcripts, { recursive: true });
  const transcript = path.join(transcripts, 'sess-shell.jsonl');
  const base = { sessionId: 'sess-shell', cwd: project, timestamp: '2020-01-01T10:00:00.000Z' };
  const bash = (command) => JSON.stringify({ ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command, description: 'run' } }] } });
  fs.writeFileSync(
    transcript,
    [
      JSON.stringify({ ...base, type: 'user', message: { role: 'user', content: 'Set up the site' } }),
      bash(`npm install # ${MARKER}`),
      bash(`mkdir out && echo ${MARKER} > out/a.txt`),
      bash(`mkdir -p scratch && echo ${MARKER} > scratch/notes.tmp`),
      JSON.stringify({ ...base, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Write', input: { file_path: path.join(project, 'out', 'b.txt'), content: MARKER } }] } })
    ].join('\n') + '\n'
  );
  // Long finished, so nothing counts as possibly running
  const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  fs.utimesSync(transcript, old, old);
  return { root, home, project, bundle, transcript };
}

test('SH6. A scan links files named by commands a session ran: INFERRED, never LOW, counted as likely, command text kept nowhere', async () => {
  const env = makeShellHome();
  const dbPath = path.join(env.root, 'index.sqlite');
  const service = new ArtifactAtlasService({ homeDir: env.home, platform: 'darwin', dbPath });
  try {
    // The transcript's structure keeps the output paths, not the command
    const structure = readTranscriptStructure(env.transcript, { homeDir: env.home });
    assert.ok(!JSON.stringify(structure).includes(MARKER), 'no command text in the transcript structure');

    // Without the project-folders permission, shell outputs do not widen what is read
    const narrow = await service.scanAndAnalyze({ bundlePath: env.bundle });
    assert.ok(!narrow.artifacts.some((a) => a.canonicalPath === path.join(env.project, 'out', 'a.txt')), 'not read without the permission');
    assert.ok(narrow.artifacts.some((a) => a.canonicalPath === path.join(env.project, 'out', 'b.txt')), 'a recorded write is read');

    const state = await service.scanAndAnalyze({ bundlePath: env.bundle, scanScope: { projectFolders: true, dependencyFolders: true } });
    const session = state.sessions[0];
    const file = (rel) => state.artifacts.find((a) => a.canonicalPath === path.join(env.project, rel));

    // Operations: one per output path, INFERRED, none of them a write tool call
    const shellOps = state.operations.filter((o) => o.operationType.startsWith('SHELL_OUTPUT'));
    assert.deepEqual(
      shellOps.map((o) => [o.operationType, path.relative(env.project, o.targetPath)]).sort(),
      [
        ['SHELL_OUTPUT', path.join('out', 'a.txt')],
        ['SHELL_OUTPUT', path.join('scratch', 'notes.tmp')],
        ['SHELL_OUTPUT_DIR', 'node_modules'],
        ['SHELL_OUTPUT_DIR', 'out'],
        ['SHELL_OUTPUT_DIR', 'scratch']
      ]
    );
    for (const op of shellOps) {
      assert.equal(op.confidence, 'INFERRED');
      assert.ok(!WRITE_OPERATION_TYPES.has(op.operationType));
      assert.match(op.sourceRecordRef, /sess-shell\.jsonl#L\d+$/);
    }

    for (const rel of [path.join('out', 'a.txt'), path.join('scratch', 'notes.tmp')]) {
      const a = file(rel);
      assert.equal(a.provenanceConfidence, 'INFERRED', rel);
      assert.equal(a.provenanceBasis, 'SHELL_OUTPUT', rel);
      assert.deepEqual(a.sessionIds, [session.id], rel);
      assert.notEqual(a.cleanupClassification, 'LOW', `${rel}: a command alone never makes a file safe to remove`);
    }
    // A temp file in a scratch folder would be LOW with a known origin; a command is not one
    assert.equal(file(path.join('scratch', 'notes.tmp')).cleanupClassification, 'REVIEW');
    assert.equal(file(path.join('out', 'b.txt')).provenanceConfidence, 'VERIFIED', 'the recorded write stays VERIFIED');
    for (const rel of [path.join('src', 'index.js'), 'photo.raw']) {
      assert.equal(file(rel).provenanceConfidence, 'UNKNOWN', `${rel} is not named`);
      assert.deepEqual(file(rel).sessionIds, []);
      assert.equal(file(rel).cleanupClassification, 'PROTECTED');
    }

    // node_modules is measured, never listed, and attributed in the numbers only
    assert.ok(!state.artifacts.some((a) => a.canonicalPath.includes(`${path.sep}node_modules${path.sep}`)));
    const deps = state.scan.bulkFolders.find((f) => f.name === 'node_modules');
    assert.deepEqual(deps.sessionIds, [session.id]);

    // Numbers: recorded, likely (listed + measured), the app's folders, project files
    const made = state.graph.stats.madeWith;
    assert.equal(made.recorded.count, 1);
    assert.equal(made.likely.count, 2);
    assert.equal(made.likely.measuredFileCount, 2);
    assert.equal(made.likely.measuredBytes, deps.physicalBytes);
    assert.equal(made.projects.count, 2, 'project files no session named are not counted as made by the app');
    assert.equal(
      made.recorded.count + made.likely.count + made.appData.count + made.projects.count,
      state.graph.stats.artifactCount,
      'every listed file is in one part'
    );
    const cost = state.promptCosts.sessions[session.id];
    assert.equal(cost.parts.likely.count, 2);
    assert.equal(cost.likelyMeasured.count, 2);
    assert.equal(cost.parts.output.count, 1);
    assert.equal(state.promptCosts.totals.likely.count, 2);
    assert.ok(cost.costCount < cost.parts.likely.count + cost.parts.output.count + cost.parts.record.count, 'likely is not a cost');
    // "Select what it left behind" never takes files linked by a command
    const leftovers = new Set(sessionLeftoverIds(state, session.id, state.promptCosts));
    assert.ok(!leftovers.has(file(path.join('out', 'a.txt')).id));
    assert.ok(!leftovers.has(file(path.join('scratch', 'notes.tmp')).id));

    // The map's session level shows these links as inferred
    const { buildMapLevel } = await import('../src/graph/map-levels.js');
    const level = buildMapLevel(state, `session:${session.id}`);
    assert.ok(level);
    const root = buildMapLevel(state, 'root');
    assert.equal(root.nodes[0].metadata.summary.measuredBytes, state.scan.measuredPhysicalBytes, 'the root mark says what measured folders add');

    // The report and the chat summary carry numbers for likely outputs
    const data = reportData(state);
    assert.equal(data.madeWith.likely.count, 2);
    assert.equal(data.sessions[0].likely.count, 4);
    assert.match(reportCsv(data), /made with the app,Likely,4,/);
    const summary = summarizeLeftovers(state, { now: Date.now() });
    assert.equal(summary.madeWith.likely.count, 4);
    assert.equal(summary.sessions[0].likelyCount, 4);
    assert.match(formatLeftovers(summary), /likely from commands it ran/);

    // The command text is nowhere: not in the state, the report, nor the database
    assert.ok(!JSON.stringify(state).includes(MARKER), 'no command text in the scan state');
    assert.ok(!reportCsv(data).includes(MARKER));
    service.sqliteStore.close();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    for (const { name } of tables) {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all();
      assert.ok(!JSON.stringify(rows).includes(MARKER), `command text found in table ${name}`);
    }
    db.close();
    assert.ok(!fs.readFileSync(dbPath).includes(MARKER), 'nor anywhere in the database file');
  } finally {
    try { service.sqliteStore.close(); } catch { /* already closed */ }
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('SH7. Codex: shell calls in rollouts link the paths they name as output, INFERRED, without keeping the command', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-codex-')));
  const home = path.join(root, 'home');
  const project = path.join(home, 'Projects', 'shop');
  const write = (p, c) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
  };
  write(path.join(project, 'dist', 'bundle.out'), 'b');
  write(path.join(project, 'logs', 'run.txt'), 'l');
  write(path.join(project, 'readme.txt'), 'r');
  write(path.join(project, 'node_modules', 'x', 'index.js'), 'x');
  const sid = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
  const rollout = path.join(home, '.codex', 'sessions', '2026', '11', '15', `rollout-2026-11-15T10-00-00-${sid}.jsonl`);
  const call = (payload) => JSON.stringify({ timestamp: '2020-11-15T10:00:02.000Z', type: 'response_item', payload });
  write(
    rollout,
    [
      JSON.stringify({ timestamp: '2020-11-15T10:00:00.000Z', type: 'session_meta', payload: { id: sid, cwd: project, timestamp: '2020-11-15T10:00:00.000Z' } }),
      call({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', `mkdir -p dist && echo ${MARKER} > dist/bundle.out`], workdir: project }) }),
      call({ type: 'local_shell_call', action: { type: 'exec', command: ['npm', 'install'], working_directory: project } }),
      call({ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `echo ${MARKER} >> logs/run.txt` }) }),
      call({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['apply_patch', `*** Begin Patch\n*** Add File: readme.txt\n+${MARKER}\n*** End Patch`] }) })
    ].join('\n')
  );
  const read = readRolloutStructure(rollout, { homeDir: home });
  assert.ok(!JSON.stringify(read).includes(MARKER), 'no command or patch text kept');

  const service = new ArtifactAtlasService({ homeDir: home, platform: 'darwin', dbPath: path.join(root, 'index.sqlite') });
  try {
    const state = await service.scanAndAnalyze({ bundlePath: 'atlas-known:codex', scanScope: { projectFolders: true, dependencyFolders: true } });
    const shellOps = state.operations
      .filter((o) => o.operationType.startsWith('SHELL_OUTPUT'))
      .map((o) => [o.operationType, path.relative(project, o.targetPath), o.confidence])
      .sort();
    assert.deepEqual(shellOps, [
      ['SHELL_OUTPUT', path.join('dist', 'bundle.out'), 'INFERRED'],
      ['SHELL_OUTPUT', path.join('logs', 'run.txt'), 'INFERRED'],
      ['SHELL_OUTPUT_DIR', 'dist', 'INFERRED'],
      ['SHELL_OUTPUT_DIR', 'node_modules', 'INFERRED']
    ]);
    const file = (rel) => state.artifacts.find((a) => a.canonicalPath === path.join(project, rel));
    assert.equal(file(path.join('dist', 'bundle.out')).provenanceBasis, 'SHELL_OUTPUT');
    assert.equal(file(path.join('logs', 'run.txt')).provenanceConfidence, 'INFERRED');
    assert.equal(file('readme.txt').provenanceConfidence, 'VERIFIED', 'the patch is a recorded write');
    assert.deepEqual(state.scan.bulkFolders.find((f) => f.name === 'node_modules').sessionIds, [state.sessions[0].id]);
    assert.ok(!JSON.stringify(state).includes(MARKER));
  } finally {
    service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ----------------------------------------------------------------- Windows */

/** The parser as it runs on Windows, whatever this system is: the same source with Windows' paths. */
async function onWindows() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-shell-win-'));
  try {
    fs.cpSync(path.resolve('src', 'provenance', 'shell'), path.join(root, 'shell'), { recursive: true });
    fs.copyFileSync(path.resolve('src', 'provenance', 'shell-outputs.js'), path.join(root, 'shell-outputs.js'));
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
    for (const name of fs.readdirSync(path.join(root, 'shell'))) {
      const file = path.join(root, 'shell', name);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("import path from 'node:path';", "import { win32 as path } from 'node:path';"));
    }
    return await import(pathToFileURL(path.join(root, 'shell-outputs.js')).href);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('SH8. On Windows: Git Bash names for drives, and PowerShell read only where it is read the same way', async () => {
  const win = await onWindows();
  const cwd = 'C:\\Users\\sam\\app';
  const homeDir = 'C:\\Users\\sam';
  const reads = (command, powershell = false) => win.shellFileReads(command, cwd, { homeDir, powershell });
  const outputs = (command, powershell = false) => win.shellOutputPaths(command, cwd, { homeDir, powershell });
  const at = (p) => `${cwd}\\${p}`;

  // Git Bash: /c/ is the drive, and its own folders are not known
  assert.deepEqual(reads('cat /c/Users/sam/app/src/a.js'), [at('src\\a.js')]);
  assert.deepEqual(reads('cd /d/work && head -5 b.md'), ['D:\\work\\b.md']);
  assert.deepEqual(reads('cat /tmp/x.log ~/notes.md "C:\\Users\\sam\\app\\c.js"'), ['C:\\Users\\sam\\notes.md', at('c.js')]);
  assert.deepEqual(outputs('cd /c/Users/sam/app/web && npm ci; echo x > /tmp/y.txt'), [at('web\\node_modules')]);
  assert.deepEqual(outputs('mkdir -p /c /c/Users /c/Users/sam/app'), [], 'never a drive, the home folder, the working folder or above');

  // PowerShell: a backslash is only a backslash
  assert.deepEqual(reads('Get-Content docs\\a.md -TotalCount 5; cat src\\b.js', true), [at('docs\\a.md'), at('src\\b.js')]);
  assert.deepEqual(outputs('npm install; mkdir out\\gen; echo hi > out\\a.txt', true).sort(), [at('node_modules'), at('out\\a.txt'), at('out\\gen')]);
  // What only PowerShell understands: the whole command is left out rather than read wrongly
  for (const command of [
    'Set-Location web; npm install', 'sl web; npm install', 'Push-Location web; npm install',
    'cat a.js, b.js', 'if (Test-Path a.js) { cat a.js }', 'cat (Join-Path src a.js)', 'cat `\n  a.js',
    "$t = @'\ncat a.js\n'@", 'cp -Destination b.txt a.txt'
  ]) {
    assert.deepEqual([reads(command, true), outputs(command, true)], [[], []], command);
  }

  // Which shell a tool's command is for
  assert.deepEqual(['Bash', 'PowerShell', 'Shell', 'shell_command'].map((n) => win.isPowerShellTool(n)), [false, true, true, true]);
  assert.deepEqual(['Bash', 'PowerShell', 'Shell'].map((n) => win.isPowerShellTool(n, '/')), [false, true, false]);
  const codex = (command) => win.codexShellCommand({}, { command });
  assert.deepEqual(codex(['powershell.exe', '-NoProfile', '-Command', 'cat docs\\a.md']), { script: 'cat docs\\a.md', workdir: null, powershell: true });
  assert.equal(codex(['bash', '-lc', 'cat a.md']).powershell, false);
  assert.equal(codex('cat docs\\a.md').powershell, true);
  assert.equal(win.windowsPathOf('/c/x', '/'), '/c/x', 'a Mac folder of that name stays what it is');
});

test('SH9. A PowerShell tool call of Claude Code counts as a command, and keeps only its paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-pwsh-'));
  try {
    const file = path.join(root, 's.jsonl');
    const block = { type: 'tool_use', name: 'PowerShell', input: { command: `npm install; Write-Output ${MARKER}` } };
    fs.writeFileSync(file, `${JSON.stringify({ sessionId: 's', cwd: path.join(root, 'app'), type: 'assistant', message: { role: 'assistant', content: [block] } })}\n`);
    const structure = readTranscriptStructure(file, { homeDir: root });
    assert.ok(!JSON.stringify(structure).includes(MARKER));
    const [call] = structure.records.flatMap((r) => (r.record || r).message?.content || []);
    assert.deepEqual(call.input.shellOutputs, [{ path: path.join(root, 'app', 'node_modules'), tree: true }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a command in which Git put other versions of files in place, by yes or no only', () => {
  for (const c of ['git merge main', 'git -C /w/x pull --rebase', 'cd a && git checkout -b y main', 'x=$(git merge a)', 'git stash pop', 'git reset --hard']) assert.equal(shellMovesVersions(c), true, c);
  for (const c of ['npm test', 'git status', 'git checkout -b y', 'git commit -m "merge it"', 'git add -A && git push', "sed -i s/a/b/ x.js", "cat > a.sh <<'E'\ngit merge main\nE", '']) assert.equal(shellMovesVersions(c), false, c);
});

test('A build output is linked, as inferred, to the file a session wrote under its name, and only inside a build folder', () => {
  const artifact = (id, p) => createArtifactModel({ id, name: path.basename(p), extension: path.extname(p), canonicalPath: p, workspaceId: 'w' });
  const src = artifact('src', '/w/src/app.js');
  const built = artifact('built', '/w/dist/app.min.js');
  const beside = artifact('beside', '/w/lib/app.min.js');
  const op = createOperationModel({ id: 'o', sessionId: 's', operationType: 'WRITE', toolName: 'Write', targetPath: src.canonicalPath, sequence: 1 });
  new ProvenanceEngine().analyzeProvenance({ artifacts: [src, built, beside], sessions: [{ id: 's', title: 'S' }], operations: [op] });
  assert.deepEqual([src, built, beside].map((a) => a.provenanceConfidence), ['VERIFIED', 'INFERRED', 'UNKNOWN']);
  assert.deepEqual(built.sessionIds, ['s']);
});
