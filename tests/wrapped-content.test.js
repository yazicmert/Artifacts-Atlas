import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeSessionFlow, buildWrapped, numbersOnly } from '../src/insights/prompt-flow.js';
import { languageOf, markdownKindOf, markdownShape, countLines, writtenContentOf, skillOfToolCall, skillOfSkillFile, isMarkdownPath } from '../src/insights/written-content.js';
import { shellMarkdownReads, codexShellCommand } from '../src/provenance/shell-outputs.js';
import { cleanSourceAddress } from '../src/insights/skill-address.js';
import { readSkillSources } from '../src/insights/skill-sources.js';
import { skillUseBySource } from '../src/insights/skill-use.js';

const SID = '99999999-2222-4333-8444-555555555555';

test('languages come from the file name, Markdown kinds from its name and folder', () => {
  assert.equal(languageOf('/p/src/app.tsx'), 'TypeScript');
  assert.equal(languageOf('/p/tool.py'), 'Python');
  assert.equal(languageOf('/p/Dockerfile'), 'Docker');
  assert.equal(languageOf('/p/README.md'), 'Markdown');
  assert.equal(languageOf('/p/blob.xyz'), 'Other');
  assert.equal(markdownKindOf('/p/README.md'), 'README');
  assert.equal(markdownKindOf('/p/CLAUDE.md'), 'Agent instructions');
  assert.equal(markdownKindOf('/home/u/.claude/skills/x/SKILL.md'), 'Skills');
  assert.equal(markdownKindOf('/p/docs/setup.md'), 'Docs');
  assert.equal(markdownKindOf('/p/plans/q3.md'), 'Plans & notes');
  assert.equal(markdownKindOf('/p/CHANGELOG.md'), 'Changelog');
  assert.equal(markdownKindOf('/p/random.md'), 'Other Markdown');
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a'), 1);
  assert.equal(countLines('a\nb\n'), 2);
});

test('Markdown shape: elements counted, headings cleaned, code fences not read as Markdown', () => {
  const { counts, headings } = markdownShape(
    '# Title with [a link](x.md)\n\nText one\ngoes on.\n\n## **Setup**\n- one\n- [ ] todo\n- [x] done\n1. first\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```md\n# not a heading\n- not an item\n```\n'
  );
  assert.deepEqual(headings, ['Title with a link', 'Setup']);
  assert.deepEqual(counts, { headings: 2, listItems: 2, tasks: 2, tableRows: 2, codeBlocks: 1, links: 1, paragraphs: 1 });
});

test('written content: Write, Edit, MultiEdit and apply_patch give lines per file; skills by name', () => {
  // Paths as this system writes them: a patch names files with /, matched on every system
  const a = path.join(path.resolve('/p'), 'a.ts');
  const md = path.join(path.resolve('/p'), 'docs', 'guide.md');
  assert.deepEqual(writtenContentOf('Write', { file_path: a, content: 'x\ny\nz\n' }, [a]), [{ path: a, language: 'TypeScript', lines: 3 }]);
  assert.equal(writtenContentOf('Edit', { file_path: a, old_string: 'q', new_string: 'r\ns' }, [a])[0].lines, 2);
  assert.equal(writtenContentOf('MultiEdit', { file_path: a, edits: [{ new_string: 'a' }, { new_string: 'b\nc' }] }, [a])[0].lines, 3);
  const patch = '*** Begin Patch\n*** Add File: docs/guide.md\n+# Guide\n+- step\n*** Update File: a.ts\n@@\n-old\n+new\n+++ not counted\n*** End Patch';
  const fromPatch = writtenContentOf('apply_patch', { input: patch }, [md, a]);
  assert.deepEqual(fromPatch.map((w) => [w.path, w.lines]), [[md, 2], [a, 1]]);
  assert.deepEqual(fromPatch[0].headings, ['Guide']);
  assert.equal(fromPatch[0].markdown.kind, 'Docs');
  assert.deepEqual(writtenContentOf('Write', { file_path: a }, [a]), [], 'no text, nothing counted');
  assert.equal(skillOfToolCall('Skill', { skill: 'plug:review' }), 'plug:review');
  assert.equal(skillOfToolCall('SlashCommand', { command: '/deploy now please' }), 'deploy');
  assert.equal(skillOfToolCall('Write', { skill: 'x' }), null);
});

