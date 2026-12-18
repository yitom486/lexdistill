import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { topicMemory } from '../modules/learning-progress/application/topic-memory.js';
import { PracticeHistorySchema } from '@lexdistill/protocol';

it('reconstructs first and repeat receipts without writes, cross-track data, keys or self-assessment scores', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-history-'));
  const file = join(root, 'evidence.db');
  let repo = new DrizzleLearnerRepository(file);
  try {
    const user = 'history';
    const sets = await repo.listReadingSets(user, undefined, 'EN');
    if (!sets.ok) throw sets.error;
    const set = sets.value.find(s => s.questions.length)!;
    const answers = set.questions.map(q => q.correctAnswer);
    const wrong = set.questions.map(q => q.options.find(o => o.key !== q.correctAnswer)!.key);
    const a = { setId: set.id, round: 1, answers: wrong };
    const b = { setId: set.id, round: 2, answers };
    const saved = await repo.recordReadingPractice(user, a);
    expect(saved.ok).toBe(true);
    expect(await repo.recordReadingPractice(user, a)).toEqual(saved);
    expect((await repo.recordReadingPractice(user, b)).ok).toBe(true);
    expect((await repo.recordReadingPractice('other', b)).ok).toBe(false);
    expect((await repo.recordReadingPractice('other', { ...b, round: 1 })).ok).toBe(true);
    expect((await repo.updateLearnerProfile(user, { studyGoal: 'IELTS' })).ok).toBe(true);
    repo.submitExam(user, 'IELTS', { itemId: 'ielts-reading-park-v1', round: 1, response: { type: 'choice', index: 2 } });
    repo.submitExam(user, 'IELTS', { itemId: 'ielts-writing-library-v1', round: 1,
      response: { type: 'reflection', text: 'private raw text', criterion: 2, improvement: 'private improvement' } });
    const read = async (lang: string, page = '') => {
      const api = createLearningProgressRoutes({ repo } as GatewayDeps);
      return api.request('/api/learning/history/' + user + '?lang=' + lang + page);
    };
    const raw = repo.getRawDb().query('SELECT * FROM reading_attempts').all();
    const before = repo.getRawDb().query('SELECT total_changes() AS n').get();
    expect((await read('xx')).status).toBe(400);
    const summary = topicMemory([], repo.topicGroups(user, 'en'));
    expect(summary?.topics).toMatchObject([
      { topic: 'READING', unknown: { total: 2 * answers.length + 1 }, soloNew: { total: 0 }, strategy: 'diagnose' },
      { topic: 'WRITING', selfReported: 1, unknown: { total: 0 }, soloNew: { total: 0 } },
    ]);
    expect(JSON.stringify(summary)).not.toContain('private');
    expect(repo.topicGroups(user, 'ja').size).toBe(0);
    const res = await read('en');
    expect(res.status).toBe(200);
    const data = PracticeHistorySchema.parse(await res.json());
    expect(data.observations).toBe(4);
    expect(data.groups.find(g => g.source === 'reading')).toMatchObject({
      firstRecorded: { correct: 0, total: wrong.length }, repeated: { correct: answers.length, total: answers.length },
    });
    expect(data.entries.every(entry => entry.assistance === 'unknown')).toBe(true);
    expect(data.entries.find(e => e.grading === 'self')?.correct).toBeNull();
    expect(data.entries.find(e => e.skillId === 'en.reading.contradiction_vs_missing')?.correct).toBe(1);
    expect(new Set(data.entries.map(e => e.ref)).size).toBe(4);
    for (const fragment of ['private', set.body, 'correctAnswer', 'userAnswer', 'explanation', 'answers']) {
      expect(JSON.stringify(data)).not.toContain(fragment);
    }
    expect((await read('ja')).status).toBe(200);
    expect(await (await read('ja')).json()).toMatchObject({ observations: 0, entries: [], groups: [] });
    expect(await (await read('en','&limit=1&offset=1')).json()).toMatchObject({
      entries: [data.entries[1]], observations: 4, inputVersion: data.inputVersion,
    });
    expect((await read('en', '&limit=100000')).status).toBe(400);
    expect(repo.getRawDb().query('SELECT total_changes() AS n').get()).toEqual(before);
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    expect(await (await read('en')).json()).toEqual(data);
    expect(repo.getRawDb().query('SELECT * FROM reading_attempts').all()).toEqual(raw);
    repo.getRawDb().run("UPDATE reading_attempts SET receipt_json='{}' WHERE user_id=?", [user]);
    expect((await read('en')).ok).toBe(false);
    expect((await read('ja')).ok).toBe(true);
  } finally {
    repo.getRawDb().close();
    rmSync(root, { recursive: true, force: true });
  }
});
