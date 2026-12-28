import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { LearningAssessTool } from '../../../apps/gateway/src/modules/practice/tools/learning-assess-tool.ts';

const [path, dest, code] = process.argv.slice(2);
assert(path && dest && (code === 'ja' || code === 'ko' || code === 'en'));
const language: 'ja' | 'ko' | 'en' = code;
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const tool = new LearningAssessTool(repo);
const userId = 'student_web_01';
const run = 'mixed';
const now = '2026-12-12T12:00:00.000Z';
assert((await repo.updateLearnerProfile(userId, { targetLanguage: language })).ok);

const samples = [
  ['早上好', 'Good morning', '\uFEFFGood morning '],
  ['你好', 'Hello', 'x'],
  ['公园里有树', '公園に木がある', '公園で木がある'],
  ['在学校学习', '学校で学ぶ', '学校に学ぶ'],
  ['微笑', 'abc', '😀'],
  ['问候', '안녕하세요', '안녕하세용'],
  ['单词', 'Test', 'test'],
  ['短句', 'a', 'long answer'],
] as const;
const blocks = [
  { id: 'quiz', kind: 'QUIZ', gradingMode: 'AUTO_IMMEDIATE', count: 1 },
  { id: 'first', kind: 'TRANSLATION', gradingMode: 'AI_IMMEDIATE', count: 1 },
  { id: 'batch', kind: 'TRANSLATION', gradingMode: 'AI_BATCH', count: samples.length - 2 },
  { id: 'listen', kind: 'DICTATION', gradingMode: 'AI_BATCH', count: 1 },
];
db.run("INSERT INTO practice_plan_runs(id,user_id,language,blocks_json,status,started_at,created_at) VALUES (?,?,?,?,'IN_PROGRESS',?,?)",
  [run, userId, language, JSON.stringify(blocks), now, now]);
for (const block of blocks) {
  db.run("INSERT INTO practice_collections(id,user_id,language,title,plan_run_id,block_id,grading_mode,created_at) VALUES (?,?,?,'Mixed',?,?,?,?)",
    [block.id, userId, language, run, block.id, block.gradingMode, now]);
}
const testedSkillId = (language === 'ja' ? 'jp' : language) + '.grammar.test';
function insert(id: string, block: string, content: string, correctAnswer: string, order: number) {
  const type = block === 'quiz' ? 'FILL_IN_BLANK' : block === 'listen' ? 'LISTENING_DICTATION' : 'TRANSLATION';
  const question = { id, type, content, correctAnswer, prompt: content, explanation: 'Example', testedSkillId, difficultyTier: 3,
    ...(block === 'listen' && { dictation: { fullJapanese: correctAnswer } }) };
  db.run('INSERT INTO practice_items(id,user_id,language,collection_id,question_json,sort_order,collected_at) VALUES (?,?,?,?,?,?,?)',
    [id, userId, language, block, JSON.stringify(question), order, now]);
}
insert('obj', 'quiz', 'I ___ home yesterday.', 'went', 0);
const items = samples.map(([prompt, standardAnswer, userSubmission], i) => {
  const itemId = 'sub' + i;
  insert(itemId, i === 0 ? 'first' : i === samples.length - 1 ? 'listen' : 'batch', prompt, standardAnswer, i + 1);
  return { itemId, prompt, standardAnswer, userSubmission, language, testedSkillId } as const;
});
await Bun.write(path, db.serialize());
const ctx = { userId, sessionId: 'fixture' };
const batch = await tool.execute({ action: 'grade_batch', items }, ctx);
assert(batch.ok && 'results' in batch.value);
const grades = [];
for (const [i, item] of items.entries()) {
  const single = await tool.execute({ action: 'grade', ...item }, ctx);
  assert(single.ok && 'score' in single.value);
  assert.deepEqual(single.value, batch.value.results[i]?.grading);
  const answer = { itemId: item.itemId, userAnswer: item.userSubmission };
  const saved = await repo.submitPracticeItem(userId, run, item.itemId, answer.userAnswer, { ...single.value });
  assert(saved.ok);
  grades.push({ answer, grade: single.value });
}
assert((await repo.submitPracticeItem(userId, run, 'obj', 'went', {
  score: 1, isCorrect: true, correctAnswer: 'went', source: 'AUTO_IMMEDIATE', gradedBy: 'gateway', testedSkillId,
})).ok);
await Bun.write(path + '.graded', db.serialize());
const done = await repo.finalizePracticePlanRun(userId, run);
assert(done.ok);
const scores = db.query('SELECT question_id, user_answer, score, is_correct FROM quiz_attempts ORDER BY question_id').values();
const wrong = db.query('SELECT question_id, last_user_submission FROM mistakes ORDER BY question_id').values();
await Bun.write(dest, JSON.stringify({ grades, scores, wrong,
  items: items.map(({ itemId, language, standardAnswer, userSubmission }) => ({ itemId, language, standardAnswer, userSubmission })),
  batch: batch.value }));
db.close();
