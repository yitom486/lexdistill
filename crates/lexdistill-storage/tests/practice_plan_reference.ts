import { PracticeBlockKindSchema, GradingModeSchema } from '../../../packages/protocol/src/schemas/practice-plan.ts';
import { validateBlockSpec } from '../../../packages/learning/src/practice/practice-plan.ts';
import { gradeObjectiveAnswer } from '../../../packages/learning/src/practice/objective-grading.ts';
import { recordSkillAttempt } from '../../../packages/learner-core/src/profile.ts';
import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { buildLocalRunSummary } from '../../../packages/learning/src/practice/run-summary.ts';

const [path, dest] = process.argv.slice(2);
assert(path && dest);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
async function assemble(runId: string) {
  const collected = await repo.collectPracticeQuestions({
    userId: user, title: 'Writing', planRunId: runId, blockId: 'b', gradingMode: 'AI_BATCH',
    questions: [{ id:'q', type:'TRANSLATION', prompt:'翻译练习', content:'早上好', testedSkillId:'general',
      correctAnswer:'Good morning', explanation:'Greeting', difficultyTier:3 }],
  });
  assert(collected.ok);
}
if (process.argv[4] === 'completed') {
  const expected = await Bun.file(dest).json();
  const done = await repo.finalizePracticePlanRun(user, 'ordinary');
  assert(done.ok && done.value.status === 'COMPLETED');
  const attempts = await repo.listPracticeItemAttempts('ordinary');
  assert(attempts.ok && attempts.value.length === expected.objective.length);
  const metrics = await repo.getProfileSnapshot(user, 'en');
  assert(metrics.ok);
  const actual = metrics.value.allMetrics.find(m => m.id === 'en.grammar.past');
  assert(actual);
  assert.deepEqual({...actual,lastPracticedAt:null},{...expected.metric,lastPracticedAt:null});
  const mistakes = await repo.getMistakes(user,{language:'en'});
  assert(mistakes.ok && mistakes.value.filter(m=>m.question.testedSkillId==='en.grammar.past').length===2);
  assert.equal(db.query<{n:number},[]>("SELECT count(*) n FROM quiz_attempts q JOIN practice_item_attempts a ON a.id=q.source_attempt_id WHERE a.run_id='ordinary' AND a.user_answer=q.user_answer AND q.time_spent_ms=123").get()?.n,expected.objective.length);
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'read-items') {
  const items = await repo.getPracticeRunItems(user, 'prun_local');
  assert(items.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(items.value)), await Bun.file(dest).json());
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'assemble') {
  const run = await repo.getPracticePlanRun(user, 'prun_write');
  assert(run.ok && run.value);
  assert.deepEqual(JSON.parse(JSON.stringify(run.value)), await Bun.file(dest).json());
  await assemble(run.value.id);
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'submit') {
  const attempts = await repo.listPracticeItemAttempts('prun_write');
  assert(attempts.ok && attempts.value.length === 1);
  assert.deepEqual(JSON.parse(JSON.stringify(attempts.value[0])), await Bun.file(dest).json());
  const attempt = attempts.value[0]!;
  const submitted = await repo.submitPracticeItem(user,attempt.runId,attempt.itemId,'final');
  assert(submitted.ok && submitted.value.id === attempt.id);
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'verify') {
  const reopened = await repo.listPracticePlanTemplates(user, { language: 'en', includeDisabled: true });
  assert(reopened.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.value)), await Bun.file(dest).json());
  const run = await repo.getPracticePlanRun(user, 'done');
  assert(run.ok && run.value?.templateRevision === 1 && run.value.blocks[0]?.count === 4);
  db.close();
  process.exit(0);
}
const now = '2026-12-12T12:00:00.000Z';
assert((await repo.updateLearnerProfile(user, { targetLanguage: 'en' })).ok);
const blocks = (count: number) => JSON.stringify([{ id: 'b', kind: 'QUIZ', count, gradingMode: 'AUTO_IMMEDIATE' }]);
const expected: Record<string, unknown> = {};
for (const [id, owner, lang] of [['done',user,'en'],['live',user,'en'],['foreign','other','en'],['jp',user,'ja']] as const) {
  const done = id === 'done';
  const date = done ? now : '2026-12-13T10:00:00.000Z';
  db.run('INSERT INTO practice_plan_templates VALUES (?,?,?,?,?,?,?,?,?,?)',
    [id,owner,lang,'Plan '+id,Number(!done),2,blocks(8),done?'bad':'{"kind":"weekly","weekdays":[0,3]}',date,date]);
  db.run('INSERT INTO practice_plan_runs VALUES (?,?,?,?,?,?,?,?,?,?)',
    [id,owner,lang,done?id:null,done?1:null,blocks(4),done?'COMPLETED':'IN_PROGRESS',date,done?date:null,date]);
}
for (const [col,block,mode] of [['z','b','AI_BATCH'],['a',null,null]] as const) {
  db.run("INSERT INTO practice_collections(id,user_id,language,title,plan_run_id,block_id,grading_mode,created_at) VALUES (?,?,'en','test','done',?,?,?)",[col,user,block,mode,now]);
  for (const n of [1,0]) {
    const id = col+n;
    const q = {id,type:'FILL_IN_BLANK',prompt:'Question '+id,content:'Fill in the blank',correctAnswer:'secret',explanation:'why',testedSkillId:'general',difficultyTier:3};
    db.run("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,sort_order,collected_at) VALUES (?,?,'en',?,?,?,?)",[id,user,col,JSON.stringify(q),n,now]);
  }
}
for (const [item,version,status,grade] of [
  ['z0',1,'GRADED',{score:100,isCorrect:true,issues:['old']}],['z0',2,'DRAFT',null],
  ['z1',1,'SUBMITTED',null],['a0',1,'GRADED',{score:99.5,isCorrect:true,issues:['x','y','z',42]}],
  ['a1',1,'GRADED',{score:10,isCorrect:false,issues:['y','w']}],
] as const) {
  db.run("INSERT INTO practice_item_attempts(id,run_id,block_id,item_id,status,user_answer,grading_result_json,time_spent_ms,attempt_no) VALUES (?,'done','',?,?,'answer',?,0,?)",
    [item+version,item,status,grade && JSON.stringify(grade),version]);
}
for (const language of ['en','ja','ko'] as const) {
  const list = await repo.listPracticePlanTemplates(user,{language,includeDisabled:true});
  assert(list.ok);
  expected[language] = list.value;
}
for (const id of ['done','live','jp']) {
  const run = await repo.getPracticePlanRun(user,id);
  const attempts = await repo.listPracticeItemAttempts(id);
  const items = await repo.getPracticeRunItems(user,id);
  assert(run.ok && run.value && attempts.ok && items.ok);
  expected[id] = {
    progress:{run:run.value,attempts:attempts.value}, items:items.value,
    summary:buildLocalRunSummary(run.value,attempts.value,new Date(1800000000000).toISOString()),
  };
}
for (const [name, includeDisabled] of [['active',false],['all',true]] as const) {
  const templates = await repo.listPracticePlanTemplates(user,{includeDisabled});
  assert(templates.ok);
  expected[name] = templates.value;
}
const foreign = await repo.getPracticePlanTemplate('other','foreign');
assert(foreign.ok && foreign.value);
expected['foreignTemplate'] = foreign.value;
const invalidBlocks = [];
for (const kind of PracticeBlockKindSchema.options) {
  for (const gradingMode of GradingModeSchema.options) {
    for (const extra of [{}, { count: 21 }, { vocabularySource: 'DUE_CARDS' }, { translationDirection: { sourceLanguage:'en', targetLanguage:'zh' } }] as const) {
      const block = { id:'test', kind, gradingMode, count: 5, ...extra };
      if (!validateBlockSpec(block).ok) invalidBlocks.push(block);
    }
  }
}
expected['invalidBlocks'] = invalidBlocks;
let metric: Parameters<typeof recordSkillAttempt>[0] = {id:'en.grammar.past', name:'en.grammar.past',
  dimension:'GRAMMAR',proficiency:0,totalAttempts:0,correctAttempts:0,consecutiveErrors:0,status:'NORMAL'};
