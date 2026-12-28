import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { assemblePracticeRun } from '../../../apps/gateway/src/modules/practice/application/practice-assembly.ts';

const [path, phase] = process.argv.slice(2);
assert.ok(path && await Bun.file(path).exists() && (phase === 'before' || phase === 'after'));
const repo = new DrizzleLearnerRepository(path);
const user = 'student_web_01';
const run = await repo.startPracticePlanRun(user, {
  language: 'en',
  blocks: [{ id: 'new', kind: 'VOCAB_NEW', count: 5, gradingMode: 'AUTO_IMMEDIATE' }],
});
if (!run.ok) throw run.error;
const result = await assemblePracticeRun(repo, user, run.value.id);
if (!result.ok) throw result.error;
if (phase === 'before') {
  assert.equal(result.value.totalItems, 0);
  assert.deepEqual(result.value.skippedBlocks, [{ blockId: 'new', kind: 'VOCAB_NEW', reason: 'NEED_STUDY' }]);
} else {
  const items = await repo.getPracticeRunItems(user, run.value.id);
  if (!items.ok) throw items.error;
  const words = items.value.map(({ question }) => 'content' in question ? question.content : null);
  assert.deepEqual(words.sort(), ['grove', 'orchard', 'tree']);
}
repo.getRawDb().close();
