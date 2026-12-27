import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWrapped } from '../src/insights/prompt-flow.js';
import { readSkillSources } from '../src/insights/skill-sources.js';
import { skillUseBySource } from '../src/insights/skill-use.js';
import { wrappedForWindow } from '../src/insights/wrapped-view.js';

/** A home and projects with these skills; `use` says how often each source's skills were used. */
function installed(t, folders) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-skill-sources-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const skills = (dir, names) => {
    for (const name of names) {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      fs.writeFileSync(path.join(dir, name, 'SKILL.md'), 'x');
    }
    return dir;
  };
  const home = path.join(root, '.claude');
  skills(path.join(home, 'skills'), folders.home || []);
  const projects = (folders.projects || []).map(([rel, names]) => {
    const at = path.join(root, ...rel.split('/').filter(Boolean));
    return { name: path.basename(at), path: at, dir: names && skills(path.join(at, '.claude', 'skills'), names) };
  });
  const read = readSkillSources([home], { projectSkillFolders: projects.flatMap((p, index) => (p.dir ? [{ index, name: p.name, root: p.path, dir: p.dir }] : [])) });
  const use = (calls) => skillUseBySource(calls, read, { projects, homes: [home] });
  const callsOf = (calls) => Object.fromEntries(use(calls).filter((s) => s.calls).map((s) => [s.id, s.calls]));
  return { root, home, read, use, callsOf, at: (...parts) => path.join(root, ...parts) };
}

test('a skill loaded from a project counts there, also when the home folder has one of that name', (t) => {
  const s = installed(t, { home: ['deploy'], projects: [['shop', ['deploy']]] });
  const calls = [{ name: 'deploy', calls: 3, where: s.at('shop', '.claude', 'skills', 'deploy') }];
  assert.deepEqual(s.callsOf(calls), { 'project:0': 3 });
  const unused = Object.fromEntries(s.use(calls).map((x) => [x.id, x.unusedNames]));
  assert.deepEqual(unused, { own: ['deploy'], 'project:0': [] }, 'the one in the home folder was not used');
  // Where the project folder was not read, its skill is still not the home folder's
  const unread = installed(t, { home: ['deploy'], projects: [['shop', null]] });
  assert.deepEqual(unread.callsOf([{ name: 'deploy', calls: 1, where: unread.at('shop', '.claude', 'skills', 'deploy') }]), { 'project:0': 1 });
});

test('a skill of a project inside another counts for the inner one, one in the home folder for none', (t) => {
  const s = installed(t, { home: ['notes'], projects: [['', null], ['shop', null], ['shop/api', null]] });
  assert.deepEqual(s.callsOf([{ name: 'x', calls: 2, where: s.at('shop', 'api', '.claude', 'skills', 'x') }]), { 'project:2': 2 });
  assert.deepEqual(s.callsOf([{ name: 'notes', calls: 2, where: path.join(s.home, 'skills', 'notes') }]), { own: 2 }, 'a session started in the home folder makes it a project');
  assert.deepEqual(s.callsOf([{ name: 'gone', calls: 2, where: path.join(s.home, 'skills', 'gone') }]), { none: 2 });
});

test('a use finds its skill whatever the case and the separators, as "not used" does', (t) => {
  const s = installed(t, { home: ['release-notes', 'mine'] });
  assert.deepEqual(s.callsOf([{ name: 'Release_Notes', calls: 2 }]), { own: 2 });
  assert.deepEqual(s.use([{ name: 'Release_Notes', calls: 2 }])[0].unusedNames, ['mine']);
  assert.deepEqual(s.callsOf([{ name: 'constructor', calls: 1 }]), { none: 1 });
});

test('the window says how many skills it leaves out, not only up to the names it was given', async (t) => {
  const names = Array.from({ length: 60 }, (_, i) => `skill-${String(i).padStart(2, '0')}`);
  const s = installed(t, { home: names });
  const wrapped = await buildWrapped([]);
  const [own] = wrappedForWindow({ ...wrapped, application: null, period: null, projects: [], skillSources: s.use([]) }).skillSources;
  assert.deepEqual([own.skills, own.skillNames.length, own.moreSkills, own.unused, own.unusedNames.length, own.moreUnused], [60, 8, 52, 60, 12, 48]);
});
