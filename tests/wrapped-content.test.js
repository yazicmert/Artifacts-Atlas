import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeSessionFlow, buildWrapped, numbersOnly } from '../src/insights/prompt-flow.js';
import { languageOf, markdownKindOf, markdownShape, countLines, writtenContentOf, skillOfToolCall } from '../src/insights/written-content.js';
import { readSkillSources, skillUseBySource, cleanSourceAddress } from '../src/insights/skill-sources.js';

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
  const a = '/p/a.ts';
  const md = '/p/docs/guide.md';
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
    assert.deepEqual(flow.numbers.skills, { 'docs-kit:write-readme': 1, 'my-skill': 1 });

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
    assert.deepEqual(wrapped.numbers.skills[0], { name: 'docs-kit:write-readme', calls: 2 });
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
    const text = JSON.stringify(read);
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
    await fetch(`${url}/api/scan/start`, { method: 'POST', headers, body: JSON.stringify({ bundlePath: path.join(root, 'sandbox', 'Applications', 'Claude.app') }) });
    const { wrapped } = await (await fetch(`${url}/api/wrapped`, { headers })).json();
    assert.equal(wrapped.languages[0].language, 'TypeScript');
    assert.ok(wrapped.languages.some((l) => l.language === 'Python'));
    assert.deepEqual(wrapped.markdown.kinds.map((k) => k.kind).sort(), ['Docs', 'README']);
    assert.ok(wrapped.markdown.headings.some((h) => h.text === 'Overview' && h.files === 2));
    const market = wrapped.skillSources.find((s) => s.label === 'example-org/agent-plugins');
    assert.deepEqual([market.skills, market.plugins, market.calls], [3, 2, 2]);
    assert.deepEqual(wrapped.skills[0], { name: 'search-tools:bench-report', calls: 2 });
    assert.equal(wrapped.numbers.languages, undefined, 'the charts are sent once');
    assert.equal(JSON.stringify(wrapped).includes(root), false, 'no full paths go to the window');
  } finally {
    await shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
