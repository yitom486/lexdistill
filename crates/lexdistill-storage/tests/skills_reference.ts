import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { summarizeLearningEvidence } from '../../../packages/learner-core/src/learning-evidence.ts';
import assert from 'node:assert/strict';

const [path, result] = process.argv.slice(2) as [string, string];
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
assert((await repo.getLearnerProfile(user)).ok);
for (const [id, dimension, totalAttempts, correctAttempts, consecutiveErrors, proficiency] of [
  ['en.reading.main', 'READING', 5, 5, 0, .85],
  ['en.tense', 'GRAMMAR', 2, 0, 2, 0],
  ['en.rare', 'VOCABULARY', 0, 0, 0, 1],
  ['jp.polite', 'NUANCE_PRAGMATIC', 1, 0, 1, 0],
  ['jp.sound', 'LISTENING', 5, 3, 0, .6],
  ['jp.basic', 'VOCABULARY', 8, 4, 0, .5],
  ['ko.read', 'READING', 0, 0, 0, 0],
] as const) {
  const metric = { id, dimension, name: id, totalAttempts, correctAttempts, consecutiveErrors, proficiency,
    status: 'WEAKNESS' as const, ...(totalAttempts ? { lastPracticedAt: '2026-12-18T12:00:00Z' } : {}) };
  assert((await repo.saveSkillMetric(user, metric)).ok);
  assert((await repo.saveSkillMetric('other', { ...metric, name: 'foreign' })).ok);
}
const snapshots = [];
for (const targetLanguage of ['en', 'ja', 'ko'] as const) {
  const result = await repo.getProfileSnapshot(user, targetLanguage);
  if (!result.ok) throw result.error;
  const allMetrics = result.value.allMetrics.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const { attempts, correct, observedSkillCount, accuracy } = summarizeLearningEvidence(allMetrics, targetLanguage);
  snapshots.push({ userId: user, targetLanguage, allMetrics, evidence: { attempts, correct, observedSkillCount, accuracy } });
}
await Bun.write(result, JSON.stringify(snapshots));
db.close();
