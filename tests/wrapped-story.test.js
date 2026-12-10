import test from 'node:test';
import assert from 'node:assert/strict';
import { wrappedStory, WRAPPED_GLOSSARY } from '../src/insights/wrapped-story.js';

const base = (numbers, extra = {}) => ({ application: { name: 'Claude Code' }, numbers: { sessionCount: 3, promptCount: 12, activeMs: 95 * 60000, ...numbers }, ...extra });
const byId = (story) => Object.fromEntries(story.map((s) => [s.id, s.text]));

test('wrapped story: nothing to say without sessions', () => {
  assert.deepEqual(wrappedStory(null), []);
  assert.deepEqual(wrappedStory({ numbers: { sessionCount: 0 } }), []);
});

test('wrapped story: sentences come from the numbers', () => {
  const story = wrappedStory(
    base(
      { stepCount: 5, promptsPerStep: 2.4, stepsWithCorrections: 2, filesWritten: 10, filesKept: 8, filesChangedLater: 1, filesGone: 1, toolCalls: 40, toolErrors: 8, tokens: { input: 1000, output: 1000, cacheRead: 8000, cacheWrite: 0 } },
      {
        hardestSteps: [{ firstPrompt: 'make the   login page work', numbers: { prompts: 4, corrections: 2, interrupts: 1, toolErrors: 0 } }],
        addedWords: [{ word: 'tests', steps: 3 }, { word: 'once', steps: 1 }],
        languages: [{ language: 'TypeScript', lines: 300 }, { language: 'CSS', lines: 100 }],
        skills: [{ name: 'review', calls: 4, sessions: 2 }]
      }
    )
  );
  const t = byId(story);
  assert.equal(t.overall, 'You worked with Claude Code in 3 sessions: 12 prompts over about 1.6 hours of active time.');
  assert.match(t.requests, /about 2 prompts/);
  assert.match(t.requests, /In 2 of 5 requests \(40%\)/);
  assert.equal(t.files, 'Of the 10 files it wrote, 8 are still as it left them, 1 was changed later and 1 is gone. Most of its work stayed as written.');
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
  const t = byId(wrappedStory(base({ stepCount: 4, promptsPerStep: 1, stepsWithCorrections: 0, filesWritten: 3, filesKept: 0, filesChangedLater: 0, filesGone: 3, toolCalls: 40, toolErrors: 1 })));
  assert.equal(t.requests, 'Most requests went through on the first prompt. None seems to have needed a correction.');
  assert.match(t.files, /^Of the 3 files it wrote, none is still as it left it and 3 are gone\. Most of it was changed or removed/);
  assert.equal(t.errors, undefined);
  assert.equal(t.tokens, undefined);
  assert.equal(t.stuck, undefined);
});

test('wrapped story: the glossary names every term it uses', () => {
  const terms = WRAPPED_GLOSSARY.map((g) => g.term);
  for (const term of ['Request', 'Correction', 'Stop', 'Still as it left it', 'Active time']) assert.ok(terms.includes(term));
});
