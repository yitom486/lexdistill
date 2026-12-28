import assert from 'node:assert/strict';
import { setSystemTime } from 'bun:test';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { GenerationTaskService } from '../../../apps/gateway/src/modules/question-generation/service.ts';
import { SqliteQuestionGenerationRepository } from '../../../packages/storage-sqlite/src/adapters/practice/question-generation-repository.ts';
import type { BankQuestionDraft, GenerationConfig } from '../../../packages/protocol/src/schemas/question-generation.ts';

const [path, result] = process.argv.slice(2);
assert(path && result && !await Bun.file(path).exists());
const user = 'student_web_01';
const now = Date.parse('2026-12-26T09:00:00.000Z');
setSystemTime(new Date(now));
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
assert((await repo.updateLearnerProfile(user, { targetLanguage: 'en' })).ok);
const repository = new SqliteQuestionGenerationRepository(db);
const service = new GenerationTaskService({ repository });
const categoryLimits = { VOCABULARY:1, GRAMMAR:1, READING:1, CLOZE:1, LISTENING:1, WRITING:1 };
const config: GenerationConfig = {
  language:'en', targetLevel:'B1', modelId:'test', promptVersion:'v1', maxQuestions:6, categoryLimits,
  allowedAnswerTypes:['MULTIPLE_CHOICE','FILL_BLANK','REORDER','SHORT_ANSWER','TRANSLATION','WRITING'],
  maxDifficultyTier:3, maxPapers:2, maxPaperItems:6, textbookScopes:[], maxAudio:1, maxAudioAttempts:2,
  audio:{providerId:'test',modelId:'test',maleVoice:'m',femaleVoice:'f',narratorVoice:'n',speed:1,timeoutMs:1000},
};
function create(taskId: string, language: GenerationConfig['language'], userId = user) {
  return service.createTask({ userId, taskId, sessionId:'session', turnId:'turn',
    config:{...config, language, targetLevel: language === 'en' ? 'B1' : language === 'ko' ? 'TOPIK_3' : 'N3'},
    ...(taskId === 'saved' ? { blueprint:{totalItems:6,categoryCounts:categoryLimits,listeningModes:{PASSAGE:1}},
      runLimits:{maxDurationMs:60000,maxModelRounds:15,maxRepairAttempts:2}, objective:'复习六种题型' } : {}),
  });
}
create('foreign','en','someone');
create('active','en');
create('expired','ja');
create('old','ko');
db.run("UPDATE generation_tasks SET limits_json=NULL WHERE id='old'");
db.run("UPDATE generation_tasks SET expires_at=? WHERE id='expired'",[new Date(now).toISOString()]);
repository.finishTask(create('cancelled','en'),'CANCELLED');
const binding = create('saved','en');
function item(category: BankQuestionDraft['category'], prompt:string, answer:BankQuestionDraft['answer'],
  material?:BankQuestionDraft['material']): BankQuestionDraft {
  return { category, prompt, targetLevel:'B1', difficultyTier:2, difficultyReason:'hidden reason', skillIds:['en.test'],
    explanation:'hidden explanation '+category, citations:[], answer, material };
}
const passage = {type:'READING' as const, title:'Weather', text:'The sun is shining.'};
const submitted = repository.submit(binding, { requestKey:'questions', questions:[
  item('VOCABULARY','Choose the opposite of cold.',{type:'MULTIPLE_CHOICE',
    options:[{key:'A',text:'hot'},{key:'B',text:'cool'}], correctKey:'A'}),
  item('CLOZE','The ___ is shining.',{type:'FILL_BLANK',acceptedAnswers:['sun']},passage),
  item('GRAMMAR','Put the sentence in order.',{type:'REORDER',chunks:['runs','She'],correctOrder:[1,0]}),
  item('READING','What is shining?',{type:'SHORT_ANSWER',referenceAnswer:'Sun',rubric:'hidden rubric'},passage),
  item('LISTENING','Translate the recording.',{type:'TRANSLATION',referenceAnswer:'你好',targetLanguage:'zh',rubric:'hidden rubric'},
    {type:'LISTENING',title:'Greetings',mode:'PASSAGE',turns:[{speaker:'NARRATOR',text:'hidden script'}]}),
  item('WRITING','Describe the sky.',{type:'WRITING',sampleAnswer:'Blue.',rubric:'hidden rubric',minWords:1,maxWords:100}),
]});
const material = submitted.materialIds[4]!;
const claim = repository.claimAudio(binding,material);
assert(claim.claimId);
const summary = repository.completeAudio(binding,material,claim.claimId,new Uint8Array([0,1,2,3,4,5]),'audio/L16;codec=pcm;rate=24000');
const questions = submitted.questionIds;
const {paperId} = repository.assemble(binding,{requestKey:'paper',title:'六种题型',questionIds:questions});
repository.finishTask(binding,'COMPLETED');
function answer(i:number, submissionId:string) {
  return repository.insertBankSubmission({userId:user,taskId:'saved',paperId,questionId:questions[i]!,
    submissionId,answerType:config.allowedAnswerTypes[i]!,userAnswer:'B',timeSpentMs:123});
}
for (const i of [0,1,2]) {
  const result = await repo.submitBankObjectiveAnswer(user, {
    taskId:'saved', paperId, questionId:questions[i]!, submissionId:'a'+i, timeSpentMs:123, userAnswer:'B',
  });
  assert(result.ok && result.value.persistedToDb && result.value.score === 0);
}
// Deliberately break one fact and simulate a pre-attempt_id submission.
db.run("UPDATE quiz_attempts SET user_answer='different' WHERE question_id=?", [questions[2]!]);
db.run("UPDATE bank_submissions SET attempt_id=NULL WHERE submission_id='a1'");
const writing = answer(5,'graded');
repository.settleBankSubmission(user,'graded',{status:'GRADED', isCorrect:true,score:0.85,model:'test',adapter:'fixture',
  grading:{score:85,maxScore:100,feedback:'Clear',suggestions:[]}});
db.run(`INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,time_spent_ms,tested_skill_id,created_at)
  VALUES (?,?,'en',?,'B',1,0.85,123,'en.test',?)`,[writing.attemptId,user,writing.questionId,new Date(now).toISOString()]);
answer(3,'pending');
answer(4,'failed');
repository.settleBankSubmission(user,'failed',{status:'GRADING_FAILED', gradingError:'请重试', grading:{feedback:'hidden feedback'}});
const repeat = create('repeat','en');
const repeatedPaper = repository.assemble(repeat, {requestKey:'reuse',title:'再次练习',questionIds:questions.slice(0,3)});
repository.finishTask(repeat,'COMPLETED');
const reused = service.readReviewPaper(user,'repeat',repeatedPaper.paperId);
assert.deepEqual(reused.items.map(q => q.reviewed), [true,true,false]);
const review = service.readReviewPaper(user,'saved',paperId);
assert.deepEqual(review.items.map(q => q.reviewed),[true,true,false,false,false,true]);
const attempt = service.readStudentPaper(user,'saved',paperId);
const submissions = service.listBankSubmissions(user,'saved',paperId);
assert(!JSON.stringify([attempt,submissions,review.items.slice(2,5)]).includes('hidden'));
await Bun.write(result, JSON.stringify({ now, paperId, attempt, review, reused, submissions,
  audio:{summary,bytes:Array.from(service.readAudio(user,'saved',material).bytes)},
  lists:(['en','ja','ko'] as const).map(lang => service.listUserTasks(user,lang)),
  tasks:['active','cancelled','saved','expired','old','repeat'].map(id => service.queryTask(user,id)) }));
await Bun.write(path, db.serialize());
db.close();
