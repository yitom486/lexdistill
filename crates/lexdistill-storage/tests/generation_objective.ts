import assert from 'node:assert/strict';
import { setSystemTime } from 'bun:test';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { GenerationTaskService } from '../../../apps/gateway/src/modules/question-generation/service.ts';
import { SqliteQuestionGenerationRepository } from '../../../packages/storage-sqlite/src/adapters/practice/question-generation-repository.ts';
import type { BankAnswerSubmit, BankObjectiveAnswerResult, BankQuestionDraft, GenerationConfig } from '../../../packages/protocol/src/schemas/question-generation.ts';

const [dir] = process.argv.slice(2);
assert(dir);
const userId = 'student_web_01';
const now = Date.parse('2026-12-26T11:20:00.000Z');
for (const language of ['en', 'ja', 'ko'] as const) {
  setSystemTime(new Date(now));
  const start = dir+'/'+language;
  assert(!await Bun.file(start+'.db').exists());
  const repo = new DrizzleLearnerRepository(':memory:');
  const db = repo.getRawDb();
  assert((await repo.updateLearnerProfile(userId, { targetLanguage:language })).ok);
  const bank = new SqliteQuestionGenerationRepository(db);
  const service = new GenerationTaskService({ repository:bank });
  const config: GenerationConfig = {
    language, targetLevel:language === 'en' ? 'B1' : language === 'ja' ? 'N3' : 'TOPIK_2',
    modelId:'fixture', promptVersion:'v1', maxQuestions:4, categoryLimits:{GRAMMAR:3,VOCABULARY:1},
    allowedAnswerTypes:['MULTIPLE_CHOICE','FILL_BLANK','REORDER','SHORT_ANSWER'],
    maxDifficultyTier:3, maxPapers:2, maxPaperItems:4, textbookScopes:[], maxAudio:0, maxAudioAttempts:0,
  };
  const taskId = 'saved-'+language;
  const binding = service.createTask({userId,taskId,sessionId:'s',turnId:'t',config});
  function item(prompt:string, answer:BankQuestionDraft['answer']): BankQuestionDraft {
    const vocab = answer.type === 'MULTIPLE_CHOICE';
    return {category:vocab?'VOCABULARY':'GRAMMAR',prompt,targetLevel:config.targetLevel,
      difficultyTier:2,difficultyReason:'fixture',skillIds:[language+(vocab?'.vocab.test':'.grammar.test')],
      explanation:'Explanation for '+prompt,citations:[],answer};
  }
  const {questionIds} = bank.submit(binding,{requestKey:'add',questions:[
    item('Choose the word.', {type:'MULTIPLE_CHOICE',options:[{key:'one',text:'Blue'},{key:'two',text:'Green'}],correctKey:'one'}),
    item('Fill in the blank.', {type:'FILL_BLANK',acceptedAnswers:['am','be']}),
    item('Build the sentence.', {type:'REORDER',chunks:['a student.','I','am'],correctOrder:[1,2,0]}),
    item('Why?', {type:'SHORT_ANSWER',referenceAnswer:'Because',rubric:'Give a reason'}),
  ]});
  const {paperId} = bank.assemble(binding,{title:'客观练习',questionIds,requestKey:'paper'});
  const other = bank.assemble(binding,{title:'同题另一卷',questionIds,requestKey:'again'});
  bank.finishTask(binding,'COMPLETED');
  await Bun.write(start+'.db', db.serialize());
  const cases: Array<{input:BankAnswerSubmit;ms:number;result:BankObjectiveAnswerResult}> = [];
  for (const [index, userAnswer] of [[0,'two'],[0,'one'],[0,'Blue'],[0,'blue'],[1,' ＢＥ '],[1,'be'],
    [1,'bad'],[2,' I  am   a student. '],[2,'I AM a student.'],[2,'a student. am I']] as const) {
    const ms = now+1000*cases.length;
    setSystemTime(new Date(ms));
    const input = {taskId,paperId,questionId:questionIds[index]!,submissionId:language+'-'+cases.length,userAnswer,timeSpentMs:321};
    const saved = await repo.submitBankObjectiveAnswer(userId,input);
    if (!saved.ok) throw saved.error;
    cases.push({input,ms,result:saved.value});
  }
  assert.equal(cases[4]!.result.isCorrect,language==='en');
  assert.equal(cases[3]!.result.isCorrect,false);
  assert.equal(cases[7]!.result.isCorrect,true);
  await Bun.write(start+'.json',JSON.stringify({cases,questionIds,other:other.paperId}));
  await Bun.write(start+'-after.db',db.serialize());
  db.close();
}
