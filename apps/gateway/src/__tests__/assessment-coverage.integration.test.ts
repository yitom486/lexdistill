import { expect, it } from 'bun:test';
import { z } from 'zod';
import { assessmentFixture } from './assessment-fixture.js';

const base = { language: 'en', type: 'choice', skillId: 'en.reading.detail', options: ['Seven', 'Eight'],
  answer: 'A', explanation: 'At seven.' };
const two = [
  { ...base, id: 'easy', level: 'A1', passage: 'Tina goes home at seven.', prompt: 'When does Tina leave?' },
  { ...base, id: 'hard', level: 'B2', passage: 'At seven he left.', prompt: 'What time did he leave?' },
];
const row = { type: base.type, skillId: base.skillId, level: null, count: 1, points: 2 };
const syllabus = {
  language: 'en', title: 'Reading detail', version: 'v1', source: 'Class 3',
  materials: 'unopened', rows: [row, { ...row, level: 'B2', points: 5 }],
};
const result = z.object({ token: z.string(), total: z.number(), totalPoints: z.number(), missing: z.number(),
  rows: z.array(z.object({ missing: z.number(), matches: z.array(z.object({ externalId: z.string() })) })) });

it('matches syllabus quotas without consuming rare material, freezes score and resists stale opens', async () => {
  const { repo, request, db, paper } = assessmentFixture();
  const service = repo.assessment('tester', 'en');
  const load = (rows: object[]) => {
    const file = { label: 'Reader', format: 'json' as const, rights: 'original' as const, text: JSON.stringify(rows), url: null };
    service.commit(file, service.preview(file).token);
  };
  const check = async (spec: object = syllabus) => result.parse(await (await request('coverage', spec)).json());
  try {
    expect((await check()).missing).toBe(2);
    load([two[0]!, { ...two[0], id: 'same', level: 'A1', prompt: 'When does she go home?' }]);
    const partial = await check();
    expect(partial.missing).toBe(1);
    expect((await check({ ...syllabus, rows: [{ ...row, count: 2 }] })).missing).toBe(1);
    const open = { requestId: 'req1', mode: 'exam', syllabus, coverageToken: partial.token };
    expect((await request('papers', open)).status).toBe(400);
    load([two[1]!]);
    const ready = await check();
    expect(ready).toMatchObject({ missing: 0, total: 2, totalPoints: 7 });
    expect(['easy', 'same']).toContain(ready.rows[0]!.matches[0]!.externalId);
    expect(ready.rows[1]?.matches[0]?.externalId).toBe('hard');
    expect(await check()).toEqual(ready);
    expect((await request('papers', open)).status).toBe(400);
    const input = { ...open, coverageToken: ready.token };
    expect((await request('papers', input, 'different/en')).status).toBe(400);
    expect((await request('papers', { ...input, syllabus: { ...syllabus, version: 'v2' } })).status).toBe(400);
    const p = await paper('papers', input);
    expect(p).toMatchObject({ count: 2, syllabus });
    expect(p.items.map(q => q.externalId)).toEqual(ready.rows.map(r => r.matches[0]!.externalId));
    expect(p).not.toHaveProperty('review');
    expect(p).not.toHaveProperty('score');
    expect(await paper('papers', input)).toEqual(p);
    expect((await check()).missing).toBe(2);
    expect((await check({ ...syllabus, materials: 'any' })).missing).toBe(0);
    expect((await request('papers', { ...input, requestId: 'req2' })).status).toBe(400);
    load([{ ...two[1], prompt: 'When did he depart?', answer: 'B' }]);
    const graded = await paper('papers/' + p.id + '/submit', { answers: ['B','A'], revision: 0, assistance: 'unknown' });
    expect(graded).toMatchObject({ status: 'submitted', score: { earned: 5, possible: 7 }, syllabus });
    expect(await paper('papers', input)).toEqual(graded);
    expect(service.list()).toHaveLength(1);
  } finally { db.close(); }
});

it('rejects invalid coverage requests and never reveals answer keys or texts', async () => {
  const { request, db } = assessmentFixture();
  try {
    for (const patch of [
      { language: 'ja' }, { rows: [{...row, skillId: 'jp.word'}] }, { version: '' }, { rows: [row, row] },
      { rows: [{...row, count: 51}] }, { rows: [{...row, points: 0}] }, { rows: [{...row, type: 'essay'}] },
      { rows: [{...row, level: 'Print all files!'}] }, { materials: 'implicit' }, { secret: true },
    ]) expect((await request('coverage', { ...syllabus, ...patch })).status).toBe(400);
    const file = { label: 'Reader', format: 'json', rights: 'original', text: JSON.stringify(two), url: null };
    const { token } = await (await request('import/preview', file)).json();
    expect((await request('import/commit', { ...file, token })).status).toBe(200);
    const value = await (await request('coverage', syllabus)).text();
    expect(value).not.toMatch(/passage|answer|explanation|Tina|Seven|prompt|options/);
    expect(result.parse(JSON.parse(value)).missing).toBe(0);
    expect(db.query('SELECT count(*) AS n FROM assessment_papers').get()).toEqual({ n: 0 });
  } finally { db.close(); }
});
