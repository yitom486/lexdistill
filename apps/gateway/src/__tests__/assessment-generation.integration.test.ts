import { expect, it } from 'bun:test';
import { z } from 'zod';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

const row = { type: 'choice', skillId: 'en.reading.detail', level: 'B1', count: 2, points: 1 };
const spec = { title: 'private-title', source: 'private-source', language: 'en', version: 'v2', materials: 'unopened', rows: [row] };
const original = { type: 'choice', skillId: row.skillId, level: 'B1', passage: 'A private passage with a gold bus.',
  prompt: 'Which colour?', options: ['Gold','Red'], answer: 'A', explanation: 'private-rubric' };
const question = { type: 'choice', skillId: row.skillId, level: 'B1', passage: 'The last train leaves at noon.',
  prompt: 'When is the final departure?', options: ['At noon', 'Midnight'], answer: 'A', explanation: 'The words at noon give the time.' };
const output = { content: question, evidence: { kind: 'quote', quote: 'at noon' } };
const asJson = (value: unknown) => JSON.stringify({ questions: [value] });
async function prepare() {
  const f = modelFixture();
  const file = { label: 'private-file', rights: 'authorized' as const, url: null, format: 'json' as const,
    text: JSON.stringify([{ ...original, id: 'q1', language: 'en' }]) };
  f.service.commit(file, f.service.preview(file).token);
  const { token, missing } = await (await f.request('coverage', spec)).json();
  expect(missing).toBe(1);
  f.control.output = asJson(output);
  const input = { token, syllabus: spec, requestId: 'a1', model: testModelChoice, consent: true };
  return { ...f, input };
}

it('generates only the gap, stores a pending version once and keeps it outside normal papers', async () => {
  const { request, control, creates, db, input, sent, events, service } = await prepare();
  try {
    expect((await request('generate', { ...input, consent: false })).status).toBe(400);
    expect((await request('generate', input, 'other/en')).status).toBe(400);
    expect((await request('generate', { ...input, token: '0'.repeat(64) })).status).toBe(400);
    expect(creates).toHaveLength(0);
    const response = await request('generate', input);
    expect(response.status).toBe(200);
    const result = z.object({ versionIds: z.array(z.string()) }).parse(await response.json());
    expect(result.versionIds).toHaveLength(1);
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({ model: 'model-a', effort: 'low', tools: [], ephemeral: true });
    expect(sent[0]).toContain('en.reading.detail');
    expect(sent[0]).not.toMatch(/private|gold bus|Which colour|Gold|Red|source|rubric/i);
    expect(events).toEqual(['close']);
    expect(await (await request('generate', input)).json()).toMatchObject(result);
    expect((await request('generate', { ...input, requestId: 'a2' })).status).toBe(400);
    expect((await request('generate', { ...input, syllabus: { ...spec, title: 'changed' } })).status).toBe(400);
    expect(sent).toHaveLength(1);
    expect((await (await request('coverage', spec)).json()).missing).toBe(1);
    expect(service.list()).toHaveLength(0);
    const pending = service.library().items.find(q => q.state === 'pending')!;
    expect(pending.versionId).toBe(result.versionIds[0]!);
    expect(pending.origins[0]?.provenance.model).toBe('model-a');
    expect((await request('papers', { mode: 'exam', origins: [pending.origins[0]!.id], requestId: 'cheat' })).status).toBe(400);
    expect(JSON.stringify(db.query('SELECT * FROM assessment_model_requests').all())).not.toMatch(/private-title|at noon|private-rubric/);
    expect(await (await request('model-requests/a1')).json()).toMatchObject({ status: 'completed', requestId: 'a1' });
    expect((await request('model-requests/a1', undefined, 'other/en')).ok).toBe(false);
    expect(control.wait).toBe(false);
  } finally { db.close(); }
});

