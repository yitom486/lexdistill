import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { exportDatabaseSnapshot } from '@lexdistill/storage-sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GatewayDeps } from '../composition/gateway-deps.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';

function setup(repo: DrizzleLearnerRepository) {
  const api = createLearningProgressRoutes({ repo } as GatewayDeps);
  return (patch: object) => api.request('/api/profile/learner', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  });
}

it('restores a main-only profile and keeps each language, score, date and evidence independent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lex-goals-'));
  const file = join(root, 'learning.db');
  const backup = join(root, 'backup.db');
  const old = new Database(file, { create: true });
  old.run('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  old.run("INSERT INTO schema_migrations VALUES(1,'v1-clean-baseline','t')");
  old.close();
  const initial = new DrizzleLearnerRepository(file);
  const db = initial.getRawDb();
  db.run(`INSERT INTO learner_profiles(user_id,target_language,study_goal,overall_level,total_quizzes_answered,
    daily_goal_new_words,word_level_filter_json,updated_at) VALUES('learner','ja','DAILY_CONVERSATION','N4',31,7,'["N4"]','t')`);
  db.run(`INSERT INTO learner_language_profiles(user_id,language,study_goal,overall_level,updated_at)
    VALUES ('learner','en','CET4','A2','t'), ('other','ja','JLPT_N3','N5','t')`);
  // Recreate the previous release's two profile tables before reopening.
  for (const { name } of db.query<{ name: string }, []>("PRAGMA table_info('learner_language_profiles')").all()) {
    if (['conversation_goal','exam_target_score','exam_date'].includes(name)) db.run('ALTER TABLE learner_language_profiles DROP COLUMN ' + name);
  }
  db.run('ALTER TABLE daily_study_plans DROP COLUMN warmup_json');
  db.run('DROP TABLE writing_receipts');
  db.run('DROP TABLE exam_attempts');
  db.run('DROP TABLE reading_attempts');
  db.run('DELETE FROM schema_migrations WHERE version > 2');
  const snapshot = await exportDatabaseSnapshot({ sqlite: db }, { sourcePath: file, targetPath: backup });
  db.close();
  if (!snapshot.ok) throw snapshot.error;
  let repo = new DrizzleLearnerRepository(file);
  try {
    const update = setup(repo);
    const original = await repo.getLearnerProfile('learner');
    expect(original.ok && original.value).toMatchObject({ studyGoal: 'DAILY_CONVERSATION', conversationGoal: true,
      examTargetScore: null, examDate: null, dailyGoalNewWords: 7, wordLevelFilter: ['N4'], overallLevel: 'N4', totalQuizzesAnswered: 31 });
    expect(await (await update({ studyGoal: 'JLPT_N2', conversationGoal: true })).json()).toMatchObject({
      conversationGoal: true, studyGoal: 'JLPT_N2', overallLevel: 'N4', examTargetScore: null, examDate: null,
    });
    expect(await (await update({ targetLanguage: 'en' })).json()).toMatchObject({ studyGoal: 'CET4', conversationGoal: false });
    expect(await (await update({ studyGoal: 'IELTS', conversationGoal: true, examTargetScore: 7.5, examDate: '2027-02-28' })).json())
      .toMatchObject({ studyGoal: 'IELTS', overallLevel: 'A2', conversationGoal: true, examTargetScore: 7.5 });
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(file);
    const ja = await repo.getLearnerProfile('learner', 'ja');
    expect(ja.ok && ja.value).toMatchObject({ studyGoal: 'JLPT_N2', conversationGoal: true, examDate: null,
      examTargetScore: null, totalQuizzesAnswered: 31, overallLevel: 'N4' });
    const en = await repo.getLearnerProfile('learner');
    expect(en.ok && en.value).toMatchObject({ targetLanguage: 'en', studyGoal: 'IELTS', examDate: '2027-02-28', examTargetScore: 7.5 });
    const other = await repo.getLearnerProfile('other', 'ja');
    expect(other.ok && other.value).toMatchObject({ studyGoal: 'JLPT_N3', conversationGoal: false, overallLevel: 'N5' });
    const changed = await setup(repo)({ studyGoal: 'CET6' });
    expect(await changed.json()).toMatchObject({ examDate: null, examTargetScore: null, conversationGoal: true });
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(backup);
    const restored = await repo.getLearnerProfile('learner');
    expect(restored).toEqual(original);
    expect(repo.getRawDb().query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  } finally {
    repo.getRawDb().close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects mismatched goals, invalid dates and forged progress, and rolls back both tables on failure', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  const update = setup(repo);
  try {
    const original = await repo.getLearnerProfile('learner');
    for (const invalid of [
      { targetLanguage: 'ja', studyGoal: 'IELTS' }, { studyGoal: 'IELTS', examTargetScore: 11 },
      { studyGoal: 'IELTS', examDate: '2027-02-29' }, { studyGoal: 'DAILY_CONVERSATION', examDate: '2027-02-28' },
      { totalQuizzesAnswered: 999 }, { overallLevel: 'N1' }, { targetLanguage: 'unknown' },
    ]) expect((await update(invalid)).status).toBe(400);
    expect(await repo.getLearnerProfile('learner')).toEqual(original);
    db.run(`CREATE TRIGGER stop_mirror BEFORE UPDATE ON learner_profiles
      WHEN new.study_goal='IELTS' BEGIN SELECT RAISE(ABORT,'injected'); END`);
    expect((await update({ displayName: 'changed', studyGoal: 'IELTS', conversationGoal: true })).ok).toBe(false);
    expect(await repo.getLearnerProfile('learner')).toEqual(original);
  } finally {
    db.close();
  }
});
