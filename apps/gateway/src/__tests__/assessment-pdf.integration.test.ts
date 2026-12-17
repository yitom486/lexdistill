import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backupExistingDatabase } from '../bootstrap/backup-database.js';
import { it, expect } from 'bun:test';
import { sampleExam } from './assessment-pdf-fixture.js';
import { pinProcessToTestRuntime } from '../modules/library/__tests__/pdf-test-runtime.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import { fakeTextModel, modelFixture, testModelChoice } from './assessment-model-fixture.js';

pinProcessToTestRuntime();
async function source() {
  const bytes = await sampleExam(['Private cover','1. She ___ here. A. is B. are','2. They ___ here.']);
  return { pdf: Buffer.from(bytes).toString('base64'), label:'Private test', rights:'authorized', start:2, end:3 };
}
const content = { type:'choice', skillId:'en.grammar.verb', level:null, prompt:'She ___ here.',
  passage:null, options:['is','are'], answer:'A', explanation:'第三人称单数。' };
const first = { page:2, content, answerSource:'inferred', answerPage:null, keyQuote:null };
const second = { page:3, answerSource:'inferred', answerPage:null, keyQuote:null,
  content: { type:'fill', skillId:'en.grammar.verb', level:null, passage:null,
    prompt:'They ___ here.', answers:['are'], explanation:'复数形式。' } };
const result = (questions: unknown[]) => JSON.stringify({ complete:true, questions });

it('previews only selected PDF pages, binds consent and keeps inferred keys pending with idempotent receipts', async () => {
  const f = modelFixture();
  try {
    const input = await source();
    const preview = await f.request('pdf-preview', input);
    expect(preview.status).toBe(200);
    const { token, packet } = await preview.json();
    expect(packet.pages.map((p:{page:number})=>p.page)).toEqual([2,3]);
    expect(packet.pages[0].png).toStartWith('iVBOR');
    expect(f.sent).toHaveLength(0);
    const req = { token,packet,model:testModelChoice,consent:true,requestId:'scan' };
    expect((await f.request('pdf-exam',req,'other/en')).status).toBe(400);
    expect((await f.request('pdf-exam',{ ...req, consent:false })).status).toBe(400);
    expect(f.sent).toHaveLength(0);
    f.control.output = result([first,second]);
    const response = await f.request('pdf-exam', req);
    if (!response.ok) throw new Error((await response.json()).error.userMessage);
    expect(f.imageCounts).toEqual([2]);
    const receipt = await response.json();
    expect(receipt.versionIds).toHaveLength(2);
    expect(await (await f.request('pdf-exam',req)).json()).toEqual(receipt);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toMatch(/Private|authorized|private-user|iVBOR/);
    expect(f.creates[0]).toMatchObject({tools:[],ephemeral:true});
    expect(f.service.pending().items).toHaveLength(2);
    const draft = f.service.pending().items[0]!;
    expect(draft.provenance.label).toContain('AI 推断');
    expect(draft.provenance.evidence).toEqual({kind:'inferred',quote:null});
    expect((await f.request('review', { versionId:draft.versionId, action:'approve',requestId:'approve' })).status).toBe(200);
    const item = f.service.library().items.find(row => row.versionId === draft.versionId)!;
    const paper = f.service.open({requestId:'test',mode:'practice',origins:[item.origins[0]!.id]});
    const answer = draft.content.type === 'choice' ? 'A' : 'are';
    const graded = await f.service.answer(paper.id, {revision:0,answers:[answer],assistance:'declared-solo'},'submit');
    if (graded.status === 'open') throw new Error('Expected a submitted paper');
    expect(graded.review?.[0]?.evidence).toEqual({kind:'inferred',quote:null});
    expect(JSON.stringify(f.db.query('SELECT * FROM assessment_model_requests').all())).not.toMatch(/iVBOR|Private test/);
    expect((await f.request('pdf-exam',{ ...req,requestId:'repeat' })).status).toBe(400);
    expect(f.sent).toHaveLength(1);
  } finally { f.db.close(); }
});

it('refuses bad ranges, edited pages, unsupported keys, duplicate and partial PDF extraction atomically', async () => {
  const f = modelFixture();
  try {
    const input = await source();
    for (const changes of [{end:4},{start:3,end:1},{pdf:'not-pdf'}]) {
      expect((await f.request('pdf-preview',{...input,...changes})).status).toBe(400);
    }
    let seq = 0;
    const submit = async (output:string, altered=false) => {
      const preview = await f.request('pdf-preview', input);
      expect(preview.status).toBe(200);
      const {token,packet}=await preview.json();
      if (altered) packet.pages[0].png=packet.pages[1].png;
      f.control.output=output;
      return f.request('pdf-exam',{token,packet,model:testModelChoice,consent:true,requestId:'req'+(++seq)});
    };
    expect((await submit(result([first]),true)).status).toBe(400);
    expect(f.sent).toHaveLength(0);
    for (const bad of [result([first,{...second,page:1}]),result([first,first]),result([{...first,answerSource:'printed'}]),
      JSON.stringify({complete:false,questions:[first]})]) {
      expect((await submit(bad)).status).toBe(400);
      expect(f.service.library().items).toHaveLength(0);
    }
    expect(f.sent).toHaveLength(4);
  } finally { f.db.close(); }
});

