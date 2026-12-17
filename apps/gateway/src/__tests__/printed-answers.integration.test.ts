import { identifyExercise, checkGroup } from '../modules/learning-progress/application/printed-answer.js';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { ok, err, BusinessError } from '@lexdistill/shared';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import { TextbookASTSchema } from '@lexdistill/document-model';
import { pinProcessToTestRuntime } from '../modules/library/__tests__/pdf-test-runtime.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import { expect, it } from 'bun:test';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createTextbookPracticeRoutes } from '../modules/practice/http/textbook-practice-routes.js';

const owner = 'owner', digest = 'a'.repeat(64);
const scope = { documentId:'book', chapterId:'first' };
async function setup(fingerprint = digest) {
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.seedTextbookTocSkeleton({ userId:owner,documentId:'book',title:'Book',language:'ja',
    sourceFingerprint:fingerprint,entries:[
      {id:'first',title:'第1课 问候',level:'lesson',startPage:1,endPage:1},
      {id:'keys',title:'练习Ⅱ参考答案',level:'lesson',startPage:2,endPage:2},
    ] });
  expect((await repo.writeTextbookContent({userId:owner,...scope},'exercises',{source:'TEXTBOOK',items:[
    {type:'FILL_BLANK', prompt:'练习Ⅱ-1 (1) 田中（ ） (2) 出発（ ）',answer:['旧','はい'],difficultyTier:1,difficultyReason:'simple'},
  ]})).ok).toBe(true);
  const db = repo.getRawDb();
  const {id:exerciseId} = db.query<{id:string},[]>('SELECT id FROM textbook_exercise_items').get()!;
  return {repo,db,ref:{...scope,exerciseId}};
}

it('unverified PDF fill answers create no attempts, scores or plan runs',async()=>{
  const {repo,db,ref}=await setup();
  try {
    const result=await repo.prepareTextbookAttempt(owner,{...ref,requestId:crypto.randomUUID(),answer:['旧','はい']});
    expect(result.ok ? 'unexpected' : result.error.code).toBe('E_PRINTED_KEY_REQUIRED');
    for(const table of ['quiz_attempts','practice_item_attempts','practice_plan_runs']) {
      expect(db.query('SELECT count(*) n FROM '+table).get()).toEqual({n:0});
    }
  } finally { db.close(); }
});

it('requires a single matching lesson, group and contiguous sequence', async () => {
  const { repo, db, ref } = await setup();
  try {
    const result = await repo.readPrintedContext(owner, ref);
    if (!result.ok) throw result.error;
    const target = identifyExercise(result.value);
    expect(target.hintPage).toBe(2);
    const appendix = result.value.chapters.find(ch => ch.id === 'keys')!;
    const hint = (...titles:string[]) => identifyExercise({ ...result.value,
      chapters:titles.map((title,i) => ({...appendix,title,id:String(i),startPage:i+1,tocEntries:[]})),
    }).hintPage;
    expect(hint('解答用纸','解答','Ⅰ. 练习Ⅰ参考答案','Ⅱ. 练习Ⅱ参考答案')).toBe(4);
    expect(hint('解答用纸')).toBeNull();
    expect(hint('练习Ⅰ参考答案')).toBeNull();
    expect(hint('练习Ⅱ参考答案','練習II解答')).toBeNull();
    expect(hint('参考答案','解答')).toBeNull();
    expect(hint('参考答案')).toBe(1);
    const group = { lesson:'第１課', group:'練習 II－1', slots:[{number:1,answers:['です']},{number:2,answers:['はい','ええ']}] };
    expect(checkGroup(target,group)).toEqual(group);
    for (const mismatch of [{lesson:'第11課'}, {group:'練習I-1'}, {slots:group.slots.slice(1)},
      {slots:group.slots.toReversed()}, {slots:[group.slots[0],group.slots[0]]}]) {
      expect(() => checkGroup(target,{...group,...mismatch})).toThrow();
    }
    expect((await repo.readPrintedContext('other',ref)).ok).toBe(false);
    expect((await repo.readPrintedContext(owner,{...ref,chapterId:'keys'})).ok).toBe(false);
  } finally { db.close(); }
});

