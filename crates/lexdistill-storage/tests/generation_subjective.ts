import assert from 'node:assert/strict';
import { setSystemTime } from 'bun:test';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { GenerationTaskService } from '../../../apps/gateway/src/modules/question-generation/service.ts';
import { SqliteQuestionGenerationRepository } from '../../../packages/storage-sqlite/src/adapters/practice/question-generation-repository.ts';
import type { BankAnswerSubmit, BankSubjectiveAnswerResult, BankQuestionDraft, GenerationConfig } from '../../../packages/protocol/src/schemas/question-generation.ts';

const [dir, action] = process.argv.slice(2);
assert(dir);
const user = 'student_web_01';
const now = Date.parse('2026-12-26T11:20:00.000Z');
for (const language of ['en', 'ja', 'ko'] as const) {
  const start: string = dir+'/'+language;
  const taskId = 'written-'+language;
  setSystemTime(new Date(now));
  if (action === 'grade') {
    // Use the actual Gateway persistence path with controlled outcomes, without calling a model.
    const path = start+'-rust.db';
    assert(await Bun.file(path).exists());
    const repo = new DrizzleLearnerRepository(path);
    const bank = new SqliteQuestionGenerationRepository(repo.getRawDb());
    for (const index of [1,2]) {
      const submissionId = language+'-'+index;
      const row = bank.getBankSubmission(user,submissionId);
      assert(row && row.status === 'SUBMITTED' && row.taskId === taskId);
      const grade = {score:65,maxScore:100 as const,feedback:'Review the tense',suggestions:['Try again']};
      const saved = await repo.settleBankSubjectiveGrade(user,{taskId,paperId:row.paperId,submissionId},
        index===1 ? {grade,model:'fixture',adapter:'test'} : {error:'E_TEST',grade});
      if (!saved.ok) throw saved.error;
      assert.equal(saved.value.status,index===1 ? 'GRADED' : 'GRADING_FAILED');
    }
    repo.getRawDb().close();
    continue;
  }
  assert(!await Bun.file(start+'.db').exists());
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  assert((await repo.updateLearnerProfile(user,{targetLanguage:language})).ok);
  const bank = new SqliteQuestionGenerationRepository(db);
  const service = new GenerationTaskService({repository:bank});
  const config: GenerationConfig = {
    language, targetLevel: language==='en' ? 'B1' : language==='ja' ? 'N3' : 'TOPIK_2',
    modelId:'fixture',promptVersion:'v1',maxQuestions:4,categoryLimits:{GRAMMAR:3,WRITING:1},
    allowedAnswerTypes:['SHORT_ANSWER','TRANSLATION','WRITING','FILL_BLANK'],
    maxDifficultyTier:3,maxPapers:2,maxPaperItems:4,textbookScopes:[],maxAudio:0,maxAudioAttempts:0,
  };
  const binding = service.createTask({userId:user,taskId,sessionId:'s',turnId:'t',config});
  function item(prompt:string, answer:BankQuestionDraft['answer']): BankQuestionDraft {
    return {category:answer.type==='WRITING'?'WRITING':'GRAMMAR',prompt,targetLevel:config.targetLevel,
      difficultyTier:2,difficultyReason:'fixture',skillIds:[language+'.grammar.test'],
      explanation:'Explanation for '+prompt,citations:[],answer};
  }
  const {questionIds} = bank.submit(binding,{requestKey:'add',questions:[
    item('Why?',{type:'SHORT_ANSWER',referenceAnswer:'It rains',rubric:'Give a reason'}),
    item('Translate rain.',{type:'TRANSLATION',targetLanguage:'zh',referenceAnswer:'雨',rubric:'Translate the noun'}),
    item('Write about rain.',{type:'WRITING',sampleAnswer:'I like rain.',rubric:'Use a sentence',minWords:2,maxWords:50}),
    item('It ___ today.',{type:'FILL_BLANK',acceptedAnswers:['rains']}),
  ]});
  const {paperId} = bank.assemble(binding,{title:'主观练习',questionIds,requestKey:'paper'});
  const other = bank.assemble(binding,{title:'另一卷',questionIds:questionIds.slice(0,3),requestKey:'again'});
  bank.finishTask(binding,'COMPLETED');
  await Bun.write(start+'.db',db.serialize());
  const cases: Array<{input:BankAnswerSubmit;ms:number;result:BankSubjectiveAnswerResult}> = [];
  for (const [index,userAnswer] of [[0,' Rain. '],[1,'雨'],[2,'I like rain.'],[2,'x'],[0,'Ｉｔ　 rains'],[0,' IT   RAINS ']] as const) {
    const ms = now+1000*cases.length;
    setSystemTime(new Date(ms));
    const input = {taskId,paperId,questionId:questionIds[index]!,submissionId:language+'-'+cases.length,userAnswer,timeSpentMs:300+cases.length};
    const saved = await repo.submitBankSubjectiveAnswer(user,input);
    if (!saved.ok) throw saved.error;
    assert.equal(saved.value.status,cases.length===4 || (cases.length===5 && language==='en') ? 'GRADED' : 'SUBMITTED');
    cases.push({input,ms,result:saved.value});
  }
  await Bun.write(start+'.json',JSON.stringify({cases,questionIds,other:other.paperId}));
  await Bun.write(start+'-after.db',db.serialize());
  db.close();
}
