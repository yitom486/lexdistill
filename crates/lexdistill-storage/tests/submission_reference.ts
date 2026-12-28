import assert from 'node:assert/strict';
import type { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import type { AnswerAssessment, AssessmentSyllabus, TargetLanguageCode } from '../../../packages/protocol/src/index.ts';

export async function submissions(repo: DrizzleLearnerRepository, user: string, dest: string) {
  const db = repo.getRawDb();
  assert((await repo.updateLearnerProfile(user, { targetLanguage: 'en', studyGoal: 'IELTS',
    examTargetScore: 7, dailyGoalQuizzes: 2, dailyGoalCards: 1 })).ok);
  assert((await repo.recordDailyActivity(user, { cards: 1 })).ok);
  const cases: {language: TargetLanguageCode; id: string; input: AnswerAssessment}[] = [];
  for (const [language, skillId, key, response] of [
    ['en','en.test','lives','\uFEFFＬＩＶＥＳ '], ['ja','jp.test','猫','猫'], ['ko','ko.test','색','빛'],
  ] as const) {
    const api = repo.assessment(user, language);
    const file = { label:'Unit', rights:'original' as const, url:null, format:'json' as const, text: JSON.stringify([
      {id:'pick',language,skillId,type:'choice',prompt:'Pick A',options:['First','Second'],answer:'A',explanation:'First.'},
      {id:'fill',language,skillId,type:'fill',prompt:'Fill ___',answers:['other',key],explanation:'Variant.'},
    ]) };
    assert.equal(api.commit(file,api.preview(file).token).created,2);
    const syllabus: AssessmentSyllabus = {language,title:'Test',source:'Unit',version:'1',materials:'any',rows:[
      {skillId,type:'choice',level:null,count:1,points:3},{skillId,type:'fill',level:null,count:1,points:7},
    ]};
    const paper = api.open({requestId:'weighted', mode:'exam',syllabus,coverageToken:api.coverage(syllabus).token});
    await api.answer(paper.id,{revision:0,answers:['B',''],assistance:'assisted'},'draft');
    cases.push({language,id:paper.id,input:{revision:1,answers:['B',response],assistance:'assisted'}});
  }
  const check = repo.assessment(user,'en').open({requestId:'check',mode:'check'});
  cases.push({language:'en',id:check.id,input:{revision:0,answers:['A','B','C'],assistance:'declared-solo'}});
  // Snapshot before any submission. Both implementations get identical paper ids and drafts.
  db.run('VACUUM INTO ?', [dest+'.before']);
  const expected = [];
  for (const {language,id,input} of cases) {
    const paper = await repo.assessment(user,language).answer(id,input,'submit');
    assert(paper.status === 'submitted');
    expected.push({paper,input,ms:Date.parse(paper.submittedAt)});
  }
  await Bun.write(dest,JSON.stringify({expected}));
}
