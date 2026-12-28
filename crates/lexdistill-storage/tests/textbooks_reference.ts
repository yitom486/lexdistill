import { summarizeTextbookGrowth } from '../../../packages/learner-core/src/textbook-growth.ts';
import { TextbookGrowthResponseSchema } from '../../../packages/protocol/src/schemas/textbook-practice.ts';
import { TextbookInspectionResultSchema } from '../../../packages/protocol/src/schemas/textbook-inspection.ts';
import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { SqliteTelemetryStore } from '../../../apps/gateway/src/infrastructure/telemetry/telemetry-store.ts';
import { createImportMonitorRoutes } from '../../../apps/gateway/src/modules/library/http/import-monitor-routes.ts';

const [path, dest, actual] = process.argv.slice(2);
assert(path && dest);
if (actual && actual !== '--inspect') {
  const { readBooks, readChapter } = await import('../../../apps/web/src/platform/textbooks.ts');
  const data = await Bun.file(actual).json();
  const expected = await Bun.file(dest).json();
  assert.deepEqual(TextbookGrowthResponseSchema.parse(data.growth), expected.growth);
  assert.deepEqual(data.seen, expected.seen);
  const { readShelf, readSelectedLesson, readLessonStats } = await import('../../../apps/web/src/platform/textbook-shelf.ts');
  const books = readBooks(data.books);
  assert.deepEqual(JSON.parse(JSON.stringify(books.map(book => book.canonicalAst))), expected.books);
  for (const view of ['library', 'listening', 'preview']) {
    const shelf = readShelf(data.shelf[view]);
    assert.equal(shelf.length, books.length);
    for (const [i, entry] of shelf.entries()) {
      assert(entry.kind !== 'gateway');
      const book = books[i]!;
      for (const receipt of data.shelf.reads) {
        if (receipt.document.id !== entry.documentId) continue;
        const selected = readSelectedLesson(receipt, entry, receipt.nodeId);
        const entries = receipt.document.chapters?.[0]?.tocEntries;
        assert.deepEqual(selected.lessons, book.lessons.filter(lesson => lesson.id === receipt.nodeId)
          .map(lesson => entries ? { ...lesson, tocEntries:entries } : lesson));
        assert.equal(selected.canPractice, book.canPractice);
        assert.equal(selected.totalLessons, book.totalLessons);
        assert.throws(() => readSelectedLesson(receipt, entry, 'other'));
        assert.throws(() => readSelectedLesson({...receipt, document:{...receipt.document,owned:!entry.owned}}, entry, receipt.nodeId));
      }
      if (entry.documentId === 'book') {
        const receipt = data.shelf.reads[1];
        const stray = {...receipt.document.articles[0],chapterId:'first'};
        assert.throws(() => readSelectedLesson({...receipt,document:{...receipt.document,articles:[stray]}},entry,'second'));
        assert.throws(() => readSelectedLesson({...receipt,counts:{...receipt.counts,lines:0}},entry,'second'));
        assert.equal(readLessonStats(data.shelf.totals,entry).get('second')?.exercises, 2);
      }
      assert.deepEqual(entry.chapters.map(({id,title,matched}) => ({id,title,matched})), book.lessons.map(({ id, title, dialogues, learningContent }) => ({
        id, title, matched: view === 'listening' ? dialogues.length > 0 : view === 'preview' &&
          Object.values(learningContent ?? {}).some(value => Array.isArray(value) && value.length > 0),
      })));
      for (const key of ['id','documentId','language','title','shortTitle','publisher','totalLessons','level'] as const) {
        assert.equal(entry[key], book[key]);
      }
    }
  }
  for (const [documentId, nodeId] of [['book','second'], ['book','first'], ['legacy','child']] as const) {
    assert.deepEqual(JSON.parse(JSON.stringify(readChapter(data[nodeId], documentId, nodeId))), expected[nodeId]);
  }
  process.exit(0);
}
assert(path !== dest && !await Bun.file(path).exists() && !await Bun.file(dest).exists());
const repo = new DrizzleLearnerRepository(path);
const db = repo.getRawDb();
const user = 'student_web_01';
assert((await repo.updateLearnerProfile(user,{targetLanguage:'en',studyGoal:'IELTS',examTargetScore:7})).ok);
const insert = db.query(`INSERT INTO documents
  (id,user_id,title,source_kind,language,content,chapters_json,ast_json,created_at,updated_at)
  VALUES (?,?,?,?,'en','',?,?,'now',?)`);
