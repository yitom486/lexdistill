import { expect, it } from 'bun:test';
import { assessmentFixture } from './assessment-fixture.js';

it('removes a disputed version from every comparison, keeps original submissions and restores exactly once', async () => {
  const { request, paper, repo, db } = assessmentFixture();
  try {
    const assessment = repo.assessment('tester', 'en');
    const first = await paper('papers', { requestId: 'first', mode: 'check' });
    const edit = { versionId: first.items[1]!.versionId, ordinal: 1, action: 'dispute', requestId: 'change' };
    const route = 'papers/' + first.id + '/evidence';
    expect((await request(route, edit)).status).toBe(400);
    const answers = { revision: 0, assistance: 'declared-solo', answers: ['A','A','A'] };
    const original = await paper('papers/' + first.id + '/submit', answers);
    const repeat = await paper('papers', { mode: 'check', requestId: 'second', repeatPaperId: first.id });
    await paper('papers/' + repeat.id + '/submit', answers);
    const history = () => repo.practiceHistory('tester','en',10,0);
    const initial = history();
    expect(initial.observations).toBe(6);
    const target = initial.entries.find(e => e.ref === assessment.profile().refs.find(r => r.paperId === first.id && r.ordinal === 1)!.ref)!;
    expect(target).toMatchObject({ target: { paperId: first.id, ordinal: 1 } });
    const raw = () => db.query('SELECT submitted_at,submission_json,revision FROM assessment_papers ORDER BY id').all();
    const saved = raw();
    const profile = assessment.profile();
    expect(profile.estimate).not.toBeNull();
    expect((await request(route, edit, 'other/en')).status).toBe(404);
    expect((await request(route, edit, 'tester/ja')).status).toBe(404);
    expect((await request(route, { ...edit, ordinal: 0 })).status).toBe(400);
    expect((await request(route, { ...edit, action: 'restore' })).status).toBe(400);
    expect((await request(route, { ...edit, score: 1 })).status).toBe(400);
    db.run("CREATE TRIGGER fail_review BEFORE INSERT ON assessment_reviews BEGIN SELECT RAISE(ABORT,'test'); END");
    expect((await request(route, edit)).ok).toBe(false);
    expect(assessment.profile()).toEqual(profile);
    db.run('DROP TRIGGER fail_review');
    const receipt = await (await request(route, edit)).json();
    expect(receipt).toMatchObject({ state: 'excluded', versionId: edit.versionId });
    expect(await (await request(route, edit)).json()).toEqual(receipt);
    expect(assessment.profile()).toMatchObject({ first: { total: 2 }, repeat: { total: 2 }, excluded: 2, estimate: null });
    expect(history().observations).toBe(4);
    expect(assessment.profile().refs.some(e => e.ref === target.ref)).toBe(false);
    expect((await request('papers', { mode: 'check', requestId: 'denied', repeatPaperId: first.id })).status).toBe(400);
    const current = await paper('papers/' + first.id);
    expect(current.items[1]?.state).toBe('excluded');
    expect(current.status === 'submitted' && current.review).toEqual(original.status === 'submitted' && original.review);
    expect(raw()).toEqual(saved);
    const restore = { ...edit, action: 'restore', requestId: 'restore' };
    expect((await request(route, restore)).ok).toBe(true);
    expect((await request(route, restore)).ok).toBe(true);
    expect((await request(route, edit)).ok).toBe(false);
    expect(assessment.profile()).toEqual(profile);
    expect(history()).toEqual(initial);
    expect(raw()).toEqual(saved);
    expect(db.query('SELECT count(*) AS n FROM assessment_reviews').get()).toEqual({ n: 2 });
  } finally { db.close(); }
});

it('refuses to restore a disputed library key when a new source now contradicts it', async () => {
  const { request, repo, db } = assessmentFixture();
  try {
    const service = repo.assessment('tester','en');
    const add = (label: string, answer: string) => {
      const input = { label, url: null, rights: 'authorized' as const, format: 'json' as const, text: JSON.stringify([{
        id: 'k', language: 'en', skillId: 'en.grammar.present', type: 'choice', prompt: 'It ___ green.',
        options: ['is','are'], answer, explanation: 'Check the subject.',
      }]) };
      service.commit(input, service.preview(input).token);
    };
    add('first','B');
    const [item] = service.library().items;
    const p = service.open({ mode: 'practice', requestId: 'p', origins: [item!.origins[0]!.id] });
    await service.answer(p.id, { answers: ['A'], assistance: 'unknown', revision: 0 }, 'submit');
    const route = 'papers/' + p.id + '/evidence';
    const input = { requestId: 'i', action: 'dispute', ordinal: 0, versionId: item!.versionId };
    expect((await request(route, input)).ok).toBe(true);
    add('corrected','A');
    expect((await request(route, { ...input, requestId: 'r', action: 'restore' })).status).toBe(400);
    expect(service.read(p.id).items[0]?.state).toBe('excluded');
  } finally { db.close(); }
});
