import { PDFDocument } from 'pdf-lib';
import { pinProcessToTestRuntime } from '../modules/library/__tests__/pdf-test-runtime.js';
import { PdfExamPreviewSchema } from '@lexdistill/protocol';
import { createDrizzleDb } from '@lexdistill/storage-sqlite';
import { nowIso } from '@lexdistill/shared';
import { registerItem } from '../modules/learning-progress/assessment/item-versions.js';
import { evidenceHash } from '../modules/learning-progress/persistence/evidence-hash.js';
import { cases } from './evaluation/questions.js';
import { eventPairs } from './evaluation/event-pairs.js';
import { seedReviewChoice } from './assessment-review-fixture.js';
import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BlindReceiptSchema, FocusPreviewSchema, FocusReceiptSchema, CoachPreviewSchema, CoachResultSchema, GeneratedQuestionReceiptSchema, SyllabusCoverageSchema,
} from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { createLearningProgressRoutes } from '../modules/learning-progress/http/learning-progress-routes.js';
import { shutdownGateway } from '../bootstrap/shutdown-control.js';

const model = { runtimeId: 'codex-native', modelId: 'gpt-6-luna', effort: 'low' };
const selected = process.env['LEXDISTILL_LUNA_PROBE'];
if (selected === 'pdf-exam') pinProcessToTestRuntime();
const syllabus = { language: 'en', title: 'Practice', source: 'Internal test', version: '1',
  materials: 'unopened', rows: [{ skillId: 'en.reading.detail', type: 'choice', count: 2, level: 'B1', points: 1 }] };

