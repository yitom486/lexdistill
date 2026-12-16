import { expect, it } from 'bun:test';
import { exportDatabaseSnapshot } from '@lexdistill/storage-sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';

it('isolates exam evidence, rejects invented results and reopens identical feedback after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lex-exam-'));
  const file = join(dir, 'test.db');
  let repo = new DrizzleLearnerRepository(file);
  const request = (goal = 'IELTS', body?: object, user = 'owner') =>
    createLearningProgressRoutes({ repo } as GatewayDeps).request('/api/learning/exam/' + user + '/' + goal,
      body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  try {
    await repo.updateLearnerProfile('owner', { targetLanguage: 'en', studyGoal: 'IELTS', examTargetScore: 7, conversationGoal: true });
    const before = await repo.getOrCreateDailyStudyPlan('owner', undefined, 'en');
    const res = await request();
    expect(res.status).toBe(200);
    const board = await res.json();
    expect(board.target).toBe(7);
    expect(board.items.map((i: { skill: string }) => i.skill).sort()).toEqual(['listening','reading','speaking','writing']);
    expect(JSON.stringify(board)).not.toContain('answerIndex');
    expect((await request('JLPT_N2')).ok).toBe(false);
    expect((await request('IELTS', undefined, 'other')).ok).toBe(false);
    const reading = board.items.find((i: {skill: string}) => i.skill === 'reading');
    const cmd = { itemId: reading.id, round: 1, response: { type: 'choice', index: 0 } };
    for (const bad of [{ ...cmd, correct: true }, { ...cmd, round: 2 }, { ...cmd, itemId: 'unknown' },
      { ...cmd, response: { type: 'choice', index: 99 } }, { ...cmd, response: { ...cmd.response, score: 9 } }]) {
      expect((await request('IELTS', bad)).ok).toBe(false);
    }
    const submit = async () => (await request('IELTS', cmd)).json();
    const db = repo.getRawDb();
    db.run("CREATE TRIGGER reject_exam AFTER INSERT ON exam_attempts BEGIN SELECT RAISE(ABORT, 'test'); END");
    expect((await request('IELTS', cmd)).ok).toBe(false);
    expect(db.query('SELECT COUNT(*) AS n FROM exam_attempts').get()).toEqual({ n: 0 });
    db.run('DROP TRIGGER reject_exam');
    const saved = await submit();
    expect(saved).toMatchObject({ round: 1, item: reading, response: cmd.response, result: { type: 'key', correct: false, answerIndex: 2 } });
    expect(saved.result.basis.length).toBeGreaterThan(10);
    expect(await submit()).toEqual(saved);
    expect((await request('IELTS', { ...cmd, response: { type: 'choice', index: 1 } })).ok).toBe(false);
    expect((await request('IELTS', cmd, 'other')).ok).toBe(false);
    const retry = { ...cmd, round: 2, response: { type: 'choice', index: 2 } };
    expect(await (await request('IELTS', retry)).json()).toMatchObject({ result: { correct: true } });
    const speaking = board.items.find((i: {skill: string}) => i.skill === 'speaking');
    expect((await request('IELTS', { itemId: speaking.id, round: 1, response: {
      type: 'reflection', criterion: 3, text: 'test', improvement: 'test', audio: 'do not store',
    } })).ok).toBe(false);
    const writing = board.items.find((i: {skill: string}) => i.skill === 'writing');
    const review = { itemId: writing.id, round: 1, response: { type: 'reflection', text: 'I support the proposal.',
      criterion: 0, improvement: '补一个具体例子' } };
    expect((await request('IELTS', { ...review, response: { ...review.response, improvement: '  ' } })).ok).toBe(false);
    expect((await request('IELTS', { ...review, response: { ...review.response, criterion: 8 } })).ok).toBe(false);
    expect((await request('IELTS', { ...review, response: cmd.response })).ok).toBe(false);
    expect(await (await request('IELTS', review)).json()).toMatchObject({ item: writing, response: review.response,
      result: { type: 'self', basis: writing.criteria[0] } });
    const after = await repo.getOrCreateDailyStudyPlan('owner', undefined, 'en');
    expect(after.ok && after.value.warmup).toEqual(before.ok && before.value.warmup);
    await repo.updateLearnerProfile('owner', { targetLanguage: 'ja', studyGoal: 'JLPT_N2' });
    const jp = await (await request('JLPT_N2')).json();
    expect(jp.target).toBeNull();
    expect(jp.items.map((i: { skill: string }) => i.skill).sort()).toEqual(['grammar','listening','reading','vocabulary']);
    expect(jp.latest).toEqual([]);
    expect((await request('JLPT_N2', cmd)).ok).toBe(false);
    for (const item of jp.items) {
      expect(await (await request('JLPT_N2', { ...cmd, itemId: item.id })).json()).toMatchObject({
        item, result: { type: 'key', basis: expect.any(String) },
      });
    }
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    const restored = await (await request()).json();
    expect(restored.latest).toHaveLength(2);
    expect(restored.latest.find((r: {round: number}) => r.round === 2)?.item).toEqual(reading);
    expect(await (await request('IELTS/' + reading.id + '/1')).json()).toEqual(saved);
    expect((await request('JLPT_N2/' + reading.id + '/1')).ok).toBe(false);
    expect((await request('IELTS/' + reading.id + '/1', undefined, 'other')).ok).toBe(false);
    const targetPath = join(dir, 'backup.db');
    const backup = await exportDatabaseSnapshot({ sqlite: repo.getRawDb() }, { sourcePath: file, targetPath });
    if (!backup.ok) throw backup.error;
    const copy = new DrizzleLearnerRepository(targetPath);
    try {
      expect(copy.examBoard('owner', 'IELTS')).toEqual(restored);
      expect(copy.examReview('owner', 'IELTS', reading.id, 1)).toEqual(saved);
      expect(copy.examBoard('owner', 'JLPT_N2').latest).toHaveLength(4);
      expect(copy.getRawDb().query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { copy.getRawDb().close(); }
    await repo.updateLearnerProfile('owner', { targetLanguage: 'en', studyGoal: 'CET6' });
    expect((await request('IELTS', { ...cmd, round: 3 })).ok).toBe(false);
    expect(repo.getRawDb().query('SELECT COUNT(*) AS n FROM exam_attempts').get()).toEqual({ n: 7 });
  } finally {
    repo.getRawDb().close();
    rmSync(dir, { recursive: true, force: true });
  }
});
