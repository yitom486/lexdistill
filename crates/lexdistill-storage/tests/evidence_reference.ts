import { seedReviewChoice } from '../../../apps/gateway/src/__tests__/assessment-review-fixture.ts';
import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { fingerprintCanonical } from '../../../packages/storage-sqlite/src/canonical-fingerprint.ts';

const [path, dest] = process.argv.slice(2);
assert(path && dest);
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
const now = '2026-12-12T12:00:00.000Z';
const expected: Record<string, unknown> = {};
if (process.argv[4]?.startsWith('decision')) {
  const { decisions } = await import('./decision_reference.ts');
  await decisions(repo, user, dest, process.argv[4]);
  db.close();
  process.exit(0);
}
if (process.argv[4]?.startsWith('check-')) {
  const api = repo.assessment(user,'en');
  const mode = process.argv[4];
  if (mode === 'check-replay') {
    const {request, paper} = await Bun.file(dest).json();
    assert.deepEqual(api.open(request), paper);
    assert.equal(api.profile().openPaperId, paper.id);
  } else {
    const { readingChecks } = await import('../../../apps/gateway/src/modules/learning-progress/assessment/reading-checks.ts');
    const open = () => api.open({requestId:'check',mode:'check'});
    if (mode === 'check-seen') {
      db.exec('SAVEPOINT pick');
      const [first, second] = open().items;
      db.exec('ROLLBACK TO pick; RELEASE pick');
      assert(first?.passage && second?.passage);
      api.archive({label:'Archived',url:null,category:'Test',rights:'original',text:first.passage.toUpperCase()});
      const bank = {label:'Copy',url:null,rights:'original' as const,format:'json' as const,text:JSON.stringify([{
        language:'en',id:'copy',type:'choice',skillId:'en.reading.detail',passage:second.passage,
        prompt:'Different question?',options:['Yes','No'],answer:'A',explanation:'Example.',
      }])};
      api.commit(bank,api.preview(bank).token);
      assert.equal(api.profile().remaining,readingChecks.length-2);
    }
    const before = api.profile().remaining;
    db.exec('SAVEPOINT reference');
    const first = open();
    const origins = db.query('SELECT id,version_id,provenance_json FROM assessment_origins WHERE source_key=? ORDER BY id').all('bundled:reading-v1');
    await api.answer(first.id,{answers:['A','B','C'],revision:0,assistance:'declared-solo'},'submit');
    const next = api.open({requestId:'second',mode:'check'});
    db.exec('ROLLBACK TO reference; RELEASE reference');
    await Bun.write(dest,JSON.stringify({first,next,origins,before,now:Date.now()}));
  }
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'submission') {
  const { submissions } = await import('./submission_reference.ts');
  await submissions(repo,user,dest);
  db.close();
  process.exit(0);
}
if (process.argv[4]?.startsWith('question-import')) {
  const { reference } = await import('./question_import_reference.ts');
  await reference(repo, user, process.argv[4], dest);
  db.close();
  process.exit(0);
}
if (process.argv[4]?.startsWith('recommend')) {
  const { reference } = await import('./recommendations_reference.ts');
  await reference(repo, user, process.argv[4], dest);
  db.close();
  process.exit(0);
}
if (process.argv[4] === 'redeem') {
  const input = await Bun.file(dest).json();
  const api = repo.assessment(user,'en');
  assert.equal(api.open(input).count,2);
  assert.throws(() => api.open({...input,requestId:'stale'}));
  db.close();
  process.exit(0);
}
for (const goal of ['JLPT_N2','IELTS'] as const) {
  const language = goal === 'IELTS' ? 'en' : 'ja';
  assert((await repo.updateLearnerProfile(user,{targetLanguage:language,studyGoal:goal,examTargetScore:language==='en'?7:120})).ok);
  const items = repo.examBoard(user,goal).items;
  for (const [i,item] of items.entries()) {
    for (let round=1;round<=(i===0?2:1);round++) {
      const receipt = repo.submitExam(user,goal,{itemId:item.id,round,response:item.kind==='objective'
        ? {type:'choice',index:round===1?0:2}
        : {type:'reflection',text:'My answer',criterion:1,improvement:'Use examples'}});
      if (!i && round===1) expected[goal+'-1']=receipt;
    }
  }
  expected[goal]=repo.examBoard(user,goal);
}
for (const [id,owner] of [['story',user],['private','someone'],['hidden','default_user']] as const) {
  db.run("INSERT INTO documents(id,user_id,title,source_kind,language,content,created_at,updated_at) VALUES(?,?, 'Story','user_import','EN','text',?,?)",[id,owner,now,now]);
  const receipt = {setId:id,round:1,day:'2026-12-10',answers:['A','B'],score:1,proficiency:0.5};
  const review = {setId:id,round:1,day:receipt.day,index:0,selected:'A',question:{
    id:'test',prompt:'evidence',correctAnswer:'B',options:[],explanation:'why'},
    result:{answer:'B',correct:true,day:'2026-12-11'}};
  db.run("INSERT INTO reading_attempts VALUES(?,?,1,?,?)",[user,id,JSON.stringify(receipt),JSON.stringify(review)]);
}
for (const [id,lang,question,owner] of [
  ['one','en','quiz',user],['two','en','quiz',user],['three','ko','quiz',user],
  ['four','ja','quiz',user],['five','en','quiz','someone'],['six','en','bank',user],
] as const) {
  db.run("INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,time_spent_ms,tested_skill_id,created_at) VALUES(?,?,?,?,'a',1,1,20,'en.test',?)",
    [id,owner,lang,question,now]);
}
db.run("INSERT INTO generation_tasks(id,user_id,session_id,turn_id,config_json,status,expires_at,created_at) VALUES('task',?,'s','t','{}','ACTIVE',?,?)",[user,now,now]);
db.run("INSERT INTO bank_papers VALUES('paper','task',?,'test',?)",[user,now]);
db.run(`INSERT INTO bank_questions(id,user_id,language,category,answer_type,level_source,status,prompt,explanation,skill_ids_json,citations_json,fingerprint,created_at)
 VALUES('bank',?,'en','unit','FILL_BLANK','LEGACY_UNKNOWN','VALIDATED','test','explanation','["en.test"]','[]','fp',?)`,[user,now]);