expected['objective'] = [
  ['MULTIPLE_CHOICE','went','Ｂ'], ['MULTIPLE_CHOICE','B','went'],
  ['FILL_IN_BLANK','went',' ＤＩＤ   go '], ['SENTENCE_REORDER','I went',' i   WENT '],
  ['LISTENING_DICTATION','went','ＷＥＮＴ'], ['MULTIPLE_CHOICE','B','A'], ['FILL_IN_BLANK','went','go'],
].map(([type,correctAnswer,answer], i) => {
  assert(type && correctAnswer && answer);
  const question = {id:'obj_'+i,type,prompt:'Past tense',content:'I ___ yesterday.',correctAnswer,explanation:'Past',
    testedSkillId:metric.id,difficultyTier:2,options:['go','went'],acceptableVariants:['did go'],
    ...(type==='LISTENING_DICTATION' && {dictation:{fullJapanese:'I went yesterday.'}})};
  const grade = gradeObjectiveAnswer({...question,language:'en'},answer);
  assert(grade.authoritative);
  metric=recordSkillAttempt(metric,grade.isCorrect);
  return {question,answer,correct:grade.isCorrect};
});
expected['metric']=metric;
if (process.argv[4] === 'desktop') {
  const started = await repo.startPracticePlanRun(user, { language: 'en',
    blocks: [{ id: 'b', kind: 'TRANSLATION', count: 1, gradingMode: 'AI_BATCH' }] });
  assert(started.ok);
  await assemble(started.value.id);
}
await Bun.write(dest, JSON.stringify(expected));
db.close();
