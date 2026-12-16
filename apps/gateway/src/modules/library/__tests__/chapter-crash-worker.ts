import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { harnessInjection, stubPoolDriver } from './agentpool-pipeline-harness.js';
import { submitRequired } from './textbook-pipeline-fixtures.js';

const [dir, stage] = process.argv.slice(2);
if (!dir || !stage) throw new Error('missing test directory or stage');
const repo = new DrizzleLearnerRepository(join(dir, 'test.db'));
const driver = stubPoolDriver({ ask: async () => {
  appendFileSync(join(dir, 'dispatch'), 'ask\n');
  if (stage === 'sent') process.exit(81);
  return { text: 'ok', stopReason: 'end_turn' };
} });
const harness = harnessInjection(repo, new Map([['a', async scope => {
  if (stage === 'before') process.exit(80);
  await submitRequired((raw, kind) => scope.submission.execute(kind, raw, kind));
}]]), driver);
const result = await repo.executeTextbookPipeline({
  ...harness.extra, userId: 'owner', documentId: 'book', title: 'Crash test',
  tocEntries: [{ id: 'a', title: 'Lesson', level: 'lesson', startPage: 1 }],
  lessonJobs: [{ lessonId: 'a', text: 'synthetic source' }],
  forceOverwrite: true, modelRetries: 1, poolSize: 1,
  onProgress: progress => {
    if (stage === 'saved' && progress.stage === 'saved') process.exit(82);
  },
});
repo.getRawDb().close();
if (!result.ok || !result.value.allLessonsReady) {
  const message = result.ok ? result.value.errors[0]?.error : result.error.userMessage;
  if (message?.includes('待确认')) process.exit(83);
  throw new Error(message);
}