const manifest = JSON.stringify([
  {id:'first',title:'First stop',order:1,startPage:1,endPage:3,status:'pending'},
  {id:'second',title:'River walk',order:2,startPage:4,endPage:null,status:'ready',kind:'section',
    tocEntries:[
      {id:'unit', level:'unit', title:'Walks', startPage:1},
      {id:'second', level:'section', title:'River walk', parentId:'unit', startPage:4, endPage:7},
      {id:'bridge', level:'section', title:'On the bridge', parentId:'second', startPage:6},
    ]},
]);
const legacy = JSON.stringify({id:'old',language:'EN',title:'Old book',shortTitle:'Old',level:'A1',
  lessons:['unit','child'].map((id,i)=>({id,title:id,lessonNumber:i+1,kind:i?'lesson':'unit',parentId:i?'unit':null,
    vocabularies:[],grammarPoints:[],dialogues:i?[{speaker:'',japanese:'Look here',chinese:'看这里'}]:[],exercises:[]}))});
insert.run('book', user, 'Walking home', 'user_import', manifest, legacy, '4');
insert.run('legacy', user, 'Old book', 'user_import', null, legacy, '2');
insert.run('shared', 'system', 'Shared', 'curriculum_textbook', manifest, null, '3');
insert.run('private', 'other', 'Secret', 'user_import', manifest, null, '5');
insert.run('news', user, 'News', 'news', null, '{"questions":[]}', '1');
insert.run('broken', user, 'Broken', 'user_import', null, '{', '0');
const scope = {userId:user,documentId:'book',chapterId:'second'};
for (const [kind, input] of [
  ['vocabulary',{items:[{word:'river',meaning:'河流',level:'N5',examples:[{text:'A river.'}]}]}],
  ['grammar',{items:[{title:'Past',explanation:'Action in the past'}]}],
  ['articles',{items:[{text:'A: Hello\nB: Hi',translation:'甲：你好\n乙：嗨'}]}],
  ['sentences',{items:[{text:'The river is calm.',translation:'河面平静。'}]}],
  ['exercises',{items:[{type:'FILL_BLANK',prompt:'The ___ is calm.',answer:'river',difficultyTier:1,difficultyReason:'Basic word'},
    {type:'CHOICE',prompt:'Pick a waterway',options:['river','tree'],answer:'river',difficultyTier:2,difficultyReason:'Meaning'}]}],
  ['material',{text:'Along the river'}],
] as const) {
  const saved = await repo.writeTextbookContent(scope,kind,input);
  if (!saved.ok) throw saved.error;
}
db.run("UPDATE documents SET source_fingerprint=?, updated_at='4' WHERE id='book'", ['a'.repeat(64)]);
assert((await repo.saveReadingPosition(user,'book',{lessonId:'second', page:4, viewMode:'text'})).ok);
assert((await repo.saveReadingPosition('other','book',{lessonId:'first'})).ok);
const annotate = db.query(`INSERT INTO annotations
  (id,document_id,user_id,kind,quote,note,start_offset,end_offset,page_number,created_by,flashcard_id,created_at)
  VALUES (?,?,?,?,?,?,2,9,?,?,?,?)`);
