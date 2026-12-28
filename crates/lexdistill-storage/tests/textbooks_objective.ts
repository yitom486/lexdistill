import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { gradeTextbookObjective } from '../../../apps/gateway/src/modules/practice/application/textbook-grading.ts';
import { TextbookASTSchema } from '../../../packages/document-model/src/textbook.ts';
import type { ExerciseAnswer } from '../../../packages/protocol/src/schemas/textbook-practice.ts';

const [path, dest, verify] = process.argv.slice(2);
assert(path && dest);
const user = 'student_web_01';
function checkCounters(repository: DrizzleLearnerRepository) {
  const db = repository.getRawDb();
  // Textbook grades are evidence, separate from the daily task counter.
  assert.equal(db.query('SELECT id FROM quiz_attempts WHERE user_id=?').all(user).length, 6);
  assert.deepEqual(db.query('SELECT quizzes_count FROM study_activity_logs WHERE user_id=?').all(user), []);
}
if (verify) {
  const repo = new DrizzleLearnerRepository(path);
  const results = await Bun.file(verify).json();
  for (const result of results) {
    const read = await repo.getTextbookAttempt(user,result.id);
    if (!read.ok) throw read.error;
    assert.deepEqual(read.value,result);
  }
  checkCounters(repo);
  repo.getRawDb().close();
  process.exit(0);
}
assert(!await Bun.file(path).exists() && !await Bun.file(dest).exists());
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const documentId = 'practice', chapterId = 'lesson';
const scope = {userId:user,documentId,chapterId};
assert((await repo.updateLearnerProfile(user,{targetLanguage:'en',studyGoal:'IELTS',examTargetScore:7})).ok);
assert((await repo.seedTextbookTocSkeleton({userId:user,documentId,title:'Practice book',language:'en',
  entries:[{id:chapterId,title:'Walking home',level:'lesson',startPage:1}]})).ok);
const saved = await repo.writeTextbookContent(scope,'exercises',{items:[
  {type:'CHOICE',prompt:'Pick a waterway',options:['river','tree'],answer:'river',explanation:'Water flows in a river.'},
  {type:'MULTI_CHOICE',prompt:'Pick two animals',options:['dog','cat','tree'],answer:['cat','dog']},
  {type:'ORDERING',prompt:'Reorder the words',options:['go','we','go'],answer:['we','go','go']},
  {type:'MATCHING',prompt:'Match the words',left:['river','lake'],right:['water','land'],
    answer:[{left:'river',right:'water'},{left:'lake',right:'water'}]},
  {type:'FILL_BLANK',prompt:'Complete 2, 3 and 4',answer:['old','old','old']},
  {type:'FILL_BLANK',prompt:'Pending key',answer:'unverified'},
  {type:'TRANSLATION',prompt:'Translate',gradingNotes:'meaning'},
].map(item=>({...item,difficultyTier:2,difficultyReason:'Meaning'}))});
if (!saved.ok) throw saved.error;
assert((await repo.writeTextbookContent(scope,'grammar',{items:[{title:'Nouns',explanation:'Name things.'}]})).ok);
const key={page:8,endPage:9,lesson:'Walking home',group:'A',fingerprint:'a'.repeat(64),runtime:'test',model:'fixture',
  confirmedAt:'2026-12-01T00:00:00.000Z',slots:[{number:2,answers:['is','was']},{number:3,answers:['are']},{number:4,answers:['am']}]};
db.run("UPDATE documents SET source_fingerprint=? WHERE id=?", [key.fingerprint,documentId]);
db.run("UPDATE textbook_exercise_items SET printed_key_json=? WHERE prompt='Complete 2, 3 and 4'",[JSON.stringify(key)]);
const book = await repo.getDocumentById(documentId);
assert(book.ok && book.value?.astJson);
const exercises = TextbookASTSchema.parse(JSON.parse(book.value.astJson)).lessons[0]!.learningContent!.exercises;
await Bun.write(path,db.serialize());
async function submit(index:number,answer:ExerciseAnswer,previousAttemptId?:string) {
  const exercise=exercises[index]!;
  const input={requestId:crypto.randomUUID(), chapterId, language:'en', exercise, answer, timeSpentMs:2300,
    ...(previousAttemptId ? {previousAttemptId} : {})};
  const prepared = await repo.prepareTextbookAttempt(user,{...input,documentId,exerciseId:exercise.id});
  if (!prepared.ok) throw prepared.error;
  const grade=gradeTextbookObjective(prepared.value.snapshot,answer);
  const result=await repo.settleTextbookGrade(user,prepared.value.id,undefined,grade);
  if (!result.ok) throw result.error;
  // Wall clocks are intentionally independent.
  const {submittedAt,gradedAt,...expected}=result.value;
  return {request:{kind:'submitExercise',documentId,input},expected};
}
const first=await submit(0,['tree']);
const cases=[first,await submit(0,['river'],first.expected.id),await submit(1,['dog','cat']),
  await submit(2,['go','we','go']),await submit(3,[{left:'lake',right:'water'},{left:'river',right:'water'}]),
  await submit(4,['was','were','am'])];
assert.deepEqual(cases.map(c=>c.expected.grading?.score),[0,100,100,0,100,67]);
checkCounters(repo);
await Bun.write(dest,JSON.stringify({cases,exercises}));
db.close();