db.run("INSERT INTO bank_paper_items VALUES('paper',0,'bank','{}')");
for (const status of ['SUBMITTED','GRADING_FAILED','GRADED']) {
  db.run(`INSERT INTO bank_submissions(user_id,submission_id,task_id,paper_id,question_id,answer_type,user_answer,status,created_at,updated_at,attempt_id,is_correct)
     VALUES(?,?,'task','paper','bank','FILL_BLANK','ok',?,?,?,?,?)`,[user,status,status,now,now,status==='GRADED'?'six':null,status==='GRADED'?1:null]);
}
const meta = {user_id:user,request_id:'essay',language:'en',skill_id:'en.writing',graded_at:now,model_id:'sample',rubric_version:'textbook-grade-v1'};
const gradeJson = JSON.stringify({questionId:'write',isCorrect:true,score:89,correctAnswer:'good',userSubmission:'private',explanation:'private',mistakeRecorded:false});
const hash = fingerprintCanonical({meta,fingerprint:'sample',gradeJson});
db.run("INSERT INTO writing_receipts VALUES(?,'essay','sample',?,1)",[user,gradeJson]);
db.run("INSERT INTO writing_grade_context VALUES(?,?,?,?,?,?,?,?)",[...Object.values(meta),hash]);

const assessment=repo.assessment(user,'en');
const file={label:'Archive',rights:'authorized' as const,url:null,format:'json' as const,
  text:JSON.stringify([{language:'en',id:'1',type:'fill',skillId:'en.grammar.present',prompt:'She ___ well.',answers:['sings'],explanation:'Third person.'}])};