annotate.run('old','book',user,'legacy','Across the bridge',null,null,'legacy',null,'2026-12-10');
annotate.run('new','book',user,'VOCAB','river','河流 · 水域',4,'AGENT','linked-card','2026-12-12');
annotate.run('shared-mine','shared',user,'GRAMMAR','My public course note',null,1,'USER',null,'2026-12-14');
annotate.run('shared-other','shared','other','VOCAB','Private note',null,1,'USER',null,'2026-12-15');
annotate.run('other','book','other','KEY_POINT','Other reader',null,2,'USER',null,'2026-12-15');
// Use actual repository snapshots and settlement, without invoking a model.
const choice = db.query<{id:string},[]>("SELECT id FROM textbook_exercise_items WHERE type='CHOICE' AND document_id='book'").get();
assert(choice);
async function attempt(i: number, score: number | null, previous?: string, model?: string) {
  const result = await repo.prepareTextbookAttempt(user,{
    requestId:crypto.randomUUID(), documentId:'book',chapterId:'second',exerciseId:choice!.id,
    answer:[score === 100 ? 'river' : 'tree'], ...(previous ? {previousAttemptId:previous}:{}),
    ...(i === 1 ? {} : {timeSpentMs: i * 1200}),
  });
  if (!result.ok) throw result.error;
  const id = result.value.id;
  db.run("UPDATE practice_item_attempts SET submitted_at=? WHERE id=?", [new Date(Date.UTC(2026,11,1+Math.floor(i/2),i)).toISOString(),id]);
  const audit = model ? {id:'audit-'+i,model,adapter:'test',inputSnapshot:'fixture'} : undefined;
  if (audit) {
    const claimed = await repo.claimTextbookGrade(user,id,audit.id);
    assert(claimed.ok && claimed.value);
  }
  const settled = await repo.settleTextbookGrade(user,id,audit,score === null ? undefined :
    {score,maxScore:100,feedback:'练习反馈',suggestions:[]});
  if (!settled.ok) throw settled.error;
  return id;
}
const first = await attempt(0,0);
await attempt(1,100,first);
await attempt(2,100);
await attempt(3,null);
await attempt(4,70.5,undefined,'model-A');
await attempt(5,80,undefined,'model-B');
await attempt(6,50);
const attempts = await repo.textbookExerciseHistory(user,'book','second');
if (!attempts.ok) throw attempts.error;
const growth = {history:attempts.value,summary:summarizeTextbookGrowth(attempts.value)};
assert.equal(growth.summary.independentAttempts,5);
assert.equal(growth.summary.revisionAttempts,1);
assert.equal(growth.summary.ungradedAttempts,1);
const exposure = await repo.recordReadingExposures({userId:user,documentId:'book',lessonId:'second',language:'en',terms:[{headword:'river'}]});
assert(exposure.ok && exposure.value.recorded===1);
const seen = db.query("SELECT user_id,language,term_key,headword,reading,status,exposure_count,lookup_count,read_count FROM encountered_terms WHERE user_id=? AND headword='river'").get(user);
db.run("DELETE FROM term_occurrences WHERE user_id=? AND document_id='book/second'",[user]);
db.run("DELETE FROM encountered_terms WHERE user_id=? AND headword='river'",[user]);
const docs = await repo.listDocuments(user);
const position = await repo.getReadingPosition(user,'book');
assert(docs.ok && position.ok && position.value);
const books = docs.value.filter(d => ['book','shared','legacy'].includes(d.id)).map(d => JSON.parse(d.astJson!));
assert.deepEqual(books.map(d => d.id), ['book','shared','old']);
const store = new SqliteTelemetryStore(path + '.timeline');
const app = createImportMonitorRoutes(repo,store);
const expected: Record<string,unknown> = { books, growth, seen, locator:position.value.locator };
for (const documentId of ['book','shared','legacy','private','missing']) {
  const slots = await repo.listTextbookLessonSlots(documentId, user);
  const notes = await repo.listAnnotations(documentId, user);
  assert(slots.ok && notes.ok);
  expected[documentId] = { slots: slots.value, annotations: notes.value };
}
for (const [id,node] of [['book','second'],['book','first'],['legacy','child']] as const) {
  const response = await app.request(`/api/documents/${user}/textbook-saved/${id}/${node}`);
  assert.equal(response.status,200);
  expected[node] = {...await response.json() as object, readAt:new Date(0).toISOString()};
}
const traceId = 'trace-a';
const event = { userId: user, traceId, documentId:'book', nodeId:'first', jobId:'round-2', category:'model',
  name:'message', detail:{text:'本章的模型回复'}, occurredAt:'2026-12-21T02:00:00.000Z' } as const;