async function withNative(run: (gateway: GatewayServer, repo: DrizzleLearnerRepository) => Promise<void>) {
  const original = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'lex-assessment-live-'));
  const repo = new DrizzleLearnerRepository(':memory:');
  const gateway = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
  try {
    process.chdir(dir);
    await run(gateway,repo);
  } finally {
    process.chdir(original);
    try { await shutdownGateway(() => {}, gateway); }
    finally {
      repo.getRawDb().close();
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function client(server: GatewayServer, repo: DrizzleLearnerRepository, language: 'en' | 'ja' | 'ko' = 'en') {
  const api = createLearningProgressRoutes({ repo, server, port: 0 });
  const request = async (path: string, input: unknown) => api.request('/api/assessment/synthetic/' + language + '/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const post = async (path: string, input: unknown) => {
    const start = Date.now();
    const response = await request(path, input);
    const data = await response.json();
    console.info('native assessment', path, response.status, Date.now() - start, data.error?.code ?? '');
    if (!response.ok) throw new Error(data.error?.userMessage ?? 'Request failed');
    return data;
  };
  return { post, request, service: repo.assessment('synthetic', language) };
}

it.skipIf(selected !== 'blind-check')('native Luna solves a synthetic question without its intentionally incorrect answer key', () =>
  withNative(async (gateway, repo) => {
    const { post, request, service } = client(gateway, repo);
    const token = seedReviewChoice(repo, 'synthetic');
    const input = { requestId: 'verify', token, model, consent: true };
    const receipt = await post('blind-check', input);
    expect(receipt).toMatchObject({ verdict: 'disagree', answer: 'B', versionId: token });
    expect(await post('blind-check', input)).toEqual(receipt);
    expect(service.pending().items[0]?.blind).toEqual(receipt);
    expect((await request('review', { requestId: 'approve', action: 'approve', versionId: token })).status).toBe(400);
    expect(service.pending().items).toHaveLength(1);
  }), 60_000);

it.skipIf(selected !== 'material-batch')('native Luna grounds two questions in two separate synthetic excerpts in one turn', () =>
  withNative(async (gateway, repo) => {
    const { post, service } = client(gateway, repo);
    const texts = [
      'The lighthouse opens to visitors every Saturday. Tours start at the red gate. Visitors must book in advance.',
      'The pottery studio offers a class at four on Friday. Students must bring an apron. Clay is provided.',
    ];
    const material = { label: 'Synthetic pair', url: null, rights: 'original', type: 'choice',
      text: texts[0], additional: texts.slice(1) };
    const { token } = await post('material/preview', material);
    const input = { requestId: 'batch2', material, model, consent: true, token };
    const result = GeneratedQuestionReceiptSchema.parse(await post('generate', input));
    expect(await post('generate', input)).toEqual(result);
    const drafts = service.pending().items;
    expect(drafts).toHaveLength(2);
    expect(result.versionIds).toHaveLength(2);
    for (const [i,id] of result.versionIds.entries()) {
      const draft = drafts.find(q => q.versionId === id)!;
      expect(draft.content.passage).toBe(texts[i]!);
      expect(texts[i]!).toContain(draft.provenance.evidence!.quote!);
      expect(draft.provenance.model).toBe(model.modelId);
      console.info('Synthetic batch item', i + 1, JSON.stringify(draft.content));
    }
  }), 60_000);

it.skipIf(selected !== 'material')('native Luna grounds a reading question in the approved synthetic excerpt', () =>
  withNative(async (gateway, repo) => {
    const { post, service } = client(gateway, repo);
    const material = { label: 'Synthetic notice', type: 'choice', rights: 'original', url: null,
      text: 'The island library is closed on Mondays. Its reading room opens at nine on Tuesday. The art studio next door opens at eleven.' };
    const { token } = await post('material/preview', material);
    const input = { requestId: 'material1', model, material, token, consent: true };
    const receipt = GeneratedQuestionReceiptSchema.parse(await post('generate', input));
    expect(await post('generate', input)).toEqual(receipt);
    const pending = service.pending().items;
    expect(pending).toHaveLength(1);
    const draft = pending[0]!;
    expect(draft.content.passage).toEqual(material.text);
    expect(draft.provenance.model).toBe(model.modelId);
    expect(material.text).toContain(draft.provenance.evidence!.quote!);
    console.info('Synthetic material', JSON.stringify(draft.content));
  }), 60_000);

it.skipIf(selected !== 'assessment')('native Luna fills one gap from a synthetic syllabus and coaches a submitted check', () =>
  withNative(async (gateway, repo) => {
    const { request, post, service } = client(gateway, repo);
    const file = { label: 'Lesson', rights: 'original' as const, format: 'json' as const, url: null, text: JSON.stringify([{
      id: 't1', language: 'en', type: 'choice', skillId: 'en.reading.detail', level: 'B1',
      passage: 'There are ten new trees in the courtyard.', prompt: 'How many new trees are in the courtyard?',
      options: ['Six','Ten'], answer: 'B', explanation: 'Ten new trees.',
    }]) };
    service.commit(file, service.preview(file).token);
    const plan = SyllabusCoverageSchema.parse(await post('coverage',syllabus));
    expect(plan.missing).toBe(1);
    const input = { requestId: 'gen1', model, syllabus, token: plan.token, consent: true };
    const result = GeneratedQuestionReceiptSchema.parse(await post('generate',input));
    expect(result.versionIds).toHaveLength(1);
    expect(await post('generate',input)).toEqual(result);
    expect(service.pending().items).toHaveLength(1);
    const draft = service.pending().items[0]!;
    expect(draft.provenance.model).toBe(model.modelId);
    expect(draft.content.skillId).toBe('en.reading.detail');
    console.info('Synthetic review', JSON.stringify({ content: draft.content, evidence: draft.provenance.evidence }));
    expect(SyllabusCoverageSchema.parse(await post('coverage',syllabus)).missing).toBe(1);

    const paper = service.open({ requestId: 'practice1', mode: 'check' });
    await service.answer(paper.id, { revision: 0, assistance: 'declared-solo', answers: ['A','C','B'] }, 'submit');
    const preview = CoachPreviewSchema.parse(await post('coach-preview', { paperId: paper.id }));
    const coach = { requestId: 'advice1', model, paperId: paper.id, token: preview.token, consent: true };
    const response = CoachResultSchema.parse(await post('coach',coach));
    console.info('Synthetic advice', JSON.stringify(response));
    expect((await request('coach', coach)).ok).toBe(false);
    expect(service.profile().comparison).not.toBeNull();
    expect(repo.getRawDb().query('SELECT action,status FROM assessment_model_requests ORDER BY action').all())
      .toEqual([{ action: 'coach', status: 'completed' }, { action: 'questions', status: 'completed' }]);
    expect(gateway.acpLedger.listConversations()).toHaveLength(0);
  }), 315_000);

it.skipIf(selected !== 'assessment-cancel')('native Luna stops after first streamed assessment text without committing any drafts', () =>
  withNative(async (gateway, repo) => {
    const { request, post, service } = client(gateway, repo);
    const plan = SyllabusCoverageSchema.parse(await post('coverage',syllabus));
    const adapter = gateway.resolveAgentAdapter(model.runtimeId);
    const create = adapter.createSession.bind(adapter);
    let stop: Promise<Response> | undefined;
    let deltas = 0;
    let start = 0;
    // Observe the first real SDK delta. All operations still delegate to the real session.
    adapter.createSession = async options => {
      const result = await create(options);
      if (result.ok) {
        const send = result.value.send.bind(result.value);
        result.value.send = async function* (input) {
          for await (const event of send(input)) {
            if (event.type === 'TEXT_DELTA' && ++deltas === 1) {
              start = Date.now();
              stop = request('model-requests/abort1/cancel', {});
            }
            yield event;
          }
        };
      }
      return result;
    };
    const response = await request('generate', { requestId: 'abort1', model, syllabus, token: plan.token, consent: true });
    const receipt = await (await stop)?.json();
    console.info('native cancellation', { deltas, elapsed: start && Date.now()-start, status: receipt?.status, code: (await response.json()).error?.code });
    expect(response.ok).toBe(false);
    expect(deltas).toBeGreaterThan(0);
    expect(receipt?.status).toBe('cancelled');
    expect(service.pending().items).toHaveLength(0);
    expect(service.list()).toHaveLength(0);
  }), 165_000);

async function longitudinalSample(repo: DrizzleLearnerRepository, language: 'ja' | 'ko') {
  const ja = language === 'ja';
  const profile = await repo.updateLearnerProfile('synthetic', {
    targetLanguage: language, studyGoal: ja ? 'JLPT_N3' : 'TOPIK_I', learnerLevel: 'INTERMEDIATE',
  });
  expect(profile.ok).toBe(true);
  const service = repo.assessment('synthetic', language);
  const file = { format: 'json' as const, rights: 'original' as const, label: 'synthetic', url: null,
    text: JSON.stringify(Array.from({ length: 6 }, (_, i) => ({
      language, id: 'item-' + i, type: 'choice', skillId: ja ? 'jp.reading.detail' : 'ko.reading.detail',
      level: ja ? 'N3' : 'TOPIK_I',
      passage: ja ? `第${i+1}会場は午前九時に開きます。` : `제${i+1} 전시장은 오전 아홉 시에 문을 엽니다.`,
      prompt: ja ? '何時に開きますか。' : '몇 시에 문을 엽니까?',
      options: ja ? ['午前九時','午後九時'] : ['오전 아홉 시','오후 아홉 시'], answer: 'A', explanation: '上午九点。',
    }))) };
  service.commit(file, service.preview(file).token);
  const ids = service.library().items.map(item => item.origins[0]!.id);
  const round = async (day: number, start: number, answers: string[]) => {
    const paper = service.open({ mode: 'practice', requestId: 'sample-' + day, origins: ids.slice(start, start + 3) });
    await service.answer(paper.id, { answers, assistance: 'declared-solo', revision: 0 }, 'submit');
    const at = new Date(Date.UTC(2026, 0, day)).toISOString();
    repo.getRawDb().run('UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?', [at, at, paper.id]);
  };
  await round(1, 0, ja ? ['B','B','B'] : ['A','A','A']);
  await round(3, 0, ja ? ['A','A','A'] : ['B','B','A']);
  await round(5, 3, ja ? ['A','B','B'] : ['A','A','A']);
  const focus = repo.practiceHistory('synthetic', language).groups[0]?.stage?.example;
  if (!focus) throw new Error('缺少合成分项');
  return focus;
}

for (const language of ['ja','ko'] as const) {
  it.skipIf(selected !== 'focus-' + language)('native Luna coaches delayed ' + language + ' evidence and independently solves its draft', () =>
    withNative(async (gateway, repo) => {
      const { post, service } = client(gateway, repo, language);
      const focus = await longitudinalSample(repo, language);
      const { token, context } = FocusPreviewSchema.parse(await post('focus-preview', focus));
      const p = context.profile;
      expect(p.independent.total).toBe(6);
      if (language === 'ja') {
        expect(p.corrected).toEqual({ correct: 3, total: 3 });
        expect(p.transfer).toEqual({ correct: 1, total: 3 });
      } else {
        expect(p.retained).toEqual({ correct: 1, total: 3 });
        expect(p.recent).toEqual({ correct: 3, total: 3 });
      }
      const result = FocusReceiptSchema.parse(await post('generate', {
        requestId: 'guided', model, token, focus, consent: true,
      }));
      expect(p[result.guidance.basis]?.total).toBeGreaterThan(0);
      expect(result.guidance.basis).toBe(language === 'ja' ? 'transfer' : 'retained');
      for (const text of [result.guidance.method, result.guidance.next]) expect(text).toMatch(/\p{Script=Han}/u);
      const draft = service.pending().items[0]!;
      expect(draft.versionId).toBe(result.versionIds[0]);
      expect(draft.content).toMatchObject(context.slots[0]);
      expect(draft.content.passage).toMatch(language === 'ja' ? /[ぁ-んァ-ン]/ : /[가-힣]/);
      const blind = BlindReceiptSchema.parse(await post('blind-check', {
        requestId: 'independent', model, token: draft.versionId, consent: true,
      }));
      console.info('Synthetic focus', language, JSON.stringify({ guidance: result.guidance, content: draft.content, verdict: blind.verdict }));
      expect(blind.verdict).toBe('agree');
      expect(service.pending().items).toHaveLength(1);
      expect(service.list()).toHaveLength(3);
      expect(repo.practiceHistory('synthetic', language).observations).toBe(9);
    }), 300_000);
}

function checkPanel(panel: Pick<typeof cases[number], 'language' | 'content' | 'id'>[]) {
  const verdicts: string[] = [];
  return withNative(async (gateway, repo) => {
    const db = createDrizzleDb(repo.getRawDb());
    for (const { id, language, content } of panel) {
      const { post, service } = client(gateway, repo, language);
      const digest = evidenceHash('evaluation-v1', language, content);
      if (!content.passage) throw new Error('合成题缺少阅读原文');
      const quote = content.passage;
      const versionId = db.sqlite.transaction(() => registerItem({ ...db, repo },
        { userId: 'synthetic', language }, 'ai:' + language, id, content, {
          kind: 'ai', label: '合成评测', rights: 'original', url: null, digest,
          model: 'fixture', parser: 'evaluation-v1', evidence: { kind: 'quote', quote },
        }, nowIso())).immediate().versionId;
      const requestId = 'panel-' + id;
      const receipt = BlindReceiptSchema.parse(await post('blind-check', {
        requestId, model, token: versionId, consent: true,
      }));
      expect(receipt).toMatchObject({ versionId, requestId, modelId: model.modelId });
      expect(service.pending().items.find(item => item.versionId === versionId)?.blind).toEqual(receipt);
      verdicts.push(receipt.verdict);
      console.info('Blind observation', JSON.stringify({ id, digest, modelId: receipt.modelId,
        verdict: receipt.verdict, answer: receipt.answer }));
    }
  }).then(() => verdicts);
}

it.skipIf(selected !== 'quality-panel')('native Luna independently evaluates the frozen multilingual review panel', async () => {
  const panel = cases.filter(item => /-(8|9|10|11)$/.test(item.id));
  expect(panel).toHaveLength(12);
  await checkPanel(panel);
}, 1_900_000);

it.skipIf(selected !== 'event-pairs')('native Luna distinguishes related actions from the event with an explicit time', async () => {
  expect(eventPairs).toHaveLength(6);
  expect(await checkPanel(eventPairs)).toEqual(eventPairs.map(item => item.expected));
}, 900_000);

it.skipIf(selected !== 'pdf-exam')('native Luna reads selected synthetic exam images and keeps the printed key pending', () =>
  withNative(async (gateway, repo) => {
    const { post, service } = client(gateway, repo);
    const doc = await PDFDocument.create();
    doc.addPage([460,520]).drawText('Cover only', { x:30, y:470, size:14 });
    const exam = doc.addPage([460,520]);
    for (const [i,line] of ['1. She ___ a teacher.', 'A. am', 'B. is', 'C. are', 'Answer key: 1. B'].entries()) {
      exam.drawText(line,{x:35,y:450-i*45,size:18});
    }
    const { packet, token } = PdfExamPreviewSchema.parse(await post('pdf-preview', {
      pdf:Buffer.from(await doc.save()).toString('base64'), start:2,end:2,label:'Synthetic sheet',rights:'original',
    }));
    expect(packet.pages.map(page => page.page)).toEqual([2]);
    const input={ requestId:'sheet', packet,token,model,consent:true };
    const receipt = GeneratedQuestionReceiptSchema.parse(await post('pdf-exam', input));
    expect(await post('pdf-exam', input)).toEqual(receipt);
    expect(service.pending().items).toHaveLength(1);
    const draft=service.pending().items[0]!;
    expect(receipt.versionIds).toEqual([draft.versionId]);
    expect(draft.content).toMatchObject({type:'choice',answer:'B',options:['am','is','are']});
    expect(draft.provenance.label).toContain('AI 识别的卷面答案');
    expect(draft.provenance.evidence?.quote).toContain('B');
    expect(service.list()).toHaveLength(0);
  }), 180_000);
