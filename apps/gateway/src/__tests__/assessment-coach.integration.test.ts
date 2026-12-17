import { expect, it } from 'bun:test';
import { modelFixture, testModelChoice } from './assessment-model-fixture.js';

async function prepared() {
  const f = modelFixture();
  const open = f.service.open({ mode: 'check', requestId: 'check' });
  const preview = async (scope?: string) => f.request('coach-preview', { paperId: open.id }, scope);
  expect((await preview()).ok).toBe(false);
  const submitted = await f.service.answer(open.id, { answers: ['A','B','C'], revision: 0, assistance: 'declared-solo' }, 'submit');
  f.control.output = JSON.stringify({ evidenceKeys: ['round','first'], method: '逐句标出能反驳的事实。', nextExercise: '换短文后再独立判断。' });
  const requestFor = (token: string, requestId = 'coach1') => ({
    model: testModelChoice, requestId, token, paperId: submitted.id, consent: true,
  });
  return { ...f, preview, requestFor, submitted };
}

it('previews only verifiable reading aggregates and needs a single, revocable confirmation', async () => {
  const { db, request, creates, submitted, sent, requestFor, preview } = await prepared();
  try {
    expect((await preview('private-user/ja')).ok).toBe(false);
    expect((await preview('other/en')).ok).toBe(false);
    const before = db.query('SELECT total_changes() AS n').get();
    const first = await (await preview()).json();
    expect(first.context).toMatchObject({ language: 'en', goal: 'CET6', skillId: 'en.reading.contradiction_vs_missing',
      intent: 'explain_after_submission', assistance: 'declared-solo' });
    expect(first.context.breakdown.contradicted.total).toBeGreaterThan(0);
    expect(first.context.breakdown.missing.total).toBeGreaterThan(0);
    expect(first.context.evidence).toEqual([
      { key: 'round', correct: submitted.status === 'submitted' ? submitted.review.filter(e => e.correct).length : -1, total: 3 },
      { key: 'first', correct: first.context.evidence[0].correct, total: 3 },
    ]);
    expect(db.query('SELECT total_changes() AS n').get()).toEqual(before);
    const req = requestFor(first.token);
    expect((await request('coach', { ...req, consent: false })).status).toBe(400);
    expect((await request('coach', { ...req, context: { first: 100 } })).status).toBe(400);
    expect((await request('coach', req, 'other/en')).ok).toBe(false);
    expect((await request('coach-revoke', { token: first.token })).ok).toBe(true);
    expect((await request('coach', req)).status).toBe(400);
    expect(creates).toHaveLength(0);
    const next = await (await preview()).json();
    expect(first.token).not.toBe(next.token);
    const input = requestFor(next.token);
    const response = await request('coach', input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ requestId: 'coach1', evidenceKeys: ['round','first'], method: '逐句标出能反驳的事实。' });
    expect(sent).toEqual([JSON.stringify(next.context)]);
    expect(sent[0]).not.toMatch(/private-user|paperId|versionId|answer|passage|prompt|explanation|token|learnerLevel|score|examDate|source/i);
    for (const item of submitted.items) expect(sent[0]).not.toContain(item.prompt);
    expect((await request('coach', input)).ok).toBe(false);
    expect((await request('coach', { ...input, requestId: 'coach2' })).ok).toBe(false);
    expect(sent).toHaveLength(1);
    expect(creates[0]).toMatchObject({ tools: [], ephemeral: true, model: 'model-a' });
    const receipt = db.query("SELECT * FROM assessment_model_requests WHERE action='coach'").get();
    expect(receipt).toMatchObject({ status: 'completed', result_json: null });
    expect(JSON.stringify(receipt)).not.toContain('逐句');
  } finally { db.close(); }
});

it('checks goal, active track, evidence changes and grant ownership before sending', async () => {
  const { db, request, submitted, sent, requestFor, preview, repo, service } = await prepared();
  try {
    const old = await (await preview()).json();
    const newer = await (await preview()).json();
    expect((await request('coach', requestFor(old.token))).ok).toBe(false);
    await repo.updateLearnerProfile('private-user', { studyGoal: 'IELTS' });
    expect((await request('coach', requestFor(newer.token))).ok).toBe(false);
    const changed = await (await preview()).json();
    expect(changed.context.goal).toBe('IELTS');
    await repo.updateLearnerProfile('private-user', { targetLanguage: 'ja' });
    expect((await request('coach', requestFor(changed.token))).ok).toBe(false);
    expect((await preview()).ok).toBe(false);
    await repo.updateLearnerProfile('private-user', { targetLanguage: 'en' });
    const evidence = await (await preview()).json();
    db.run("UPDATE assessment_versions SET state='excluded' WHERE id=?", [submitted.items[0]!.versionId]);
    expect((await request('coach', requestFor(evidence.token))).ok).toBe(false);
    const current = await (await preview()).json();
    expect(current.context.evidence[0].total).toBe(2);
    const other = service.open({ mode: 'check', requestId: 'other' });
    expect((await request('coach', { ...requestFor(current.token), paperId: other.id })).ok).toBe(false);
    expect(sent).toHaveLength(0);
  } finally { db.close(); }
});