assessment.commit(file,assessment.preview(file).token);
const origins=[assessment.library().items[0]!.origins[0]!.id];
for (let i=0;i<3;i++) {
  const exam=assessment.open({mode:'exam',requestId:'test'+i,origins});
  await assessment.answer(exam.id,{answers:['ＳＩＮＧＳ'],revision:0,assistance:'declared-solo'},i===2?'draft':'submit');
  const day='2026-12-0'+(1+i*2);
  db.run("UPDATE assessment_papers SET opened_at=?,submitted_at=CASE WHEN submitted_at IS NULL THEN NULL ELSE ? END WHERE id=?",[day+'T10:00:00.000Z',day+'T10:10:00.000Z',exam.id]);
}
const open=assessment.open({mode:'check',requestId:'reading'});
await assessment.answer(open.id,{answers:['C','C','A'],revision:0,assistance:'declared-solo'},'submit');
if (process.argv[4] === 'materials') {
  const article = { label:'City walk', rights:'original' as const, url:'https://example.org/walk', category:'Travel',
    text:'  A short walk by the river.\nWe reached the pier at eight.  ' };
  const second = { ...article, text:'The bridge reopened in May. Visitors can now walk across.' };
  assessment.archive(article);
  assessment.archive(second);
  assessment.archive(article);
  const ko = repo.assessment(user, 'ko');
  ko.archive({ ...article, url:null, text:'오늘은 비가 옵니다.\n\uFEFF  우리는\u0085집에 있어요.' });
  db.run('UPDATE reading_materials SET created_at=?',[now]);
  const archive = (scope: typeof assessment) => {
    const catalog = scope.archivedCatalog();
    return {catalog, details:catalog.items.map(i => scope.archivedMaterial(i.id))};
  };
  const choice = { language:'en', type:'choice', skillId:'en.reading.detail', options:['Seven','Eight'],
    answer:'A', explanation:'At seven.', level:'A1', passage:'The ferry leaves at seven.' };
  const bank = { ...file, label:'Travel', text:JSON.stringify([
    {...choice,id:'pier',prompt:'When does the ferry depart?'},
    {...choice,id:'same',prompt:'What time does it leave?'},
    {...choice,id:'train',prompt:'When does the train leave?',passage:'The train\uFEFFleaves at seven.',level:'B2'},
  ]) };
  assessment.commit(bank, assessment.preview(bank).token);
  seedReviewChoice(repo,user);
  const row = {skillId:choice.skillId, type:'choice' as const,level:null, count:1, points:2};
  const syllabus = {title:'阅读训练',language:'en' as const,version:'2',source:'Travel',materials:'unopened' as const,
    rows:[row,{...row,level:'B2',points:5}]};
  const plans = [syllabus, {...syllabus,rows:[{...row,count:3}]},
    ...(['unopened','any'] as const).map(materials=>({...syllabus, materials,
      rows:[{...row,type:'fill' as const,skillId:'en.grammar.present'}]}))];
  const previews = [
    {label:article.label,url:article.url,rights:article.rights,type:'choice' as const,text:article.text,additional:[second.text]},
    {label:'Story',url:null,rights:'open' as const,type:'fill' as const,text:second.text},
  ];
  const { readingChecks } = await import('../../../apps/gateway/src/modules/learning-progress/assessment/reading-checks.ts');
  expected.materials = {en:archive(assessment), ko:archive(ko),
    plans:plans.map(input=>({input,result:assessment.coverage(input)})),
    previews:previews.map(input=>({input,result:assessment.previewMaterial(input)})),
    blocked:[choice.passage,'THE FERRY   LEAVES AT SEVEN.',readingChecks[0]!.content.passage,
      'All lighthouse tours start at the red gate. No tour starts at the main entrance.']};
}
if (process.argv[4] === 'assessment') {
  const copy = { ...file, label: 'Second source' };
  assessment.commit(copy, assessment.preview(copy).token);
  const revised = { ...file, text: file.text.replace('She ___ well.', 'My friend ___ beautifully.').replace('["sings"]','["sings","sang"]').replace('Third person.', 'Two accepted forms.') };
  assessment.commit(revised, assessment.preview(revised).token);
  const syllabus = { language: 'en' as const, title: 'Grammar', version: '1', source: 'test',
    materials: 'any' as const, rows: [{ skillId: 'en.grammar.present', type: 'fill' as const, level: null, count: 1, points: 7 }] };
  const paper = assessment.open({mode:'exam',requestId:'graded',syllabus,coverageToken:assessment.coverage(syllabus).token});
  await assessment.answer(paper.id,{answers:['sings'],revision:0,assistance:'unknown'},'submit');
  const extra = { ...revised, label: 'Additional source' };
  assessment.commit(extra, assessment.preview(extra).token);
  const untouched = assessment.open({mode:'practice',requestId:'empty',origins:[assessment.library().items[0]!.origins[0]!.id]});
  assert.deepEqual(untouched.answers, ['']);
  assessment.change(paper.id,{requestId:'disputed',ordinal:0,versionId:paper.items[0]!.versionId,action:'dispute'});
  const versionId = seedReviewChoice(repo, user, 'category');
  const receipt = {requestId:'blind',modelId:'fixture',versionId,verdict:'disagree',answer:'B'};
  for (const [id,action,status] of [['prior','questions','failed'],['blind','questions','completed'],['old','coach','running']] as const) {
    db.run("INSERT INTO assessment_model_requests VALUES(?,'en',?,?,?,?,'local','fixture',NULL,?,?,?,?)",
      [user,id,action,'b'.repeat(64),versionId,status,'2000-01-01T00:00:00.000Z',status==='running'?null:now,id==='blind'?JSON.stringify(receipt):null]);
  }
  const list=assessment.list();
  expected.assess={library:assessment.library(),list,papers:list.map(p=>assessment.read(p.id)),pending:assessment.pending(),status:assessment.status('old')};
}
// Two spaced independent sets, a tied cutoff and a repeat after an assisted attempt.
if (process.argv[4] === 'stages') {
  const scope = repo.assessment(user,'ko');
  const bank = { ...file, label:'Practice', text:JSON.stringify(Array.from({length:7},(_,i)=>({
    language:'ko',id:'test'+i,type:'fill',skillId:'ko.vocab.common',prompt:'Word '+i,
    answers:['예'],explanation:'Test answer',
  }))) };
  scope.commit(bank,scope.preview(bank).token);
  const ids=scope.library().items.map(item=>item.origins[0]!.id);
  const take = async (n:number,day:number,from:number,to:number,answers:string[],assistance:'declared-solo'|'assisted'='declared-solo')=>{
    const paper=scope.open({mode:'exam',requestId:'set'+n,origins:ids.slice(from,to)});
    await scope.answer(paper.id,{answers,revision:0,assistance},'submit');
    const date='2026-10-'+String(day).padStart(2,'0');
    db.run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?',
      [date+'T01:00:00.000Z',date+'T01:10:00.000Z',paper.id]);
  };
  await take(1,1,0,3,['아니요','예','예']);
  await take(2,3,0,1,['예'],'assisted');
  await take(3,4,0,1,['예']);
  await take(4,6,0,1,['예']);
  await take(5,9,3,7,['예','예','예','아니요']);
  const stage=repo.practiceHistory(user,'ko').groups.find(g=>g.source==='assessment');
  assert.equal(stage?.stage?.state,'reproduced');
  assert.equal(stage?.stage?.recent.total,4);
  assert.equal(stage?.followUp?.corrected,1);
  assert.equal(stage?.transfer?.state,'met');
}
for (const lang of ['ja','en','ko'] as const) {
  expected[lang]=[0,10,20].map(offset=>repo.practiceHistory(user,lang,10,offset));
}
if (process.argv[4] === 'topics') {
  for (const language of ['en', 'ja', 'ko'] as const) {
    assert((await repo.getLearnerProfile(user, language)).ok);
    for (const [id, extras] of [['quiz', {}], ['passage', { reading: {} }], ['audio', { dictation: {} }]] as const) {
      db.run(`INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,correct_answer,explanation,
        tested_skill_id,difficulty,created_at,extras_json) VALUES(?,?,?,'MULTIPLE_CHOICE','unit','private','private','a','why','en.test',2,?,?)`,
        [id + language,user,language,now,JSON.stringify(extras)]);
      db.run(`INSERT INTO quiz_attempts(id,user_id,language,question_id,user_answer,is_correct,score,time_spent_ms,tested_skill_id,created_at)
        VALUES(?,?,?,?,'private',1,1,50,'en.test',?)`, [id + language,user,language,id + language,now]);
    }
  }
  expected.topics = Object.fromEntries((['en', 'ja', 'ko'] as const).map(lang => [lang, Object.fromEntries(repo.topicGroups(user,lang))]));
}
await Bun.write(dest,JSON.stringify(expected));
db.close();