function writeTranscript(dir, project, sid, extra = []) {
  const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
  const user = (min, content) => ({ type: 'user', sessionId: sid, cwd: project, timestamp: at(min), message: { role: 'user', content } });
  const assistant = (min, blocks) => ({ type: 'assistant', sessionId: sid, cwd: project, timestamp: at(min), message: { role: 'assistant', content: blocks } });
  const tool = (name, input) => ({ type: 'tool_use', name, input });
  const records = [
    user(0, 'Write the docs and the server'),
    assistant(1, [
      tool('Write', { file_path: path.join(project, 'README.md'), content: '# Project\n## Overview\nPRIVATE_BODY_TEXT\n' }),
      tool('Write', { file_path: path.join(project, 'README.md'), content: '# Project\n## Overview\n## Usage\nPRIVATE_BODY_TEXT\n' }),
      tool('Write', { file_path: path.join(project, 'server.py'), content: 'SECRET_CODE = 1\nprint(2)\n' }),
      tool('Skill', { skill: 'docs-kit:write-readme' }),
      tool('Skill', { skill: 'my-skill' }),
      ...extra
    ])
  ];
  const file = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}

test('a session flow: written files by language, Markdown and skills; only numbers may be kept', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-written-'));
  try {
    const project = path.join(root, 'proj');
    fs.mkdirSync(project, { recursive: true });
    const file = writeTranscript(root, project, SID);
    const flow = analyzeSessionFlow(file, { sessionId: SID });
    const readme = flow.written.find((f) => f.path.endsWith('README.md'));
    assert.deepEqual([readme.language, readme.writes, readme.lines, readme.markdownKind, readme.markdown.headings], ['Markdown', 2, 7, 'README', 5]);
    assert.deepEqual(flow.display.headings, ['Project', 'Overview', 'Usage'], 'a heading counts once per file');
    assert.deepEqual(flow.numbers.skills.map((k) => [k.name, k.calls, k.via.tool]), [['docs-kit:write-readme', 1, 1], ['my-skill', 1, 1]]);

    const kept = JSON.stringify(numbersOnly(flow));
    for (const s of ['PRIVATE_BODY_TEXT', 'SECRET_CODE', 'Overview', 'Usage']) assert.equal(kept.includes(s), false, `${s} is not in the numbers`);
    for (const s of ['PRIVATE_BODY_TEXT', 'SECRET_CODE']) assert.equal(JSON.stringify(flow).includes(s), false, `${s} is never read out`);

    // Two sessions writing the same README: one file, its headings in two files
    const other = writeTranscript(root, project, 'other-session');
    const wrapped = await buildWrapped([
      { id: 'a', externalSessionId: SID, sourcePath: file },
      { id: 'b', externalSessionId: 'other-session', sourcePath: other }
    ]);
    const md = wrapped.numbers.languages.find((l) => l.language === 'Markdown');
    assert.deepEqual([md.files, md.writes, md.lines], [1, 4, 14]);
    assert.equal(wrapped.numbers.languages[0].language, 'Markdown', 'sorted by lines');
    assert.deepEqual(wrapped.numbers.markdown.kinds.map((k) => [k.kind, k.files]), [['README', 1]]);
    assert.equal(wrapped.display.markdownHeadings.find((h) => h.text === 'Overview').files, 2);
    const kit = wrapped.numbers.skills[0];
    assert.deepEqual([kit.name, kit.calls, kit.sessions], ['docs-kit:write-readme', 2, 2]);
    assert.equal(JSON.stringify(wrapped.numbers).includes('Overview'), false, 'headings are display-only');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('skill sources: marketplaces, Git addresses without credentials, links not followed, nothing outside the config folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-skills-'));
  try {
    const home = path.join(root, '.claude');
    const plugins = path.join(home, 'plugins');
    const kit = path.join(plugins, 'cache', 'market', 'docs-kit', '1.0.0');
    fs.mkdirSync(path.join(kit, 'skills', 'write-readme'), { recursive: true });
    fs.writeFileSync(path.join(kit, 'skills', 'write-readme', 'SKILL.md'), 'x');
    fs.mkdirSync(path.join(kit, 'skills', 'not-a-skill'), { recursive: true });
    // A plugin whose install path is outside the config folder: listed, its folder not read
    const outside = path.join(root, 'elsewhere', 'skills', 'sneaky');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'SKILL.md'), 'x');
    fs.writeFileSync(
      path.join(plugins, 'known_marketplaces.json'),
      JSON.stringify({ market: { source: { source: 'github', repo: 'acme/agent-kit' } }, private: { source: { source: 'git', url: 'https://user:TOKEN123@git.example.com/team/skills.git?ref=x#frag' } } })
    );
    fs.writeFileSync(
      path.join(plugins, 'installed_plugins.json'),
      JSON.stringify({ version: 1, plugins: { 'docs-kit@market': { installPath: kit }, 'away@private': { installPath: path.join(root, 'elsewhere') } } })
    );
    const skills = path.join(home, 'skills');
    fs.mkdirSync(path.join(skills, 'cloned', '.git'), { recursive: true });
    fs.writeFileSync(path.join(skills, 'cloned', 'SKILL.md'), 'x');
    fs.writeFileSync(path.join(skills, 'cloned', '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:someone/cool-skills.git\n');
    fs.mkdirSync(path.join(skills, 'mine'));
    fs.writeFileSync(path.join(skills, 'mine', 'SKILL.md'), 'x');
    let linked = true;
    try {
      fs.symlinkSync(outside, path.join(skills, 'linked'), 'dir');
    } catch {
      linked = false; // Windows without the right to make links
    }

    const read = readSkillSources([home]);
    const byLabel = Object.fromEntries(read.sources.map((s) => [s.label, s]));
    assert.deepEqual(byLabel['acme/agent-kit'].skillNames, ['docs-kit:write-readme']);
    assert.equal(byLabel['acme/agent-kit'].kind, 'github');
    assert.equal(byLabel['git.example.com/team/skills'].plugins, 1);
    assert.equal(byLabel['git.example.com/team/skills'].skills, 0, 'a folder outside the config folder is not read');
    assert.deepEqual(byLabel['someone/cool-skills'].skillNames, ['cloned']);
    assert.deepEqual(byLabel['Added to the skills folder'].skillNames, ['mine']);
    if (linked) assert.deepEqual(byLabel['Linked from another folder'].skillNames, ['linked']);
    const text = JSON.stringify([read.sources, ...read.sourceOfSkill]);
    for (const s of ['TOKEN123', 'user:', 'ref=x', 'frag', 'sneaky']) assert.equal(text.includes(s), false, `${s} is not shown`);

    const use = skillUseBySource(
      [
        { name: 'docs-kit:write-readme', calls: 3 },
        { name: 'write-readme', calls: 1 },
        { name: 'mine', calls: 2 },
        { name: 'built-in', calls: 4 }
      ],
      read
    );
    const usedBy = Object.fromEntries(use.map((s) => [s.label, s.calls]));
    assert.equal(usedBy['acme/agent-kit'], 4, 'a plugin skill called by its own name counts too');
    assert.equal(usedBy['Added to the skills folder'], 2);
    assert.equal(usedBy['Built in, or not installed now'], 4);
    // Installed but named by no use: a plugin skill used by its own name is used, so is a
    // skill whose name differs only in case or separators
    const unusedBy = Object.fromEntries(use.map((s) => [s.label, s.unusedNames]));
    assert.deepEqual(unusedBy['acme/agent-kit'], []);
    assert.deepEqual(unusedBy['someone/cool-skills'], ['cloned']);
    assert.deepEqual(unusedBy['Added to the skills folder'], []);
    assert.equal(use.find((s) => s.label === 'someone/cool-skills').unused, 1);
    const none = skillUseBySource([{ name: 'Cloned', calls: 1 }], read);
    assert.deepEqual(none.find((s) => s.label === 'someone/cool-skills').unusedNames, [], 'case does not matter');
    assert.deepEqual(none.find((s) => s.label === 'Added to the skills folder').unusedNames, ['mine']);

    assert.deepEqual(cleanSourceAddress('https://github.com/a/b.git'), { host: 'github.com', repo: 'a/b', label: 'a/b' });
    assert.equal(cleanSourceAddress('file:///etc/passwd'), null);
    assert.equal(cleanSourceAddress('javascript:alert(1)'), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the Wrapped endpoint: languages, Markdown and skill sources of the sample', async () => {
  const { createAtlasServer } = await import('../src/ui/server.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-wrapped-charts-'));
  const { server, sessionToken, shutdown } = createAtlasServer({ sandboxRoot: path.join(root, 'sandbox'), platform: 'darwin', dataDir: path.join(root, 'data') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'X-Atlas-Token': sessionToken, 'Content-Type': 'application/json' };
  try {
    const scanned = await (await fetch(`${url}/api/scan/start`, { method: 'POST', headers, body: JSON.stringify({ bundlePath: path.join(root, 'sandbox', 'Applications', 'Claude.app') }) })).json();
    assert.equal(scanned.ok, true, `scan: ${JSON.stringify(scanned.error)}`);
    const answer = await (await fetch(`${url}/api/wrapped`, { headers })).json();
    assert.equal(answer.ok, true, `wrapped: ${JSON.stringify(answer.error)}`);
    const { wrapped } = answer;
    assert.equal(wrapped.languages[0].language, 'TypeScript');
    assert.ok(wrapped.languages.some((l) => l.language === 'Python'));
    assert.deepEqual(wrapped.markdown.kinds.map((k) => k.kind).sort(), ['Docs', 'README']);
    assert.ok(wrapped.markdown.headings.some((h) => h.text === 'Overview' && h.files === 2));
    const market = wrapped.skillSources.find((s) => s.label === 'example-org/agent-plugins');
    assert.deepEqual([market.skills, market.plugins, market.calls], [3, 2, 2]);
    assert.deepEqual(wrapped.skills[0], { name: 'search-tools:bench-report', calls: 2, sessions: 2, via: { tool: 2, typed: 0, read: 0, shell: 0 }, subagent: 0, places: [{ name: 'neural-search-engine', calls: 2 }] });
    const notes = wrapped.skills.find((k) => k.name === 'release-notes');
    assert.deepEqual([notes.calls, notes.via.tool, notes.via.typed], [2, 1, 1], 'a typed slash command counts as a use');
    const docs = Object.fromEntries(wrapped.docs.files.map((d) => [d.name.split('/').slice(1).join('/'), d]));
    assert.deepEqual([docs['CLAUDE.md'].loaded, docs['CLAUDE.md'].sessions, docs['CLAUDE.md'].kind], [2, 2, 'Agent instructions']);
    assert.deepEqual([docs['docs/search-notes.md'].read, docs['docs/search-notes.md'].written], [1, 1]);
    assert.deepEqual([docs['README.md'].shell, docs['README.md'].written], [1, 1]);
    assert.ok(wrapped.docs.files.every((d) => !path.isAbsolute(d.name) && d.path === undefined), 'files go by name');
    assert.equal(wrapped.docs.byHow.loaded, 2);
    assert.equal(wrapped.numbers.languages, undefined, 'the charts are sent once');
    assert.equal(JSON.stringify(wrapped).includes(root), false, 'no full paths go to the window');
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ---------- which skills and Markdown files a session used ---------- */

const at = (min) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();

function claudeRecords(sid, project) {
  const base = (min, extra) => ({ sessionId: sid, cwd: project, timestamp: at(min), ...extra });
  return {
    user: (min, content, extra = {}) => base(min, { type: 'user', message: { role: 'user', content }, ...extra }),
    meta: (min, content, extra = {}) => base(min, { type: 'user', isMeta: true, message: { role: 'user', content }, ...extra }),
    assistant: (min, blocks, extra = {}) => base(min, { type: 'assistant', message: { role: 'assistant', content: blocks }, ...extra }),
    attachment: (min, attachment) => base(min, { type: 'attachment', attachment }),
    tool: (name, input, id) => ({ type: 'tool_use', id: id || `${name}-${Math.random()}`, name, input })
  };
}

const writeLines = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
};

test('typed slash commands, loaded instructions, reads, compaction lists and subagents: names and paths, never text', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-skill-events-'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(home, 'proj');
    const r = claudeRecords(SID, project);
    const file = path.join(home, '.claude', 'projects', '-proj', `${SID}.jsonl`);
    writeLines(file, [
      r.attachment(0, { type: 'skill_listing', names: ['dataviz'], content: 'LISTING_TEXT' }),
      r.attachment(0, { type: 'instructions', files: [{ path: path.join(project, 'CLAUDE.md'), type: 'Project', content: 'SECRET_INSTRUCTIONS' }] }),
      // A typed skill: the app adds its body as a meta record (never read)
      r.user(1, '<command-message>release-notes</command-message>\n<command-name>/release-notes</command-name>\n<command-args>PRIVATE_ARGS v2</command-args>'),
      r.meta(1, [{ type: 'text', text: 'SKILL_BODY_TEXT' }]),
      // A built-in command with output and no skill body: not a prompt, not a skill
      r.user(2, '<command-name>/model</command-name>\n<command-args></command-args>'),
      r.user(2, '<local-command-stdout>Set model</local-command-stdout>'),
      // A listed skill typed: counted at once
      r.user(3, '<command-name>/dataviz</command-name>\n<command-args></command-args>'),
      r.user(4, 'Now read the plan'),
      r.assistant(5, [
        r.tool('Read', { file_path: path.join(project, 'docs', 'plan.md') }),
        r.tool('Read', { file_path: path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md') }),
        r.tool('Read', { file_path: path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md'), offset: 200 }),
        r.tool('Read', { file_path: path.join(project, 'src', 'main.ts') }),
        r.tool('Bash', { command: 'cat .cursor/rules/style.mdc && head -5 README.md' }),
        r.tool('Skill', { skill: 'dataviz' })
      ]),
      // After a compaction the app lists the skills it had loaded again, with the content
      r.attachment(6, { type: 'invoked_skills', skills: [{ name: 'dataviz', path: 'bundled:dataviz', content: 'BUNDLED_BODY' }, { name: 'team-style', path: path.join(project, '.claude', 'skills', 'team-style', 'SKILL.md'), content: 'X' }] }),
      r.attachment(6, { type: 'instructions', files: [{ path: path.join(project, 'CLAUDE.md'), type: 'Project', content: 'SECRET_INSTRUCTIONS' }] }),
      r.assistant(7, [r.tool('Skill', { skill: 'team-style' })])
    ]);
    // A subagent: its own file, its records marked as a side chain, the parent's session ID
    const sub = claudeRecords(SID, project);
    writeLines(path.join(path.dirname(file), SID, 'subagents', 'agent-a1.jsonl'), [
      sub.user(5, 'SUBAGENT_PROMPT', { isSidechain: true }),
      sub.assistant(5, [sub.tool('Skill', { skill: 'pdf' }), sub.tool('Write', { file_path: path.join(project, 'notes', 'findings.md'), content: '# Found\n' })], { isSidechain: true })
    ]);

    const services = { homeDir: home, isProtectedSystemPath: () => false };
    const flow = analyzeSessionFlow(file, { sessionId: SID, platformServices: services });
    assert.equal(flow.numbers.promptCount, 3, 'two typed skills and one prompt; the built-in command and the subagent prompt are not prompts');
    const skills = Object.fromEntries(flow.numbers.skills.map((k) => [k.name, k]));
    assert.deepEqual(skills['release-notes'].via, { tool: 0, typed: 1, read: 0, shell: 0 });
    assert.deepEqual([skills.dataviz.calls, skills.dataviz.via.typed, skills.dataviz.via.tool, skills.dataviz.where], [2, 1, 1, 'bundled']);
    assert.deepEqual([skills.pdf.calls, skills.pdf.via.read, skills.pdf.looked, skills.pdf.subagent], [1, 0, 1, 1], 'Claude Code has the Skill tool: a SKILL.md it only reads is no use; the subagent used it');
    assert.equal(skills['team-style'].where, path.join(project, '.claude', 'skills', 'team-style', 'SKILL.md'));
    assert.equal(skills.model, undefined);
    const docs = Object.fromEntries(flow.numbers.docs.map((d) => [path.relative(project, d.path), d]));
    assert.equal(docs['CLAUDE.md'].loaded, 1, 'loaded instructions count once per session');
    assert.equal(docs['CLAUDE.md'].kind, 'Agent instructions');
    assert.equal(docs[path.join('docs', 'plan.md')].read, 1);
    assert.equal(docs[path.join('.cursor', 'rules', 'style.mdc')].shell, 1, '.mdc is Markdown');
    assert.equal(docs['README.md'].shell, 1);
    assert.deepEqual([docs[path.join('notes', 'findings.md')].written, docs[path.join('notes', 'findings.md')].subagent], [1, 1]);
    assert.equal(Object.keys(docs).some((k) => k.endsWith('main.ts')), false);

    const all = JSON.stringify(flow);
    for (const s of ['SECRET_INSTRUCTIONS', 'SKILL_BODY_TEXT', 'BUNDLED_BODY', 'LISTING_TEXT', 'SUBAGENT_PROMPT', 'cat .cursor', 'head -5']) assert.equal(all.includes(s), false, `${s} is never read out`);
    const kept = JSON.stringify(numbersOnly(flow));
    assert.equal(kept.includes('PRIVATE_ARGS'), false, 'what was typed after a command is display-only');
    assert.ok(flow.steps[0].display.firstPrompt.startsWith('/release-notes'));

    // The sources: built in, and a project's own skills folder (from the recorded path)
    const wrapped = await buildWrapped([{ id: 'a', externalSessionId: SID, sourcePath: file }], { platformServices: services });
    const use = skillUseBySource(wrapped.numbers.skills, { sources: [], sourceOfSkill: new Map() }, { projects: [{ name: 'proj', path: project }] });
    const byKind = Object.fromEntries(use.map((s) => [s.kind, s]));
    assert.deepEqual([byKind.builtin.label, byKind.builtin.calls], ['Built into the app', 2]);
    assert.deepEqual([byKind.project.label, byKind.project.skillNames], ['proj', ['team-style']]);
    assert.equal(JSON.stringify(use).includes(project), false, 'a project source is not named by its path');
    assert.deepEqual(byKind.none.skillNames.sort(), ['pdf', 'release-notes']);
    assert.equal(wrapped.numbers.docs.byHow.loaded, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('skills across sessions: uses and sessions; events outside the period are left out', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-skill-period-'));
  try {
    const project = path.join(root, 'proj');
    const make = (sid, minutes) => {
      const r = claudeRecords(sid, project);
      const file = path.join(root, `${sid}.jsonl`);
      writeLines(file, [r.user(0, 'Go'), ...minutes.map((m) => r.assistant(m, [r.tool('Skill', { skill: 'review' }), r.tool('Read', { file_path: path.join(project, 'NOTES.md') })]))]);
      return { id: sid, externalSessionId: sid, sourcePath: file };
    };
    const sessions = [make('s1', [1, 2]), make('s2', [3, 600])];
    const w = await buildWrapped(sessions);
    assert.deepEqual([w.numbers.skills[0].calls, w.numbers.skills[0].sessions], [4, 2]);
    assert.deepEqual([w.numbers.docs.files[0].sessions, w.numbers.docs.files[0].read, w.numbers.docs.files[0].reads], [2, 2, 4]);
    const cut = await buildWrapped(sessions, { to: Date.parse(at(100)) });
    assert.deepEqual([cut.numbers.skills[0].calls, cut.numbers.skills[0].sessions], [3, 2], 'the use ten hours later is outside the period');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Codex: the Markdown files and skills a shell command reads, from its text in memory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-codex-reads-'));
  try {
    const home = path.join(root, 'home');
    const project = path.join(home, 'repo');
    const file = path.join(home, '.codex', 'sessions', 'rollout-1.jsonl');
    const item = (min, payload) => ({ timestamp: at(min), type: 'response_item', payload });
    writeLines(file, [
      { timestamp: at(0), type: 'session_meta', payload: { id: 'codex-1', cwd: project } },
      item(0, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Use the release skill' }] }),
      item(1, { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['bash', '-lc', 'cat ~/.codex/skills/release/SKILL.md && sed -n 1,40p AGENTS.md'], workdir: project }) }),
      item(2, { type: 'function_call', name: 'shell_command', call_id: 'c2', arguments: JSON.stringify({ command: 'rg -n TODO docs/guide.md', workdir: project }) }),
      item(3, { type: 'local_shell_call', call_id: 'c3', action: { type: 'exec', command: ['cat', 'CHANGELOG.md'], working_directory: project } })
    ]);
    const flow = analyzeSessionFlow(file, { platformServices: { homeDir: home, isProtectedSystemPath: () => false } });
    assert.deepEqual(flow.numbers.skills.map((k) => [k.name, k.via.shell]), [['release', 1]]);
    assert.deepEqual(flow.numbers.docs.map((d) => [path.relative(project, d.path), d.shell]).sort(), [['AGENTS.md', 1], ['CHANGELOG.md', 1], [path.join('docs', 'guide.md'), 1]]);
    const all = JSON.stringify(flow);
    for (const s of ['sed -n', 'rg -n', 'TODO', 'bash -lc']) assert.equal(all.includes(s), false, `${s}: the command is never kept`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shellMarkdownReads: only Markdown a reader names, never a guess', () => {
  const H = path.resolve('/home/u');
  const W = path.resolve('/w');
  const reads = (cmd, cwd = W) => shellMarkdownReads(cmd, cwd, { homeDir: H }).map((p) => path.relative(path.parse(p).root, p).split(path.sep).join('/'));
  assert.deepEqual(reads('cat ~/.codex/skills/x/SKILL.md'), ['home/u/.codex/skills/x/SKILL.md']);
  assert.deepEqual(reads('sed -n 1,200p docs/a.md && head -50 README.md | grep foo'), ['w/docs/a.md', 'w/README.md']);
  assert.deepEqual(reads('grep -n readme.md notes.md'), ['w/notes.md'], 'the pattern is not a file');
  assert.deepEqual(reads('grep -e x -- a.md b.md'), ['w/a.md', 'w/b.md']);
  assert.deepEqual(reads(`cd sub && cat AGENTS.md; (cd ${path.resolve('/other').split(path.sep).join('/')} && cat x.md); cat y.md`), ['w/sub/AGENTS.md', 'other/x.md', 'w/sub/y.md']);
  assert.deepEqual(reads('bash -lc "cat ~/.codex/AGENTS.md"'), ['home/u/.codex/AGENTS.md']);
  assert.deepEqual(reads('while read l; do echo; done < plan.mdc'), ['w/plan.mdc']);
  for (const cmd of ['cat $HOME/x.md *.md', 'rg -n TODO --glob "*.md" .', 'echo hi > out.md', 'rm notes.md', 'cat notes.txt', 'cat "$(ls)".md']) {
    assert.deepEqual(reads(cmd), [], cmd);
  }
  assert.deepEqual(reads('cat rel.md', null), [], 'a relative path needs the folder');
  assert.deepEqual(codexShellCommand({}, { command: ['bash', '-lc', 'cat a.md'], workdir: W }), { script: 'cat a.md', workdir: W, powershell: false });
  assert.equal(skillOfSkillFile('/h/.claude/skills/x/SKILL.md'), 'x');
  assert.equal(skillOfSkillFile('/repo/SKILL.md'), null);
  assert.equal(isMarkdownPath('/r/.cursor/rules/a.mdc'), true);
  assert.equal(languageOf('/r/.cursor/rules/a.mdc'), 'Markdown');
});

test('a project\'s own skills: read only from project folders the scan walked', async () => {
  const { createDeterministicDemoEnvironment } = await import('../src/fixtures/demo-environment.js');
  const { ArtifactAtlasService } = await import('../src/atlas-service.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-project-skills-'));
  let service = null;
  try {
    const demo = createDeterministicDemoEnvironment(root);
    const skills = path.join(demo.workspaceDir, '.claude', 'skills');
    for (const name of ['deploy-check', 'schema-notes']) {
      fs.mkdirSync(path.join(skills, name), { recursive: true });
      fs.writeFileSync(path.join(skills, name, 'SKILL.md'), '---\nname: x\n---\n');
    }
    fs.mkdirSync(path.join(skills, 'no-skill-file'));
    service = new ArtifactAtlasService({ homeDir: demo.homeDir, platform: 'darwin', dbPath: path.join(root, 'i.sqlite'), quarantineRoot: path.join(root, 'vault') });

    // Without the project-folders permission the project folder is not read
    await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath });
    let w = await service.wrappedView();
    assert.equal(w.skillSources.some((s) => s.kind === 'project' && s.skills > 0), false);

    await service.scanAndAnalyze({ bundlePath: demo.appBundles.claude.bundlePath, scanScope: { projectFolders: true } });
    w = await service.wrappedView();
    const own = w.skillSources.find((s) => s.kind === 'project' && s.skills > 0);
    assert.ok(own, 'the project\'s skills are a source');
    assert.equal(own.label, 'neural-search-engine');
    assert.deepEqual(own.skillNames.sort(), ['deploy-check', 'schema-notes']);
    assert.match(own.id, /^project:\d+$/, 'named by its place, never by its path');
    assert.deepEqual(own.unusedNames.sort(), ['deploy-check', 'schema-notes']);
    assert.equal(JSON.stringify(w.skillSources).includes(demo.workspaceDir), false);
  } finally {
    if (service) service.sqliteStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('project skills: a folder outside its project is not read, and uses join the project\'s source', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-project-skills-unit-'));
  try {
    const project = path.join(root, 'proj');
    const dir = path.join(project, '.claude', 'skills');
    fs.mkdirSync(path.join(dir, 'lint-rules'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'lint-rules', 'SKILL.md'), 'x');
    const elsewhere = path.join(root, 'elsewhere', 'skills');
    fs.mkdirSync(path.join(elsewhere, 'sneaky'), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, 'sneaky', 'SKILL.md'), 'x');
    const read = readSkillSources([], {
      projectSkillFolders: [
        { index: 0, name: 'proj', root: project, dir },
        { index: 1, name: 'other', root: project, dir: elsewhere }
      ]
    });
    assert.deepEqual(read.sources.map((s) => [s.id, s.skillNames]), [['project:0', ['lint-rules']]]);
    const use = skillUseBySource([{ name: 'lint-rules', calls: 2, where: path.join(dir, 'lint-rules') }], read, { projects: [{ name: 'proj', path: project }] });
    assert.equal(use.length, 1, 'one source for the project, not two');
    assert.equal(use[0].calls, 2);
    assert.deepEqual(use[0].unusedNames, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
