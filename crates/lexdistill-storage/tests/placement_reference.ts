import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [file, examId, output] = process.argv.slice(2);
assert(file && examId && output);
const repo = new DrizzleLearnerRepository(file);
try {
  const result = examId === 'start'
    ? await repo.startPlacementExam('student_web_01', 'en', 'BEGINNER')
    : await repo.finishPlacementExam('student_web_01', examId);
  if (!result.ok) throw result.error;
  await Bun.write(output, JSON.stringify(result.value));
} finally {
  repo.getRawDb().close();
}