it('discards late coaching or unsupported claims and never writes skill changes', async () => {
  const f = await prepared();
  try {
    const { request, service, requestFor, preview, repo, control, sent } = f;
    const before = service.profile();
    control.wait = true;
    const input = requestFor((await (await preview()).json()).token);
    const work = request('coach', input);
    for (let i = 0; i < 100 && sent.length < 1; i++) await Bun.sleep(3);
    expect(sent).toHaveLength(1);
    await repo.updateLearnerProfile('private-user', { studyGoal: 'CET4' });
    f.finish();
    expect((await work).ok).toBe(false);
    control.wait = false;
    for (const [i, patch] of [{ evidenceKeys: ['delayedNew'] }, { score: 100 }, { evidenceKeys: [] }].entries()) {
      const data = await (await preview()).json();
      control.output = JSON.stringify({ method: 'test', nextExercise: 'test', evidenceKeys: ['round'], ...patch });
      expect((await request('coach', requestFor(data.token, 'try' + i))).ok).toBe(false);
    }
    expect(sent).toHaveLength(4);
    expect(service.profile()).toEqual(before);
  } finally { f.db.close(); }
});
it('expires unused previews and rechecks the active language after runtime discovery', async () => {
  const { CoachPreviews } = await import('../modules/learning-progress/application/coach-previews.js');
  let now = Date.now();
  const pool = new CoachPreviews(() => now);
  const grant = pool.issue('one', 'abc');
  expect(pool.revoke('two', grant.token)).toBe(false);
  now = Date.parse(grant.expiresAt);
  expect(() => pool.take('one', grant.token)).toThrow();
  const { db, request, sent, preview, server, repo, requestFor, events } = await prepared();
  try {
    const info = await (await preview()).json();
    server.getRuntimeOptions = async () => {
      await repo.updateLearnerProfile('private-user', { targetLanguage: 'ja' });
      return { models: [{ value: 'model-a', label: 'Model' }], efforts: ['low'] };
    };
    expect((await request('coach', requestFor(info.token))).ok).toBe(false);
    expect(sent).toEqual([]);
    expect(events).toEqual(['close']);
    expect(db.query("SELECT status FROM assessment_model_requests WHERE action='coach'").get()).toEqual({ status: 'failed' });
  } finally { db.close(); }
});

it('interrupts coaching, revokes the consumed preview, and keeps private text out of receipts', async () => {
  const { db, request, preview, control, sent, requestFor, events } = await prepared();
  try {
    control.wait = true;
    const input = requestFor((await (await preview()).json()).token);
    const work = request('coach', input);
    for (let i=0; i<100 && !sent.length; i++) await Bun.sleep(3);
    expect(await (await request('model-requests/coach1/cancel', {})).json()).toMatchObject({ status: 'cancelled' });
    expect((await work).ok).toBe(false);
    expect(events).toEqual(['stop','close']);
    expect((await request('coach', { ...input, requestId: 'new1' })).ok).toBe(false);
    expect(sent).toHaveLength(1);
    expect(db.query("SELECT result_json FROM assessment_model_requests WHERE action='coach'").get()).toEqual({ result_json: null });
  } finally { db.close(); }
});
it('compares same items with new materials after advice, ignoring assisted and early attempts', async () => {
  const { db, submitted, service, request, preview, requestFor } = await prepared();
  try {
    expect(service.profile()).toMatchObject({ comparison: null });
    const reply = await request('coach', requestFor((await (await preview()).json()).token));
    expect(reply.ok).toBe(true);
    const anchor = new Date(Date.now() - 72 * 3600_000);
    const at = (hours: number) => new Date(anchor.getTime() + hours * 3600_000).toISOString();
    const move = (id: string, hour: number) => db.run(
      "UPDATE assessment_papers SET opened_at=?,submitted_at=? WHERE id=?", [at(hour), at(hour + 0.1), id]);
    db.run("UPDATE assessment_model_requests SET started_at=?,finished_at=? WHERE action='coach'", [at(-0.1), at(0)]);
    move(submitted.id, -1);
    expect(service.profile()).toMatchObject({ comparison: { eligibleAt: at(24) }, nextCheckAt: at(24) });
    for (const [i, time] of [2, 24, 49, 52].entries()) {
      const open = service.open({ mode: 'check', requestId: 'check' + i,
        ...(i < 2 ? { repeatPaperId: submitted.id } : {}) });
      await service.answer(open.id, { answers: ['B','B','B'], revision: 0,
        assistance: i === 3 ? 'assisted' : 'declared-solo' }, 'submit');
      move(open.id, time);
    }
    const data = service.profile();
    expect(data).toMatchObject({ comparison: { generatedAt: at(0), before: { first: { total: 3 }, repeat: { total: 0 } },
      after: { first: { total: 3 }, repeat: { total: 3 } } } });
    expect(data.nextCheckAt).toBe(at(76.1));
    expect(data.repeat.total).toBe(6);
    expect(data.assisted.total).toBe(3);
    expect(data.delayedSame.total).toBe(0);
    expect(data.delayedNew.total).toBe(3);
    expect(service.profile()).toEqual(data);
  } finally { db.close(); }
});
