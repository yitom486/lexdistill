import { createDrizzleDb } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import type { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { registerItem } from '../modules/learning-progress/assessment/item-versions.js';

// Seed an older AI draft without sending a generation request or relying on a model to make a mistake.
export function seedReviewChoice(repo: DrizzleLearnerRepository, userId: string, legacyConflict?: 'category' | 'marked') {
  const instance = createDrizzleDb(repo.getRawDb());
  return instance.sqlite.transaction(() => registerItem({ ...instance, repo }, { userId, language: 'en' },
    'ai:sample', 'sample-1', {
      type: 'choice', skillId: 'en.reading.detail', level: null,
      passage: 'All lighthouse tours start at the red gate. No tour starts at the main entrance.',
      prompt: legacyConflict === 'category' ? 'When do tours start?' : 'Where do tours start?',
      options: [legacyConflict === 'marked' ? 'At the main entrance (correct)' : 'At the main entrance', 'At the red gate'], answer: 'A', explanation: '合成错键样例',
    }, {
      kind: 'ai', label: '合成灯塔练习', rights: 'original', url: null, digest: 'a'.repeat(64),
      model: 'fixture', parser: 'material-v1', evidence: { kind: 'quote', quote: 'at the red gate' },
    }, nowIso())).immediate().versionId;
}