it('binds a single rendered page to an explicit learner confirmation, refuses tampering and replay',async () => {
  pinProcessToTestRuntime();
  const pdf = await PDFDocument.create();
  pdf.addPage([200,200]);
  pdf.addPage([200,200]).drawText('2');
  const bytes = await pdf.save();
  const dir = await mkdtemp(join(tmpdir(),'printed-review-'));
  const filePath = join(dir,'test.pdf');
  const { repo,db,ref } = await setup(createHash('sha256').update(bytes).digest('hex'));
  const group = { lesson:'第1課', group:'練習 II－1', slots:[{number:1,answers:['です']},{number:2,answers:['はい','ええ']}] };
  let calls = 0;
  const session:AgentSession = {
    sessionId:'synthetic',
    async *send(request) {
      calls++;
      expect(request.attachments).toHaveLength(calls === 1 ? 1 : 2);
      expect(request.message).not.toContain('旧');
      yield {type:'COMPLETED',finalOutput:JSON.stringify(group)};
    },
    submitApproval:async()=>ok(undefined),submitToolResult:async()=>ok(undefined),steer:async()=>ok(undefined),
    interrupt:async()=>ok(undefined),close:async()=>ok(undefined),
  };
  const adapter:AgentAdapter = { id:'test',name:'test',createSession:async options=>{
    expect(options.tools).toEqual([]);
    expect(options.ephemeral).toBe(true);
    return ok(session);
  },resumeSession:async()=>err(new BusinessError('E_TEST','unexpected','VALIDATION')) };
  const server = new GatewayServer(repo,adapter);
  server.getRuntimeOptions = async () => ({ models:[{value:'m',label:'m'}],efforts:['low'] });
  const deps = { repo,server,port:0,pdfImportAdapter:adapter };
  const app = createLearningProgressRoutes(deps);
  const practice = createTextbookPracticeRoutes(deps);
  const post = (action:string, input:object, userId=owner) =>
    app.request('/api/textbook-keys/'+userId+'/'+action,{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...ref,...input}) });
  const page = {filePath,page:2};
  const model = {runtimeId:'test',modelId:'m',effort:'low'};
  try {
    await writeFile(filePath,'%PDF-wrong');
    expect((await post('preview',page)).ok).toBe(false);
    await writeFile(filePath,bytes);
    expect((await post('preview',{...page,page:3})).ok).toBe(false);
    expect((await post('preview',{...page,includeNext:true})).ok).toBe(false);
    const pair = await (await post('preview',{...page,page:1,includeNext:true})).json();
    expect(pair.nextPng).toBeString();
    expect((await post('read',{preview:{...pair,nextPng:pair.png},model,consent:true})).ok).toBe(false);
    const preview = await (await post('preview',page)).json();
    const request = {preview,model,consent:true};
    expect((await post('read',request,'other')).ok).toBe(false);
    expect((await post('read',{...request,consent:false})).ok).toBe(false);
    expect((await post('read',{...request,preview:{...preview,page:1}})).ok).toBe(false);
    expect(calls).toBe(0);
    const draft = async (both = false) => {
      const fresh = await (await post('preview',both ? {...page,page:1,includeNext:true} : page)).json();
      const read = await post('read',{...request,preview:fresh});
      expect(read.ok).toBe(true);
      return read.json();
    };
    const first = await draft();
    expect((await post('confirm',{confirmed:true,draft:{...first,result:{...group,
      slots:[group.slots[0],{number:2,answers:['假']}]}}})).ok).toBe(false);
    const confirmation = {draft:await draft(true),confirmed:true};
    expect(confirmation.draft.endPage).toBe(2);
    expect((await post('confirm',{...confirmation,confirmed:false})).ok).toBe(false);
    expect(db.query('SELECT printed_key_json FROM textbook_exercise_items').get()).toEqual({printed_key_json:null});
    expect((await post('confirm',confirmation)).ok).toBe(true);
    expect((await post('confirm',confirmation)).ok).toBe(false);
    const doc = await repo.getDocumentById(ref.documentId);
    if (!doc.ok) throw doc.error;
    const item = TextbookASTSchema.parse(JSON.parse(doc.value!.astJson!)).lessons[0]!.learningContent!.exercises[0]!;
    expect(item.printedKey?.endPage).toBe(2);
    expect(item.printedKey?.slots).toEqual(group.slots);
    expect(item.answer).toEqual(['旧','はい']);
    for (const [answer,score] of [[['です','ええ'],100],[['旧','はい'],50],[['×','×'],0]] as const) {
      const body = JSON.stringify({...ref,answer,requestId:crypto.randomUUID()});
      const submit = () => practice.request('/api/textbook-practice/owner/submit',{method:'POST',body});
      expect((await (await submit()).json()).grading.score).toBe(score);
      expect((await (await submit()).json()).grading.score).toBe(score);
    }
    expect(db.query('SELECT COUNT(*) n FROM quiz_attempts').get()).toEqual({n:3});
    expect(calls).toBe(2);
  } finally {
    await server.activeTurns.shutdown();
    await server.acpAdapterPool.closeAll();
    await server.telemetry.shutdown();
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});

it('blocks settling an unfinished pre-upgrade PDF attempt, preserving its original snapshot',async () => {
  const { repo,db,ref } = await setup();
  try {
    // Simulate an unfinished pre-v13 exercise snapshot with no verified reference.
    db.run('UPDATE documents SET source_fingerprint=NULL WHERE id=?',[ref.documentId]);
    const prepared = await repo.prepareTextbookAttempt(owner,{...ref,requestId:crypto.randomUUID(),answer:['旧','はい']});
    if (!prepared.ok) throw prepared.error;
    const id = prepared.value.id;
    db.run('UPDATE documents SET source_fingerprint=? WHERE id=?',[digest,ref.documentId]);
    const original = db.query('SELECT status, question_snapshot_json FROM practice_item_attempts').get();
    const result = await repo.settleTextbookGrade(owner,id,undefined,{score:100,maxScore:100,feedback:'ok',suggestions:[]});
    expect(result.ok ? 'unexpected' : result.error.code).toBe('E_PRINTED_KEY_REQUIRED');
    expect((await repo.claimTextbookGrade(owner,id,'retry')).ok).toBe(false);
    expect(db.query('SELECT status, question_snapshot_json FROM practice_item_attempts').get()).toEqual(original);
    expect(db.query('SELECT COUNT(*) n FROM quiz_attempts').get()).toEqual({n:0});
  } finally { db.close(); }
});
