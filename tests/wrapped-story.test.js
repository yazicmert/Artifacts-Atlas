import test from 'node:test';
import assert from 'node:assert/strict';
import { findingText, wrappedStory, WRAPPED_GLOSSARY } from '../src/insights/wrapped-story.js';
import { promptExcerpt } from '../src/provenance/session-prompt.js';

const base = (numbers, extra = {}) => ({ application: { name: 'Claude Code' }, numbers: { sessionCount: 3, promptCount: 12, activeMs: 95 * 60000, ...numbers }, ...extra });
const byId = (story) => Object.fromEntries(story.map((s) => [s.id, s.text]));

test('wrapped story: nothing to say without sessions', () => {
  assert.deepEqual(wrappedStory(null), []);
  assert.deepEqual(wrappedStory({ numbers: { sessionCount: 0 } }), []);
});

test('wrapped story: sentences come from the numbers', () => {
  const story = wrappedStory(
    base(
      { stepCount: 5, promptsPerStep: 2.4, stepsWithCorrections: 2, filesWritten: 10, filesKept: 6, filesRewrittenLater: 2, filesChangedLater: 1, filesChangedOutside: 1, filesGone: 1, filesInManySessions: 3, toolCalls: 40, toolErrors: 8, tokens: { input: 1000, output: 1000, cacheRead: 8000, cacheWrite: 0 } },
      {
        requestSizes: [{ label: '1', requests: 1 }, { label: '2', requests: 2 }, { label: '3', requests: 2 }, { label: '4–5', requests: 0 }, { label: '6+', requests: 0 }],
        hardestSteps: [{ firstPrompt: 'make the   login page work', numbers: { prompts: 4, corrections: 2, interrupts: 1, toolErrors: 0 } }],
        addedWords: [{ word: 'tests', steps: 3 }, { word: 'once', steps: 1 }],
        languages: [{ language: 'TypeScript', lines: 300 }, { language: 'CSS', lines: 100 }],
        skills: [{ name: 'review', calls: 4, sessions: 2 }]
      }
    )
  );
  const t = byId(story);
  assert.equal(t.overall, 'You worked with Claude Code in 3 sessions: 12 prompts over about 1.6 hours of active time.');
  assert.match(t.requests, /^A request typically took 2 prompts\. /);
  assert.match(t.requests, /In 2 of 5 requests \(40%\)/);
  assert.equal(
    t.files,
    'Of the 10 files it wrote, 6 are still as they were last left, 2 were rewritten in a later session, 1 was changed by you or another program while no session ran and 1 is gone. 3 files were worked on in more than one session.'
  );
  assert.match(t.stuck, /“make the login page work”: 4 prompts, 2 corrections, 1 stop\./);
  assert.match(t.words, /“tests” only after your first prompt\. Saying it/);
  assert.doesNotMatch(t.words, /once/);
  assert.match(t.errors, /^8 of its 40 tool calls \(20%\) failed/);
  assert.equal(t.languages, 'Most of what it wrote was TypeScript: 75% of 400 lines.');
  assert.match(t.skills, /review: 4 uses in 2 sessions/);
  assert.match(t.tokens, /about 10 thousand tokens/);
  assert.match(t.tokens, /80% of them were read again from its cache/);
});

test('wrapped story: none kept, first-prompt requests, few errors', () => {
  const t = byId(wrappedStory(base({ stepCount: 4, promptsPerStep: 1, stepsWithCorrections: 0, filesWritten: 3, filesKept: 0, filesChangedLater: 0, filesGone: 3, toolCalls: 40, toolErrors: 1 }, { requestSizes: [{ label: '1', requests: 4 }] })));
  assert.equal(t.requests, 'Every request took a single prompt. None seems to have needed a correction.');
  assert.equal(t.files, 'Of the 3 files it wrote, none is still as it was last left and 3 are gone.');
  assert.equal(t.errors, undefined);
  assert.equal(t.tokens, undefined);
  assert.equal(t.stuck, undefined);
});

test('wrapped story: the glossary names every term it uses', () => {
  const terms = WRAPPED_GLOSSARY.map((g) => g.term);
  for (const term of ['Request', 'Correction', 'Stop', 'Still as it was last left', 'Rewritten in a later session', 'Changed while a session ran', 'Changed when no session ran', 'Active time']) assert.ok(terms.includes(term));
});

import { sessionTimeline, TIMELINE_NAMED_PROJECTS } from '../src/insights/wrapped-timeline.js';
import { requestSizes, hardestAcrossProjects } from '../src/insights/wrapped-view.js';

test('wrapped story: one project carrying most prompts is said, and how to see the rest', () => {
  const t = byId(wrappedStory(base({}, { projects: [{ id: 'a', name: 'atlas', prompts: 9 }, { id: 'b', name: 'blog', prompts: 3 }] })));
  assert.match(t.projects, /^75% of your prompts were for atlas/);
  assert.match(t.projects, /earlier week or month on the timeline/);
  const even = byId(wrappedStory(base({}, { projects: [{ id: 'a', name: 'atlas', prompts: 6 }, { id: 'b', name: 'blog', prompts: 6 }] })));
  assert.equal(even.projects, 'Your prompts went to 2 projects; atlas had the most (50%).');
});