for (const row of [
  {...event, userId:'other', detail:{text:'Private'}},
  {...event, name:'input', detail:{message:'The full prompt'}, callId:'call', sessionId:'session', threadId:'thread', attemptId:'attempt'},
  {...event, traceId:'different', jobId:'round-1', name:'failed', detail:{message:'Previous job'}},
  {...event, documentId:'private', traceId:'other-book', name:'rejected', detail:{message:'Different book'}},
  {...event, name:'rejected', detail:null},
  {...event, name:'error', detail:{message:'错误'}},
  {...event, name:'failed', detail:{message:'失败'}},
  {...event, documentId:null, nodeId:null, jobId:null, category:'directory', name:'saved_outline'},
] as const) assert(store.appendTimelineEvent(row).ok);
for (let i=0; i<198; i++) assert(store.appendTimelineEvent(event).ok);
const url = '/api/documents/' + user;
const events = url + '/textbook-imports/' + traceId;
async function response(path: string) {
  const res = await app.request(path);
  assert.equal(res.status,200);
  return res.json();
}
const firstPage = await response(events);
expected['monitor'] = { firstPage, secondPage: await response(events+'?after='+firstPage.cursor),
  detail: await response(events+'/details/2') };

const when = '2026-12-21T03:00:00.000Z';
db.run("INSERT INTO document_imports (id,user_id,source_kind,filename,status,document_id,created_at,updated_at) VALUES ('task',?,'pdf','test.pdf','processing','book',?,?)",[user,when,when]);
for (const [id,state] of [['first','pending'],['second','committed']] as const) {
  db.run("INSERT INTO textbook_chapter_requests (document_id,chapter_id,task_id,input_version,state,attempt_id,attempts,updated_at) VALUES ('book',?,'task','v1',?,?,1,?)",
    [id,state,'attempt-'+id,when]);
}
expected['pending'] = await response(url+'/textbook-pending/book');
if (actual === '--inspect') {
  const { inspectTextbookImport } = await import('../../../apps/gateway/src/modules/library/application/textbook-inspector.ts');
  const { createHash } = await import('node:crypto');
  const { join, dirname } = await import('node:path');
  const samples: Record<string,unknown> = {};
  const files = ['book', 'unseen', 'outline', 'ready', 'shared', 'legacy', 'private'];
  const fingerprints = new Map<string,string>();
  for (const id of files) {
    const bytes = new TextEncoder().encode('%PDF-1.7\n% ' + id + '\n%%EOF\n');
    const filename = join(dirname(path), id + '.pdf');
    assert(!await Bun.file(filename).exists());
    await Bun.write(filename, bytes);
    fingerprints.set(id, createHash('sha256').update(bytes).digest('hex'));
  }
  const status = JSON.parse(manifest) as {status:string}[];
  status[0]!.status = 'failed';
  status[1]!.status = 'pending';
  insert.run('outline',user,'Walking home','user_import',JSON.stringify(status),null,'5');
  insert.run('ready',user,'Ready','user_import',manifest,null,'6');
  const vocab = await repo.writeTextbookContent({...scope,documentId:'ready',chapterId:'first'},'vocabulary',
    {items:[{word:'lake', meaning:'湖',level:'N5'}]});
  assert(vocab.ok);
  db.run("UPDATE documents SET chapters_json=json_set(chapters_json,'$[0].status','ready') WHERE id='ready'");
  for (const id of ['book','outline','ready','shared','private']) {
    db.run('UPDATE documents SET source_fingerprint=? WHERE id=?',[fingerprints.get(id)!,id]);
  }
  db.run("UPDATE documents SET ast_json=json_set(ast_json,'$.sourceFingerprint',?,'$.outlineConfirmed',json('true')) WHERE id='legacy'",[fingerprints.get('legacy')!]);
  insert.run('older',user,'Older','user_import',manifest,null,'1');
  insert.run('hidden','other','Hidden','user_import',manifest,null,'9');
  db.run("UPDATE documents SET source_fingerprint=? WHERE id IN ('older','hidden')",[fingerprints.get('book')!]);
  for (const id of files) {
    const filename = id + '.pdf';
    const report = await inspectTextbookImport(repo,{userId:user,filename,filePath:join(dirname(path),filename)});
    if (!report.ok) throw report.error;
    const parsed = TextbookInspectionResultSchema.parse(report.value);
    assert.equal(parsed.matchedDocument?.documentId, ['private','unseen'].includes(id) ? undefined : id);
    samples[id] = {fingerprint:fingerprints.get(id),report:parsed};
  }
  expected['inspection'] = samples;
}
await Bun.write(dest,JSON.stringify(expected));
store.close();
db.close();
