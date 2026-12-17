import { expect, it } from 'bun:test';
import { modelFixture } from './assessment-model-fixture.js';

const input = { label: '周末读本', url: 'https://reading.example/1', rights: 'authorized', category: '旅行',
  text: 'The ferry leaves on Sunday. '.repeat(360).trim() };

it('stores original texts offline, deduplicates retries and keeps separately readable immutable revisions', async () => {
  const { db, request, sent, service } = modelFixture();
  try {
    const save = async (material = input) => {
      const result = await request('materials', material);
      expect(result.status).toBe(200);
      return result.json();
    };
    const first = await save();
    expect(first).toMatchObject({ revision: 1, category: '旅行', label: input.label });
    expect(first).not.toHaveProperty('text');
    expect(await save()).toEqual(first);
    const changed = { ...input, text: 'The ferry leaves on Saturday.' };
    const second = await save(changed);
    expect(second.revision).toBe(2);
    expect(await save()).toEqual(first);
    const catalog = await (await request('materials')).json();
    expect(catalog.items).toEqual([second,first]);
    expect(JSON.stringify(catalog)).not.toContain('ferry');
    const read = async (id: string) => (await request('materials/' + id)).json();
    expect((await read(first.id)).material).toEqual(input);
    expect((await read(second.id)).material).toEqual(changed);
    for (const other of ['someone/en','private-user/ja']) {
      expect((await (await request('materials', undefined, other)).json()).items).toEqual([]);
      expect((await request('materials/' + first.id, undefined, other)).ok).toBe(false);
    }
    expect(service.library().items).toHaveLength(0);
    expect(service.pending().items).toHaveLength(0);
    expect(sent).toHaveLength(0);
  } finally { db.close(); }
});

it('rejects malformed or damaged originals without invoking the model', async () => {
  const { db, request, sent } = modelFixture();
  try {
    for (const patch of [{ category: 'x\nx' }, { url: 'https://example.org/?secret' }, { text: '   ' },
      { text: '语'.repeat(360000) }, { rights: null }, { text: 'bad\u0000input' }]) {
      expect((await request('materials', { ...input, ...patch })).status).toBe(400);
    }
    const saved = await (await request('materials', input)).json();
    db.run("UPDATE reading_materials SET body='damaged'");
    expect((await request('materials/' + saved.id)).ok).toBe(false);
    expect((await request('materials', input)).ok).toBe(false);
    expect(sent).toHaveLength(0);
  } finally { db.close(); }
});

it('excludes archived checks before opening and during a check, preserving previous submissions', async () => {
  const { readingChecks } = await import('../modules/learning-progress/assessment/reading-checks.js');
  const { service, db } = modelFixture();
  try {
    const remaining = service.profile().remaining;
    const save = (text: string) => service.archive({ ...input, rights: 'authorized', text });
    const seen = readingChecks[0]!.content.passage!;
    save(seen);
    expect(service.profile().remaining).toBe(remaining - 1);
    const paper = service.open({ mode: 'check', requestId: 'first' });
    expect(paper.items.some(q => q.passage === seen)).toBe(false);
    save(paper.items[0]!.passage!);
    await service.answer(paper.id, { answers: ['A','B','C'], assistance: 'declared-solo', revision: 0 }, 'submit');
    expect(service.profile().first.total).toBe(2);
    const later = save(paper.items[1]!.passage!);
    db.run("UPDATE reading_materials SET created_at=? WHERE id=?", [new Date(Date.now() + 1000).toISOString(), later.id]);
    expect(service.profile().first.total).toBe(2);
  } finally { db.close(); }
});