it('refuses invalid model options, malformed, partial, duplicate and misattributed output', async () => {
  const { request, control, db, input, sent, service } = await prepare();
  try {
    control.noOptions = true;
    expect((await request('generate', input)).ok).toBe(false);
    control.noOptions = false;
    for (const bad of [{ modelId: 'gone' }, { effort: 'high' }]) {
      expect((await request('generate', { ...input, requestId: JSON.stringify(bad).includes('gone') ? 'bad-model' : 'bad-effort',
        model: { ...input.model, ...bad } })).ok).toBe(false);
    }
    expect(sent).toHaveLength(0);
    for (const [index, value] of [
      'plain text', '{"questions":[]}', asJson({ ...output, content: original }),
      asJson({ ...output, evidence: { kind: 'quote', quote: 'invented quote' } }),
      asJson({ ...output, content: { ...question, level: 'C2' } }),
      asJson({ ...output, content: { ...question, skillId: 'en.reading.other' } }),
      JSON.stringify({ questions: [output,output] }), asJson({ ...output, state: 'approved' }),
    ].entries()) {
      control.output = value;
      const req = { ...input, requestId: 'bad' + index };
      expect((await request('generate', req)).ok).toBe(false);
      expect((await request('generate', req)).ok).toBe(false);
      expect(sent).toHaveLength(index + 1);
      expect(service.library().items).toHaveLength(1);
    }
    control.output = asJson(output);
    control.incomplete = true;
    expect((await request('generate', { ...input, requestId: 'partial' })).ok).toBe(false);
    expect(service.library().items).toHaveLength(1);
  } finally { db.close(); }
});

it('interrupts the actual scoped turn, waits for release, and never commits a late result', async () => {
  for (const fail of [false, true]) {
    const { request, control, input, db, events, service, sent } = await prepare();
    try {
      control.wait = true;
      control.failInterrupt = fail;
      const work = request('generate', input);
      for (let i=0; i<100 && !sent.length; i++) await Bun.sleep(3);
      expect(sent).toHaveLength(1);
      expect((await request('generate', { ...input, requestId: 'concurrent' })).ok).toBe(false);
      expect((await request('model-requests/a1/cancel', {}, 'other/en')).ok).toBe(false);
      expect(events).toEqual([]);
      const stop = await request('model-requests/a1/cancel', {});
      expect((await work).ok).toBe(false);
      expect(events).toEqual(['stop','close']);
      expect(await stop.json()).toMatchObject({ status: fail ? 'unconfirmed' : 'cancelled' });
      expect(service.library().items).toHaveLength(1);
      expect((await request('generate', input)).ok).toBe(false);
      expect(sent).toHaveLength(1);
    } finally { db.close(); }
  }
});
it('rejects a changed gap and a second invalid item without partial writes or replay', async () => {
  const f = await prepare();
  try {
    const { request, control, db, input, service, sent } = f;
    const update = { ...spec, rows: [{ ...row, count: 3 }] };
    const plan = await (await request('coverage', update)).json();
    control.output = JSON.stringify({ questions: [output, output] });
    const failed = await request('generate', { ...input, syllabus: update, token: plan.token, requestId: 'duplicate' });
    expect(failed.ok).toBe(false);
    expect(service.library().items).toHaveLength(1);
    expect(db.query("SELECT status FROM assessment_model_requests WHERE request_id='duplicate'").get()).toEqual({ status: 'failed' });
    control.output = asJson(output);
    control.wait = true;
    const work = request('generate', input);
    for (let i=0; i<100 && sent.length < 2; i++) await Bun.sleep(3);
    const file = { label: 'other', rights: 'authorized' as const, url: null, format: 'json' as const,
      text: JSON.stringify([{ ...question, id: 'new', language: 'en' }]) };
    service.commit(file, service.preview(file).token);
    f.finish();
    expect((await work).ok).toBe(false);
    expect(service.library().items.every(q => q.state === 'approved')).toBe(true);
    expect(service.library().items).toHaveLength(2);
    expect((await request('generate', input)).ok).toBe(false);
    expect(sent).toHaveLength(2);
  } finally { f.db.close(); }
});

