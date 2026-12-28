import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { ReadingPassageSetSchema, listNewsTopics } from '../../../packages/protocol/src/index.ts';
import { listPresets } from '../../../apps/gateway/src/modules/question-generation/presets.ts';

const [path, dest, mode] = process.argv.slice(2);
assert(path && dest);
const user = 'student_web_01';
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const list = async () => {
  const result = await repo.listReadingSets(user);
  if (!result.ok) throw result.error;
  return ReadingPassageSetSchema.array().parse(result.value);
};
if (mode === 'reopen') {
  const sets = await list();
  const saved = sets.find(s => s.id === 'sample-JA');
  assert.equal(saved?.lastAttempt?.round, 2);
  assert.equal(saved?.review?.result?.correct, true);
  assert.equal(saved?.review?.round, 1);
  assert.equal(repo.practiceHistory(user, 'ja').entries.filter(e => e.source === 'review').length, 1);
  db.close();
  process.exit(0);
}
assert((await repo.updateLearnerProfile(user, {targetLanguage:'en',studyGoal:'IELTS'})).ok);
const questions = ['A','B','C'].map((correctAnswer, i) => ({
  id:'q'+i, prompt:'Which option '+i+'?', explanation:'Because '+correctAnswer,
  options:['A','B','C'].map(key => ({key, text:'Option '+key})), correctAnswer,
  ...(i === 2 && {focus:'evidence' as const}),
}));
for (const language of ['JA','EN','KO'] as const) {
  const set = {
    id:'sample-'+language, origin:'news' as const, language, title:'Article '+language, topic:'world',
    body:'Sample text', questions, difficulty:2, publisher:'Example', sourceUrl:'https://example.org',
    sourceKind:'full_text' as const, sourceLabel:'RSS', fetchStatus:'ok' as const,
  };
  assert((await repo.saveReadingSet(user,set)).ok);
  for (const owner of ['other','default_user']) {
    assert((await repo.saveReadingSet(owner,{...set,id:owner+language})).ok);
  }
}
const initial = await list();
const ms = Date.now();
db.run('VACUUM INTO ?', [path+'.before']);
const cases = [];
for (const language of ['JA','EN','KO'] as const) {
  const setId = 'sample-'+language;
  for (const [i,answers] of [['A','A','A'],['A','B','C']].entries()) {
    const input = { setId, round:i+1, answers };
    const result = await repo.recordReadingPractice(user,input);
    if (!result.ok) throw result.error;
    cases.push({language,input,receipt:result.value});
  }
}
const final = await list();
await Bun.write(dest,JSON.stringify({initial,ms,cases,final,topics:listNewsTopics(),presets:listPresets()}));
db.close();
