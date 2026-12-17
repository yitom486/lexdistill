import { expect, it } from 'bun:test';
import { AssessmentPaperSchema, PendingQuestionsSchema, SyllabusCoverageSchema } from '@lexdistill/protocol';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

it('requires explicit review of each draft, including identity, duplicate and replay checks', async () => {
  const { db, request, service, control, sent, repo } = modelFixture();
  try {
    const row = { type: 'choice', skillId: 'en.reading.detail', level: null, count: 2, points: 1 };
    const syllabus = { title: 'Class', source: 'Teacher', language: 'en', version: 'v1', materials: 'unopened', rows: [row] };
    const plan = async (spec: object = syllabus) => SyllabusCoverageSchema.parse(await (await request('coverage', spec)).json());
    const pending = async (scope?: string) => PendingQuestionsSchema.parse(await (await request('pending', undefined, scope)).json()).items;
    const a = { type: 'choice', skillId: row.skillId, level: null, passage: 'Tao left home at eight.',
      prompt: 'When did Tao leave?', options: ['At eight','At seven'], answer: 'A', explanation: 'The text says at eight.' };
    const b = { ...a, passage: 'Mina left home at nine.', prompt: 'When did Mina leave?', options: ['At nine','At six'] };
    control.output = JSON.stringify({ questions: [
      { content: a, evidence: { kind: 'quote', quote: 'at eight' } },
      { content: b, evidence: { kind: 'quote', quote: 'at nine' } },
    ] });
    expect((await request('generate', { model: testModelChoice, token: (await plan()).token,
      requestId: 'run', syllabus, consent: true })).ok).toBe(true);
    const queue = await pending();
    expect(queue).toHaveLength(2);
    expect(await pending('other/en')).toHaveLength(0);
    expect(await pending('private-user/ja')).toHaveLength(0);
    const first = queue.find(q => q.content.prompt === a.prompt)!;
    const second = queue.find(q => q.content.prompt === b.prompt)!;
    expect(first.provenance.evidence).toEqual({ kind: 'quote', quote: 'at eight' });
    expect(JSON.stringify(service.library())).not.toContain('at eight');
    const approve = { versionId: first.versionId, requestId: 'review1', action: 'approve' };
    expect((await request('review', approve, 'other/en')).ok).toBe(false);
    expect((await request('review', { ...approve, content: a })).ok).toBe(false);
    expect((await request('review', approve)).status).toBe(200);
    expect((await request('review', approve)).status).toBe(200);
    expect((await request('review', { ...approve, action: 'reject' })).ok).toBe(false);
    expect((await request('review', { ...approve, requestId: 'attempt', action: 'reject' })).ok).toBe(false);
    expect(await pending()).toHaveLength(1);
    const reject = { ...approve, versionId: second.versionId, action: 'reject', requestId: 'review2' };
    expect((await request('review', reject)).ok).toBe(true);
    expect((await request('review', { ...reject, action: 'approve', requestId: 'fake' })).ok).toBe(false);
    expect(await pending()).toHaveLength(0);
    expect(db.query('SELECT count(*) AS n FROM assessment_reviews').get()).toEqual({ n: 2 });
    expect((await plan()).missing).toBe(1);
    const single = { ...syllabus, rows: [{...row, count: 1}] };
    const coverage = await plan(single);
    const exam = AssessmentPaperSchema.parse(await (await request('papers', {
      requestId: 'exam', mode: 'exam', syllabus: single, coverageToken: coverage.token,
    })).json());
    expect(exam.items[0]?.sourceKind).toBe('ai');
    expect(exam.items[0]?.prompt).toBe(a.prompt);
    expect(exam).not.toHaveProperty('review');
    const response = await request('papers/' + exam.id + '/submit', { revision: 0, assistance: 'declared-solo', answers: ['A'] });
    expect(await response.json()).toMatchObject({ review: [{ correct: true, evidence: { kind: 'quote', quote: 'at eight' } }] });
    expect(service.profile().first.total).toBe(0);
    expect(repo.practiceHistory('private-user', 'en').groups[0]).toMatchObject({
      task: { kind: 'ai', type: 'choice', level: null }, conditions: { soloNew: { correct: 1, total: 1 } },
    });
    expect(sent).toHaveLength(1);
  } finally { db.close(); }
});