it('stops a waiting assessment before the gateway releases adapters', async () => {
  const { request, control, input, db, events, sent, server } = await prepare();
  try {
    control.wait = true;
    const work = request('generate', input);
    for (let i=0; i<100 && !sent.length; i++) await Bun.sleep(3);
    const { shutdownGateway } = await import('../bootstrap/shutdown-control.js');
    await shutdownGateway(() => {}, {
      activeTurns: server.activeTurns, assessmentTurns: server.assessmentTurns, pipelineJobs: server.pipelineJobs,
      acpAdapterPool: { closeAll: async () => { events.push('pool'); } },
      telemetry: { shutdown: async () => { events.push('telemetry'); } },
    });
    expect((await work).ok).toBe(false);
    expect(events).toEqual(['stop','close','pool','telemetry']);
    expect((await request('generate', { ...input, requestId: 'after-close' })).ok).toBe(false);
    expect(sent).toHaveLength(1);
  } finally { db.close(); }
});

const fill = {
  content: { skillId: row.skillId, type: 'fill', level: 'B1', passage: 'Sam left on Monday.',
    prompt: 'Sam left on _____.', answers: ['Monday'], explanation: '材料指出 Sam 周一离开。' },
  evidence: { kind: 'quote', quote: 'on Monday' },
};

it('rejects non-JSON, wrong schema, count and unusable generated questions with safe, distinct reasons', async () => {
  const { request, control, db, input, service } = await prepare();
  try {
    const syllabus = { ...spec, rows: [{ ...row, count: 1, type: 'fill' }] };
    const { token } = await (await request('coverage', syllabus)).json();
    const badFills = ['When?', 'Sam ___ on ___.', 'Sam left on ___ ___.'].map(prompt =>
      asJson({ ...fill, content: { ...fill.content, prompt } }));
    const failures: [string, string][] = [
      ['private-output', 'JSON'], [asJson({ ...fill, 'private-output': 1 }), '字段'],
      [JSON.stringify({ questions: [fill,fill] }), '题量'],
      ...badFills.map((data): [string, string] => [data, '填空']),
      [asJson({ ...fill, content: { ...fill.content, prompt: 'When did Sam leave? ___\nPassage: SAM  LEFT ON MONDAY.' } }), '重复原文'],
    ];
    for (const [i, [data, reason]] of failures.entries()) {
      const req = { ...input, requestId: 'rejected-' + i, syllabus, token };
      control.output = data;
      const response = await request('generate', req);
      expect(response.status).toBe(400);
      const error = (await response.json()).error;
      expect(error.userMessage).toContain(reason);
      expect(JSON.stringify(error)).not.toMatch(/private-output|Sam left|Monday/);
      expect((await (await request('model-requests/' + req.requestId)).json()).status).toBe('failed');
      expect(service.pending().items).toHaveLength(0);
    }
    control.output = asJson({ ...output, content: { ...question, options: ['one','two','three','four','five','six','seven'] } });
    const tooMany = await request('generate', input);
    expect(tooMany.status).toBe(400);
    expect((await tooMany.json()).error.userMessage).toContain('选项');
    expect(service.pending().items).toHaveLength(0);
  } finally { db.close(); }
});

it('pending review blocks only matching slots and never turns into an automatic second charge', async () => {
  const { request, control, db, input, service, sent } = await prepare();
  try {
    expect((await request('generate', input)).ok).toBe(true);
    for (const [id, type, level] of [['wildcard','choice',null], ['other-level','choice','B2'], ['other-kind','fill','B1']] as const) {
      const syllabus = { ...spec, rows: [{ ...row, type, level, count: id === 'wildcard' ? 2 : 1 }] };
      const { token } = await (await request('coverage', syllabus)).json();
      control.output = asJson(type === 'fill' ? fill : {
        ...output, content: { ...question, passage: 'School opens at noon.', level, prompt: 'When does school open?' },
      });
      const response = await request('generate', { ...input, requestId: id, syllabus, token });
      expect(response.status).toBe(id === 'wildcard' ? 400 : 200);
    }
    expect(sent).toHaveLength(3);
    expect(service.pending().items).toHaveLength(3);
  } finally { db.close(); }
});