test('wrapped timeline: weeks for a short history, months for a long one, colors by project', () => {
  const now = new Date(2026, 11, 10, 12).getTime();
  const day = 86400000;
  const ws = new Map([...'abcdefg'].map((k) => [k, { id: k, name: `p-${k}` }]));
  const at = (daysAgo, w) => ({ startedAt: new Date(now - daysAgo * day).toISOString(), workspaceId: w });
  const short = sessionTimeline([at(20, 'a'), at(19, 'a'), at(2, 'b'), at(1, null), { startedAt: 'nonsense' }], ws, { now });
  assert.equal(short.unit, 'week');
  assert.equal(short.buckets.reduce((n, b) => n + b.total, 0), 4);
  assert.ok(short.buckets.some((b) => b.total === 0), 'an empty week is kept as a gap');
  assert.equal(short.projects[0].name, 'p-a');
  assert.equal(short.projects[0].slot, '1');
  assert.equal(short.projects.find((p) => p.id === null).name, null);

  const sessions = [];
  [...'abcdefg'].forEach((k, i) => {
    for (let j = 0; j < 10 - i; j++) sessions.push(at(10 + j * 30, k));
  });
  const long = sessionTimeline(sessions, ws, { now });
  assert.equal(long.unit, 'month');
  assert.equal(long.projects.filter((p) => p.slot !== 'other').length, TIMELINE_NAMED_PROJECTS);
  assert.deepEqual(long.projects.slice(-2).map((p) => p.slot), ['other', 'other']);
  for (const b of long.buckets) assert.equal(Object.values(b.byProject).reduce((n, v) => n + v, 0), b.total);
  assert.equal(long.buckets.reduce((n, b) => n + b.total, 0) + long.earlierSessions, sessions.length);
  assert.equal(sessionTimeline([], ws, { now }), null);
  // One session that went on for two weeks counts where it began, and the records go to its end
  const going = sessionTimeline([{ ...at(15, 'a'), endedAt: new Date(now - day).toISOString() }], ws, { now });
  assert.equal(going.newest, now - day);
  assert.equal(going.buckets[0].total, 1);
  assert.ok(going.buckets.slice(1).some((b) => b.total === 0 && b.goingOn === 1), 'the weeks after can be opened too');
  assert.equal(going.buckets[0].goingOn, 0);
  assert.equal(sessionTimeline([{ ...at(15, 'a'), endedAt: 'nonsense' }], ws, { now }).newest, now - 15 * day);
});

test('wrapped view: request sizes and at most two hardest requests per project', () => {
  const step = (prompts, corrections = 0) => ({ numbers: { prompts, corrections } });
  const bins = requestSizes([{ steps: [step(1), step(1), step(2, 1), step(5, 2), step(9)] }]);
  assert.deepEqual(bins.map((b) => [b.label, b.requests, b.corrected]), [['1', 2, 0], ['2', 1, 1], ['3', 0, 0], ['4–5', 1, 1], ['6+', 1, 0]]);
  const wrapped = {
    sessions: [{ sessionId: 's1', workspaceId: 'a' }, { sessionId: 's2', workspaceId: 'b' }],
    hardestSteps: ['s1', 's1', 's1', 's2', 's1', 's2'].map((sessionId, i) => ({ sessionId, step: { index: i } }))
  };
  assert.deepEqual(hardestAcrossProjects(wrapped, 8).map((h) => h.step.index), [0, 1, 3, 5]);
  assert.equal(hardestAcrossProjects(wrapped, 3).length, 3);
});

test('a share is never told as nothing or everything, and a thousand of a unit is one of the next', () => {
  const t = byId(wrappedStory(base({ stepCount: 400, stepsWithCorrections: 1, toolCalls: 5000, toolErrors: 1200, tokens: { input: 999_970_000 }, context: { prompts: 3, compactions: 0, typicalShare: 0.5, typical: 999_700, peak: 1_000_000 } }, { requestSizes: [{ label: '1', requests: 399 }, { label: '2', requests: 1 }] })));
  assert.equal(t.requests, 'Most requests took a single prompt (more than 99%). In 1 of 400 requests (less than 1%) you seem to have had to correct it, going by your wording.');
  assert.match(t.errors, /^1,200 of its 5,000 tool calls \(24%\) failed/);
  assert.match(t.tokens, /^The model read and wrote about 1\.0 billion tokens/);
  assert.match(t.context, /typically had 1\.0 million tokens/);
});

test('a finding is a sentence, also when it begins with a time', () => {
  const f = { outcome: 'time', with: { label: 'With a file named', value: 20_000 }, without: { value: 300_000 } };
  assert.equal(findingText(f).text, 'Less than a minute was the typical working time, against about 5 minutes otherwise.');
});

test('a prompt is never cut inside a character', () => {
  for (const max of [5, 6, 7]) assert.ok(promptExcerpt('abc😀😀😀😀', max).isWellFormed(), String(max));
});
