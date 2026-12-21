import test from 'node:test';
import assert from 'node:assert/strict';
import { recordlessActivity, placePattern } from '../src/insights/wrapped-activity.js';

// Local times, so the weekday and hour are what the window shows
const local = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min).toISOString();

test('recordless activity: days, a run of days, weekdays, hours and spans from dates only', () => {
  const sessions = [
    { id: 's1', externalSessionId: 'aaaaaaaa-1', title: 'Session aaaaaaaa', startedAt: local(2026, 3, 2, 9), endedAt: local(2026, 3, 2, 10) }, // Monday
    { id: 's2', externalSessionId: 'bbbbbbbb-2', startedAt: local(2026, 3, 3, 9, 30), endedAt: local(2026, 3, 3, 9, 40) }, // Tuesday
    { id: 's3', externalSessionId: 'cccccccc-3', startedAt: local(2026, 3, 4, 22), endedAt: local(2026, 3, 4, 23) }, // Wednesday
    { id: 's4', externalSessionId: 'dddddddd-4', startedAt: local(2026, 3, 4, 9), endedAt: local(2026, 3, 4, 9) },
    { id: 's5', externalSessionId: 'eeeeeeee-5', startedAt: local(2026, 3, 9, 9), endedAt: local(2026, 3, 9, 9, 5) }, // a week later
    { id: 'undated', externalSessionId: 'ffffffff-6' }
  ];
  const artifacts = [
    { sessionIds: ['s1'], canonicalPath: '/h/.gemini/antigravity/brain/a/task.md', physicalInodeKey: '1:1', sizeBytes: 100, artifactType: 'SESSION_HISTORY' },
    { sessionIds: ['s2'], canonicalPath: '/h/.gemini/antigravity/brain/b/task.md', physicalInodeKey: '1:2', sizeBytes: 300, artifactType: 'SESSION_HISTORY' },
    // A hardlink of the same file is counted once
    { sessionIds: ['s2'], canonicalPath: '/h/.gemini/antigravity/brain/b/copy.md', physicalInodeKey: '1:2', sizeBytes: 300, artifactType: 'SESSION_HISTORY' },
    { sessionIds: ['s3'], canonicalPath: '/h/.gemini/antigravity/brain/c/shot.png', physicalInodeKey: '1:3', sizeBytes: 5000, artifactType: 'TEMP_FILE' },
    { sessionIds: ['s3'], canonicalPath: '/h/.gemini/antigravity/brain/c/gone.png', physicalInodeKey: '1:4', sizeBytes: 9000, artifactType: 'TEMP_FILE', quarantined: true },
    { sessionIds: ['other'], canonicalPath: '/h/elsewhere/task.md', physicalInodeKey: '1:5', sizeBytes: 7, artifactType: 'USER_CONTENT' }
  ];
  const a = recordlessActivity(sessions, artifacts);
  assert.equal(a.sessionCount, 5);
  assert.equal(a.activeDays, 4);
  assert.equal(a.longestStreak.days, 3);
  assert.equal(new Date(a.longestStreak.to).getDate(), 4);
  assert.equal(new Date(a.busiestDay.day).getDate(), 4);
  assert.equal(a.busiestDay.sessions, 2);
  assert.deepEqual(a.weekdays, [2, 1, 2, 0, 0, 0, 0]);
  assert.equal(a.hours[9], 4);
  assert.equal(a.hours[22], 1);
  assert.equal(a.spans.measured, 4);
  assert.equal(a.spans.longestMs, 3600000);
  assert.equal(a.files.count, 3);
  assert.equal(a.files.bytes, 5400);
  assert.equal(a.files.withFiles, 3);
  assert.deepEqual(a.files.kinds.map((k) => [k.kind, k.files, k.bytes]), [['TEMP_FILE', 1, 5000], ['SESSION_HISTORY', 2, 400]]);
  // Only names more than one conversation has
  assert.deepEqual(a.files.names, [{ name: 'task.md', sessions: 2, files: 2 }]);
  assert.deepEqual(a.files.places.map((pl) => [pl.place, pl.files, pl.bytes, pl.sessions]), [
    ['.gemini/antigravity/brain/c/*.png', 1, 5000, 1],
    ['.gemini/antigravity/brain/b/*.md', 1, 300, 1],
    ['.gemini/antigravity/brain/a/*.md', 1, 100, 1]
  ]);
  assert.equal(
    placePattern('/Users/me/.gemini/antigravity/brain/5f0c2a9e-1111-2222-3333-444455556666/.system_generated/steps/00000012/output.txt'),
    '.gemini/antigravity/brain/<id>/.system_generated/steps/<n>/*.txt'
  );
  assert.equal(placePattern('C:\\Users\\me\\AppData\\x\\y\\z\\file.txt'), 'x/y/z/*.txt');
  assert.equal(a.conversations[0].label, 'Conversation cccccccc');
  assert.equal(a.conversations[0].bytes, 5000);
  assert.equal(a.conversations.find((c) => c.label === 'Conversation aaaaaaaa').files, 1);

  // A period keeps the conversations it overlaps
  const week = recordlessActivity(sessions, artifacts, { from: Date.parse(local(2026, 3, 9, 0)), to: Date.parse(local(2026, 3, 15, 23)) });
  assert.equal(week.sessionCount, 1);
  assert.equal(week.files.count, 0);
  assert.deepEqual(week.conversations, []);
  assert.equal(recordlessActivity(sessions, artifacts, { from: Date.parse(local(2027, 1, 1, 0)) }), null);
  assert.equal(recordlessActivity([], artifacts), null);
});
