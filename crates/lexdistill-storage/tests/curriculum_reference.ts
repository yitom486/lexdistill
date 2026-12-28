import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';

const [path, result] = process.argv.slice(2);
assert(path && result);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
if (result === 'reopen') {
  const expected = process.argv[4];
  const finished = await repo.listLessons(user, 'ja');
  const other = await repo.listLessons('other', 'ja');
  assert(finished.ok && other.ok && expected);
  assert.equal(finished.value.filter(item => item.completed).length, 1);
  assert.equal(finished.value[0]?.completedAt, expected);
  assert.equal(other.value.filter(item => item.completed).length, 0);
  db.close();
  process.exit(0);
}
const kana = await repo.getCurriculumKana();
const hangul = await repo.getCurriculumHangul();
const lessons = await repo.listLessons(user, 'ja');
assert(kana.ok && hangul.ok && lessons.ok && lessons.value.length && kana.value.length > 100);
const save = db.prepare('INSERT INTO kana_practice_states VALUES (?,?,?,?,?,?)');
for (const [id, errors, reps, lapses, dueAt] of [
  ['kana_a', 0, 4, 0, '2099-01-01T00:00:00Z'],
  ['kana_i', 0, 3, 0, '2000-01-01T00:00:00Z'],
  ['kana_u', 0, 2, 1, '2099-01-01T00:00:00Z'],
  ['kana_e', 2, 4, 2, '2099-01-01T00:00:00Z'],
  ['kana_ka', 0, 2, 0, '2099-01-01T00:00:00Z'],
] as const) {
  const fsrs = JSON.stringify({ state:'REVIEW', difficulty:4, stability:2, reps, lapses, dueAt });
  save.run(user, id, 'HIRAGANA', fsrs, errors, dueAt);
  save.run('other', id, 'KATAKANA', fsrs, errors, dueAt);
}
save.run(user, 'kana_o', 'HIRAGANA', 'bad-json', 100, '2026-01-01');
const ids = ['kana_a','kana_i','kana_u','kana_e','kana_o','kana_ka'];
const queue = await repo.getAdaptiveKanaQueue(user, {types:['SEION'], kanaIds:ids, limit:0});
assert(queue.ok);
const first = lessons.value[0];
assert(first);
const previous = await repo.completeLesson('other', first.skillId);
assert(previous.ok);
await Bun.write(result, JSON.stringify({
  lessons:lessons.value, kana:kana.value, hangul:hangul.value, ids, queue:queue.value, previous:previous.value,
}));
db.close();
