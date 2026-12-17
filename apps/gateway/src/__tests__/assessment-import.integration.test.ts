import { expect, it } from 'bun:test';
import { AssessmentLibrarySchema, QuestionPreviewSchema, type QuestionFile } from '@lexdistill/protocol';
import { assessmentFixture } from './assessment-fixture.js';

const choice = {
  id: 'r1', language: 'en', skillId: 'en.reading.detail', type: 'choice',
  passage: 'Mina left at seven.', prompt: 'When did Mina leave?', options: ['At seven', 'At eight'],
  answer: 'A', explanation: 'The text says at seven.',
};
const fill = { id: 'f1', language: 'en', skillId: 'en.grammar.present', type: 'fill',
  prompt: 'He ___ here.', answers: ['is', 'lives'], explanation: 'Use a third-person singular verb.' };
const file = (rows: object[], label = 'My library'): QuestionFile => ({
  label, url: 'https://example.org/lesson', format: 'json', rights: 'authorized', text: JSON.stringify(rows),
});

it('previews file errors without storing partial results or trusting cross-language content', async () => {
  const { db, request } = assessmentFixture();
  try {
    const input = file([choice, { ...fill, answers: [] }, { ...choice, id: 'bad', options: ['yes','ｙｅｓ'] },
      { ...fill, language: 'ja' }, { ...choice, id: 'x', answer: 'Z' }, choice, { ...choice, id: 'other', state: 'approved' }]);
    const preview = QuestionPreviewSchema.parse(await (await request('import/preview', input)).json());
    expect(preview.lines.map(l => l.status)).toEqual(['add','invalid','invalid','invalid','invalid','invalid','invalid']);
    expect(preview.invalid).toBe(6);
    expect((await request('import/commit', { ...input, token: preview.token })).status).toBe(400);
    expect(db.query('SELECT count(*) AS n FROM assessment_origins').get()).toEqual({ n: 0 });
    for (const update of [{ rights: 'unknown' }, { url: 'https://me:secret@example.org/a' }, { url: 'http://example.org/a' },
      { url: 'https://example.org/a?token=secret' }, { text: '坏'.repeat(350000) }, { text: 'not JSON' },
      { text: '[]' }, { text: JSON.stringify(Array(501).fill(choice)) }, { format: 'csv', text: 'id,id\n1,2' }]) {
      expect((await request('import/preview', { ...input, ...update })).status).toBe(400);
    }
    const csv = { ...input, format: 'csv', text: '\uFEFFid,language,type,skillId,prompt,A,B,answer,explanation\r\n' +
      'a1,en,choice,en.grammar.present,"She, too, ___ here.",is,are,A,"The subject is\nsingular."\r\n' +
      'a2,en,fill,en.vocabulary.food,"I like ""green"" ___",,,tea,A drink.' };
    const clean = QuestionPreviewSchema.parse(await (await request('import/preview', csv)).json());
    expect(clean.lines.map(l => l.status)).toEqual(['add','add']);
    expect((await request('import/commit', { ...csv, token: clean.token })).ok).toBe(true);
    expect((await request('import/preview', { ...csv, text: csv.text + '\n"unclosed' })).status).toBe(400);
  } finally { db.close(); }
});

it('imports once, joins sources, freezes the original exam and makes revised material available offline', async () => {
  const { db, request, paper, repo } = assessmentFixture();
  try {
    async function preview(input: QuestionFile) {
      return QuestionPreviewSchema.parse(await (await request('import/preview', input)).json());
    }
    const list = async () => AssessmentLibrarySchema.parse(await (await request('library')).json()).items;
    const input = file([choice, fill]);
    const p = await preview(input);
    expect(p.changes).toBe(2);
    expect(await list()).toEqual([]);
    const commit = { ...input, token: p.token };
    expect((await request('import/commit', { ...commit, label: 'changed' })).status).toBe(400);
    expect((await request('import/commit', commit, 'other/en')).status).toBe(400);
    db.run("CREATE TRIGGER fail_import BEFORE INSERT ON assessment_origins WHEN NEW.external_id='f1' BEGIN SELECT RAISE(ABORT,'test'); END");
    expect((await request('import/commit', commit)).ok).toBe(false);
    expect(db.query('SELECT count(*) AS n FROM assessment_versions').get()).toEqual({ n: 0 });
    db.run('DROP TRIGGER fail_import');
    expect(await (await request('import/commit', commit)).json()).toMatchObject({ created: 2, skipped: 0 });
    expect(await (await request('import/commit', commit)).json()).toMatchObject({ created: 0, skipped: 2 });
    expect((await preview(input)).lines.map(l => l.status)).toEqual(['duplicate','duplicate']);
    const conflict = await preview(file([{ ...choice, answer: 'B' }], 'Other publisher'));
    expect(conflict.lines[0]?.status).toBe('invalid');
    expect(conflict.lines[0]?.message).toContain('答案冲突');
    const second = file([fill], 'Second source');
    const p2 = await preview(second);
    expect(p2.lines[0]?.status).toBe('link');
    expect((await request('import/commit', { ...second, token: p2.token })).ok).toBe(true);
    const bank = await list();
    expect(bank).toHaveLength(2);
    expect(bank.find(item => item.type === 'fill')!.origins).toHaveLength(2);
    expect(JSON.stringify(bank)).not.toContain('singular verb');
    const origins = ['choice','fill'].map(kind => bank.find(item => item.type === kind)!.origins[0].id);
    const exam = { requestId: 'exam', mode: 'exam', origins };
    expect((await request('papers', exam, 'other/en')).status).toBe(400);
    expect((await request('papers', { ...exam, origins: [...origins, origins[0]] })).status).toBe(400);
    const original = await paper('papers', exam);
    expect(original.items[0]?.sourceRevision).toBe(1);
    expect(JSON.stringify(original)).not.toContain('singular verb');
    const revised = file([{ ...choice, prompt: 'When did she leave?', options: ['At nine', 'At seven'], answer: 'B' }]);
    const rev = await preview(revised);
    expect(rev.lines[0]?.status).toBe('revision');
    expect((await request('import/commit', { ...revised, token: rev.token })).ok).toBe(true);
    expect((await preview(input)).lines[0]?.status).toBe('historical');
    expect((await request('papers', { ...exam, requestId: 'stale' })).status).toBe(400);
    expect(await paper('papers/' + original.id)).toEqual(original);
    const submitted = await paper('papers/' + original.id + '/submit',
      { revision: 0, answers: ['A', ' LIVES '], assistance: 'unknown' });
    expect(submitted).toMatchObject({ review: [{ correct: true }, { correct: true }] });
    const newId = (await list()).find(item => item.type === 'choice')!.origins[0].id;
    expect((await request('import/commit', commit)).ok).toBe(true);
    expect((await list()).find(item => item.type === 'choice')!.origins[0].id).toBe(newId);
    const practice = await paper('papers', { requestId: 'practice', origins: [newId], mode: 'practice' });
    expect(practice.items[0]?.sourceRevision).toBe(2);
    expect(practice.items[0]?.prompt).toBe('When did she leave?');
    expect(repo.assessment('tester', 'en').profile().first.total).toBe(0);
    expect(repo.practiceHistory('tester', 'en').observations).toBe(2);
    expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  } finally { db.close(); }
});
