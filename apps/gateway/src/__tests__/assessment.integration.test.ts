import { readingChecks } from '../modules/learning-progress/assessment/reading-checks.js';
import { expect, it } from 'bun:test';
import { assessmentFixture } from './assessment-fixture.js';

it('protects unseen items, resumes drafts and grades an entire reading check exactly once', async () => {
  const { repo, request, paper, db } = assessmentFixture();
  try {
    expect(await (await request('papers')).json()).toEqual([]);
    expect(await (await request('profile')).json()).toMatchObject({ recommendation: 'start', remaining: 18, estimate: null });
    const open = { mode: 'check', requestId: 'new-check' };
    const p = await paper('papers', open);
    expect(p).toMatchObject({ mode: 'check', status: 'open', count: 3, revision: 0 });
    expect(p.items.every(q => q.skillId === 'en.reading.contradiction_vs_missing')).toBe(true);
    expect(await (await request('profile')).json()).toMatchObject({ recommendation: 'resume', remaining: 15, openPaperId: p.id });
    const route = 'papers/' + p.id;
    const raw = await (await request(route)).text();
    for (const key of ['"correct"', '"explanation"', '"answer"', '"results"', '"review"', 'content_json']) {
      expect(raw).not.toContain(key);
    }
    expect(await paper('papers', open)).toEqual(p);
    expect((await request('papers', { ...open, mode: 'exam', origins: ['a'.repeat(64)] })).ok).toBe(false);
    expect((await request(route, undefined, 'other/en')).status).toBe(404);
    expect((await request(route, undefined, 'tester/ja')).status).toBe(404);
    expect((await request('papers', open, 'tester/ko')).ok).toBe(false);
    expect((await request('papers', { ...open, requestId: 'other' })).ok).toBe(false);
    const draft = { revision: 0, answers: ['B', '', 'C'], assistance: 'declared-solo' };
    const save = await paper(route + '/draft', draft);
    expect(save.revision).toBe(1);
    expect(await paper(route + '/draft', draft)).toEqual(save);
    expect((await request(route + '/draft', { ...draft, answers: ['', '', 'C'] })).ok).toBe(false);
    expect(await paper(route)).toEqual(save);
    expect((await request(route + '/submit', { ...draft, revision: 1 })).status).toBe(400);
    const body = { ...draft, revision: 1, answers: ['B','A','C'] };
    expect((await request(route + '/submit', { ...body, score: 3 })).status).toBe(400);
    expect((await request(route + '/submit', { ...body, answers: ['X','A','C'] })).status).toBe(400);
    expect((await request(route + '/submit', body, 'other/en')).status).toBe(404);
    db.run("CREATE TRIGGER fail_activity BEFORE INSERT ON study_activity_logs BEGIN SELECT RAISE(ABORT,'test'); END");
    expect((await request(route + '/submit', body)).ok).toBe(false);
    expect(await paper(route)).toEqual(save);
    db.run('DROP TRIGGER fail_activity');
    const done = await paper(route + '/submit', body);
    if (done.status !== 'submitted') throw new Error('expected submitted');
    expect(done.review).toHaveLength(3);
    expect(done.review.every((r, i) => r.correct === (body.answers[i] === r.answer))).toBe(true);
    expect(await paper(route + '/submit', body)).toEqual(done);
    expect((await request(route + '/submit', { ...body, assistance: 'assisted' })).ok).toBe(false);
    expect((await request(route + '/draft', body)).ok).toBe(false);
    expect((await repo.getDailyTaskProgress('tester', undefined, 'en'))).toMatchObject({ value: { quizzesCount: 3 } });
    const history = repo.practiceHistory('tester', 'en');
    expect(history.observations).toBe(3);
    expect(history.groups[0]?.firstRecorded).toEqual({ total: 3, correct: done.review.filter(r => r.correct).length });
    expect(history.entries.every(entry => entry.assistance === 'declared-solo')).toBe(true);
    const repeat = await paper('papers', { mode: 'check', requestId: 'repeat', repeatPaperId: p.id });
    expect(repeat.items).toEqual(p.items);
    const assisted = { answers: done.review.map(r => r.answer), assistance: 'assisted', revision: 0 };
    await paper('papers/' + repeat.id + '/draft', assisted);
    expect((await request('papers/' + repeat.id + '/submit', { ...body, answers: assisted.answers })).ok).toBe(false);
    await paper('papers/' + repeat.id + '/submit', { ...assisted, revision: 1 });
    expect(repo.practiceHistory('tester', 'en').groups[0]).toMatchObject({
      firstRecorded: history.groups[0]?.firstRecorded, repeated: { total: 3, correct: 3 },
    });
    const profile = repo.assessment('tester', 'en').profile();
    expect(profile).toMatchObject({ recommendation: 'wait', first: { total: 3 }, assisted: { correct: 3, total: 3 },
      delayedNew: { total: 0 }, materials: 3, days: 1, remaining: 15 });
    expect(profile.refs).toHaveLength(6);
    expect(profile.refs.every(ref => repo.practiceHistory('tester', 'en').entries.some(entry => entry.ref === ref.ref))).toBe(true);
    expect(JSON.stringify(profile)).not.toContain('answers');
    const next = await paper('papers', { mode: 'check', requestId: 'another' });
    expect(next.items.some(q => p.items.some(old => old.passage === q.passage))).toBe(false);
    expect(db.query('SELECT count(*) AS n FROM generation_tasks').get()).toEqual({ n: 0 });
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { db.close(); }
});

it('covers both target contrasts on the first check, keeping all six rounds distinct with varying answer order', async () => {
  const { repo, db } = assessmentFixture();
  try {
    const orders = new Set<string>();
    const thirdKinds = new Set<string>();
    for (let n = 0; n < 8; n++) {
      const service = repo.assessment('beginner-' + n, 'en');
      const seen = new Set<string>();
      for (let i = 0; i < 6; i++) {
        const paper = service.open({ mode: 'check', requestId: 'new-' + i });
        for (const item of paper.items) seen.add(item.externalId);
        const done = await service.answer(paper.id, { revision: 0, answers: ['C','C','C'], assistance: 'declared-solo' }, 'submit');
        if (done.status !== 'submitted') throw new Error('expected submission');
        const keys = done.review.map(r => r.answer);
        if (!i) {
          expect(keys).toContain('B');
          expect(keys).toContain('C');
          orders.add(keys.join(''));
          thirdKinds.add(keys.sort().join(''));
        }
      }
      expect(seen.size).toBe(18);
      expect(service.profile()).toMatchObject({ remaining: 0, recommendation: 'exhausted', first: { total: 18 },
        breakdown: { supported: { total: 6 }, contradicted: { total: 6 }, missing: { total: 6 },
          missingAsFalse: 0, falseAsMissing: 6 } });
    }
    expect(orders.size).toBeGreaterThan(2);
    expect(thirdKinds.size).toBeGreaterThan(1);
  } finally { db.close(); }
});

it('only counts new passages as delayed transfer after 24 hours from the last reading submission', async () => {
  const { paper, repo, db } = assessmentFixture();
  try {
    const body = { revision: 0, answers: ['B','B','B'], assistance: 'declared-solo' };
    const a = await paper('papers', { mode: 'check', requestId: 'a1' });
    await paper('papers/' + a.id + '/submit', body);
    const b = await paper('papers', { mode: 'check', requestId: 'a2', repeatPaperId: a.id });
    await paper('papers/' + b.id + '/submit', body);
    const c = await paper('papers', { mode: 'check', requestId: 'a3' });
    await paper('papers/' + c.id + '/submit', body);
    const read = () => repo.assessment('tester', 'en').profile();
    expect(read().delayedNew.total).toBe(0);
    for (const [n, id] of [a.id, b.id, c.id].entries()) {
      const day = '2026-01-0' + (2 * n + 1);
      db.run('UPDATE assessment_papers SET opened_at=?, submitted_at=? WHERE id=?',
        [day + 'T01:00:00.000Z', day + 'T01:15:00.000Z', id]);
    }
    expect(read()).toMatchObject({ first: { total: 6 }, repeat: { total: 3 }, materials: 6,
      delayedNew: { total: 3 }, delayedSame: { total: 3 }, days: 3, recommendation: 'fresh' });
    const previous = read();
    db.run("UPDATE assessment_versions SET state='excluded' WHERE id=?", [a.items[0]!.versionId]);
    const corrected = read();
    expect(corrected.first.total).toBe(5);
    expect(corrected.delayedSame.total).toBe(2);
    expect(corrected.excluded).toBe(2);
    expect(corrected.inputVersion).not.toBe(previous.inputVersion);
    expect(repo.practiceHistory('tester','en').observations).toBe(7);
    expect((await paper('papers/' + a.id)).answers).toEqual(body.answers);
  } finally { db.close(); }
});

it('protects the pilot from imported answer exposure without rewriting earlier independent work', async () => {
  const { db, repo } = assessmentFixture();
  const service = repo.assessment('importer', 'en');
  const publish = (passage: string, id: string) => {
    const item = { id, language: 'en', type: 'choice', skillId: 'en.reading.detail',
      passage: passage.toUpperCase().replaceAll(' ', '  '), prompt: 'Is this in the text? ' + id,
      options: ['Yes', 'No'], answer: 'A', explanation: 'An imported key.' };
    const file = { format: 'json' as const, label: 'File', url: null, rights: 'original' as const, text: JSON.stringify([item]) };
    service.commit(file, service.preview(file).token);
  };
  try {
    const passage = readingChecks[0]!.content.passage!;
    publish(passage, 'before');
    expect(service.profile().remaining).toBe(17);
    expect(repo.assessment('other-reader', 'en').profile().remaining).toBe(18);
    const open = service.open({ mode: 'check', requestId: 'check1' });
    expect(open.items.map(item => item.passage)).not.toContain(passage);
    publish(open.items[0]!.passage!, 'during');
    const paper = await service.answer(open.id, { revision: 0, answers: ['A','A','A'], assistance: 'declared-solo' }, 'submit');
    const profile = service.profile();
    expect(profile).toMatchObject({ first: { total: 2 }, familiar: { total: 1 }, remaining: 14, estimate: null });
    const history = () => repo.practiceHistory('importer', 'en');
    expect(history().groups[0]?.conditions?.soloKnown.total).toBe(1);
    expect(history().groups[0]?.conditions?.soloNew.total).toBe(2);
    publish(open.items[1]!.passage!, 'after');
    // A later import can share the same millisecond as submission on coarse clocks.
    db.query("UPDATE assessment_origins SET created_at='2099-01-01T00:00:00.000Z' WHERE external_id='after'").run();
    expect(service.profile()).toEqual(profile);
    expect(service.read(open.id)).toEqual(paper);
    expect(history().groups[0]?.conditions?.soloNew.total).toBe(2);
  } finally { db.close(); }
});
