import assert from 'node:assert/strict';
import { setSystemTime } from 'bun:test';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { ObjectiveAnswerInputSchema } from '../../../packages/protocol/src/schemas/quiz.ts';

const [dir, mode] = process.argv.slice(2);
assert(dir);
const userId = 'student_web_01';
const start = Date.parse('2026-12-26T11:20:00.000Z');
for (const language of ['en', 'ja', 'ko'] as const) {
  setSystemTime(new Date(start));
  const base = dir + '/' + language;
  const repo = new DrizzleLearnerRepository(mode === 'replay' ? base + '.db' : ':memory:');
  const db = repo.getRawDb();
  try {
    if (mode === 'replay') {
      const cases = JSON.parse(await Bun.file(base + '.json').text()) as { input: unknown; result: unknown }[];
      for (const c of cases) {
        const input = ObjectiveAnswerInputSchema.parse(c.input);
        const saved = await repo.submitObjectiveAnswer(userId, { ...input, timeSpentMs: 9999 });
        assert(saved.ok);
        assert.deepEqual(saved.value, c.result);
      }
      continue;
    }
    assert((await repo.updateLearnerProfile(userId, { targetLanguage: language })).ok);
    const prefix = language === 'ja' ? 'jp' : language;
    const rows = [
      { id:'choice', type:'CHOICE', correctAnswer:'went', options:['go','went'] },
      { id:'key', type:'MULTIPLE_CHOICE', correctAnswer:'second', options:[{ key:'first', text:'Red' },{ key:'second', text:'Blue' }] },
      { id:'fill', type:'FILL_BLANK', correctAnswer:'am', acceptableVariants:['feel'], userId:'default_user' },
      { id:'order', type:'SENTENCE_REORDER', correctAnswer:'I had had lunch.' },
      { id:'listen', type:'LISTENING_DICTATION', correctAnswer:'morning', acceptableVariants:['today'] },
      { id:'foreign', type:'FILL_IN_BLANK', correctAnswer:'x', userId:'other' },
      { id:'essay', type:'TRANSLATION', correctAnswer:'x' },
    ];
    for (const row of rows) {
      const skill = row.id === 'listen' ? 'listening' : 'grammar';
      const saved = await repo.saveQuestion({ userId, language, ...row, prompt:'Prompt', content:row.id + ' content',
        explanation:row.id + ' feedback', testedSkillId:prefix + '.' + skill + '.sample', difficulty:2 });
      assert(saved.ok);
    }
    await Bun.write(base + '.db', db.serialize());
    const cases = [];
    for (const [questionId, userAnswer] of [['choice','A'],['choice','B'],['choice','went'],['key','second'],
      ['key','Blue'],['key','blue'],['fill',' ＦＥＥＬ '],['order','I  had had lunch.'],['listen','today'],
      ['listen','MORNING'],['listen','not today']] as const) {
      const ms: number = start + cases.length * 1000;
      setSystemTime(new Date(ms));
      const input = ObjectiveAnswerInputSchema.parse({ submissionId:'one-' + cases.length, language, questionId, userAnswer, timeSpentMs:123 });
      const result = await repo.submitObjectiveAnswer(userId, input);
      if (!result.ok) throw result.error;
      cases.push({input, ms, result:result.value});
    }
    await Bun.write(base + '.json', JSON.stringify(cases));
    await Bun.write(base + '-after.db', db.serialize());
  } finally { db.close(); }
}
