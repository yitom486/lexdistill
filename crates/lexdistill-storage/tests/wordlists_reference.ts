import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, output] = process.argv.slice(2);
assert.ok(path && output && path !== output && !await Bun.file(path).exists() && !await Bun.file(output).exists());
const repo = new DrizzleLearnerRepository(path);
const expected: Record<string, unknown> = {};
for (const language of ['en', 'ko', 'ja'] as const) {
  const result = await repo.listWordlists('student_web_01', language);
  if (!result.ok) throw result.error;
  assert.deepEqual(result.value.map(group => group.words.length), language === 'ja' ? [24, 100] : [24]);
  expected[language] = result.value;
}
repo.getRawDb().close();
await Bun.write(output, JSON.stringify(expected));