it('recovers completed ranges by file content and owner and refuses overlapping sends', async () => {
  const f = modelFixture();
  try {
    const input = await source();
    const preview = async (delta:Partial<typeof input>, scope?:string) =>
      (await f.request('pdf-preview',{...input,...delta},scope)).json();
    const submit = ({packet,token}:{packet:unknown;token:string}, requestId:string) =>
      f.request('pdf-exam',{packet,token,model:testModelChoice,consent:true,requestId});
    const firstBatch = await preview({end:2});
    f.control.output = result([first]);
    expect((await submit(firstBatch,'two')).status).toBe(200);
    const reopened = await preview({label:'renamed.pdf'});
    expect(reopened.progress).toMatchObject({ totalPages:3, completed:[2], nextPage:3, blocked:'completed' });
    expect((await submit(reopened,'two-three')).status).toBe(400);
    expect(f.sent).toHaveLength(1);
    for (const scope of ['other/en','private-user/ja']) {
      expect((await preview({},scope)).progress.completed).toEqual([]);
    }
    const other = Buffer.from(await sampleExam(['X','Y','Z'])).toString('base64');
    expect((await preview({pdf:other})).progress.completed).toEqual([]);
    f.control.output = result([second]);
    expect((await submit(await preview({start:3}),'three')).status).toBe(200);
    expect((await preview({})).progress).toMatchObject({completed:[2,3],nextPage:null});
    expect(f.sent).toHaveLength(2);
    expect(f.service.pending().items).toHaveLength(2);
  } finally { f.db.close(); }
});

it('a stopped page group requires fresh explicit acknowledgement when the engine did not confirm', async () => {
  const f = modelFixture();
  try {
    const input = await source();
    const preview = async () => (await f.request('pdf-preview', input)).json();
    const fresh = await preview();
    f.control.wait = true;
    f.control.failInterrupt = true;
    f.control.output = result([first, second]);
    const base = { consent:true,model:testModelChoice };
    const pending = f.request('pdf-exam', { ...base,packet:fresh.packet,token:fresh.token,requestId:'stopping' });
    for (let i=0; i<100 && !f.sent.length; i++) await Bun.sleep(3);
    expect(f.sent).toHaveLength(1);
    expect((await preview()).progress.blocked).toBe('running');
    expect(await (await f.request('model-requests/stopping/cancel',{})).json()).toMatchObject({ status:'unconfirmed' });
    expect((await pending).ok).toBe(false);
    expect(f.service.pending().items).toHaveLength(0);
    f.control.wait = false;
    const {packet,token,progress} = await preview();
    expect(progress.blocked).toBe('unconfirmed');
    expect(progress.retryRevision).toHaveLength(64);
    expect((await f.request('pdf-exam',{...base,packet,token,requestId:'silent'})).ok).toBe(false);
    expect(f.sent).toHaveLength(1);
    expect(f.db.query("SELECT 1 FROM assessment_model_requests WHERE request_id='silent'").get()).toBeNull();
    const next = await preview();
    expect((await f.request('pdf-exam',{...base,packet:next.packet,token:next.token,requestId:'confirmed',
      retryRevision:next.progress.retryRevision})).status).toBe(200);
    expect(f.sent).toHaveLength(2);
    expect((await preview()).progress.blocked).toBe('completed');
  } finally { f.finish(); f.db.close(); }
});

it('keeps progress and receipt replay after closing the database and reopening a backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lex-exam-resume-'));
  const original = join(dir, 'original.db'), copy = join(dir, 'backup.db');
  try {
    const f = modelFixture(original);
    const input = { ...await source(), end:2 };
    const { packet, token } = await (await f.request('pdf-preview', input)).json();
    const send = { consent:true,model:testModelChoice,packet,token,requestId:'once' };
    let receipt;
    try {
      f.control.output = result([first]);
      const response = await f.request('pdf-exam',send);
      expect(response.ok).toBe(true);
      receipt = await response.json();
      expect(await backupExistingDatabase([original,copy])).toBe(0);
    } finally { f.db.close(); }
    for (const file of [original,copy]) {
      const next = modelFixture(file);
      try {
        expect(await (await next.request('pdf-exam',send)).json()).toEqual(receipt);
        const reopened = await (await next.request('pdf-preview',input)).json();
        expect(reopened.progress).toMatchObject({ completed:[2], nextPage:3, blocked:'completed' });
        expect(next.service.pending().items).toHaveLength(1);
        expect(next.sent).toHaveLength(0);
        expect(next.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally { next.db.close(); }
    }
  } finally { await rm(dir, { recursive:true, force:true, maxRetries:3, retryDelay:150 }); }
});

it('dispatches native PDF recognition only to the import adapter after model validation and never retries on another adapter', async () => {
  const f = modelFixture();
  const imports = fakeTextModel();
  const api = createLearningProgressRoutes({ repo:f.repo, server:f.server, port:0, pdfImportAdapter:{...imports.adapter,id:testModelChoice.runtimeId} });
  const post = (path:string, body:unknown) => api.request('/api/assessment/private-user/en/' + path,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  try {
    const input = await source();
    const run = async (requestId:string) => {
      const {packet,token} = await (await post('pdf-preview',input)).json();
      return post('pdf-exam',{packet,token,consent:true,model:testModelChoice,requestId});
    };
    f.control.noOptions = true;
    expect((await run('invalid')).ok).toBe(false);
    expect(imports.creates).toHaveLength(0);
    f.control.noOptions = false;
    imports.control.incomplete = true;
    expect((await run('incomplete')).ok).toBe(false);
    expect(imports.imageCounts).toEqual([2]);
    expect(f.sent).toHaveLength(0);
    expect(f.service.pending().items).toHaveLength(0);
    imports.control.incomplete = false;
    imports.control.output = result([first,second]);
    expect((await run('ok')).status).toBe(200);
    expect(imports.imageCounts).toEqual([2,2]);
    expect(f.sent).toHaveLength(0);
  } finally { f.db.close(); }
});
