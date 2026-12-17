import { expect, it } from 'bun:test';
import {
  MaxQuestionFileBytes, QuestionPreviewSchema, type AssessmentSyllabus, type QuestionFile,
} from '@lexdistill/protocol';
import { assessmentFixture } from './assessment-fixture.js';

const header = 'id,language,type,skillId,level,passage,prompt,A,B,answer,explanation';
const skill = 'en.reading.detail';
function row(i: number) {
  return [i, 'en', 'choice', skill, 'B1', 'The number is ' + i + '.', 'What number is it?', i, i + 1, 'A', '依据原文。'].join(',');
}
const file: QuestionFile = { format: 'csv', url: null, label: '容量试卷', rights: 'original', text: '' };

it('imports a full-size UTF-8 bank, consumes all 500 distinct materials and reconciles the last page', async () => {
  const { request, repo, db } = assessmentFixture();
  try {
    const service = repo.assessment('tester', 'en');
    const rows = Array.from({ length: 500 }, (_, i) => row(i));
    const csv = [header, ...rows].join('\r\n');
    const extraBytes = MaxQuestionFileBytes - new TextEncoder().encode(csv).byteLength;
    const each = Math.floor(extraBytes / rows.length);
    const padded = rows.map((line, i) => line.replace('The number', 'X'.repeat(each + Number(i < extraBytes % rows.length)) + 'The number'));
    const input = { ...file, text: [header, ...padded].join('\r\n') };
    expect(new TextEncoder().encode(input.text).length).toBe(MaxQuestionFileBytes);
    for (const text of [csv + '\r\n' + row(500), input.text + '字']) {
      expect((await request('import/preview', { ...file, text })).status).toBe(400);
    }
    const res = await request('import/preview', input);
    expect(res.status).toBe(200);
    const preview = QuestionPreviewSchema.parse(await res.json());
    expect(preview).toMatchObject({ changes: 500, invalid: 0 });
    expect(service.library().items).toHaveLength(0);
    const commit = { ...input, token: preview.token };
    expect(await (await request('import/commit', commit)).json()).toMatchObject({ created: 500, skipped: 0 });
    expect(await (await request('import/commit', commit)).json()).toMatchObject({ created: 0, skipped: 500 });
    const syllabus: AssessmentSyllabus = {
      language: 'en', title: '容量试卷', source: '本机合成', version: '1', materials: 'unopened',
      rows: [{ count: 50, points: 100, type: 'choice', level: 'B1', skillId: skill }],
    };
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const coverage = service.coverage(syllabus);
      expect(coverage.missing).toBe(0);
      const paper = service.open({ mode: 'exam', requestId: 'page-' + i, coverageToken: coverage.token, syllabus });
      expect(paper).not.toHaveProperty('review');
      for (const item of paper.items) seen.add(item.externalId);
      const answer = { answers: paper.items.map(() => 'A'), revision: 0, assistance: 'declared-solo' as const };
      const score = await service.answer(paper.id, answer, 'submit');
      expect(score).toMatchObject({ status: 'submitted', score: { earned: 5000, possible: 5000 } });
      expect(await service.answer(paper.id, answer, 'submit')).toEqual(score);
    }
    expect(seen.size).toBe(500);
    expect(service.coverage(syllabus).missing).toBe(50);
    const history = repo.practiceHistory('tester', 'en', 10, 490);
    expect(history.entries).toHaveLength(10);
    expect(history.observations).toBe(500);
    expect(history.groups[0]?.conditions?.soloNew).toEqual({ correct: 500, total: 500 });
    expect(service.library().items.every(v => v.practiceCount === 1)).toBe(true);
    expect(service.profile().estimate).toBeNull();
    expect(repo.practiceHistory('other', 'en').observations).toBe(0);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  } finally { db.close(); }
}, 25_000);

it('rejects unreadable source labels and item ids at preview without losing the rest of a batch', async () => {
  const { request, repo, db } = assessmentFixture();
  try {
    const input = { ...file, text: [header, row(1), 'bad\0id' + row(2).slice(1)].join('\n') };
    for (const label of ['bad\0label', 'broken\ud800']) {
      expect((await request('import/preview', { ...input, label })).status).toBe(400);
    }
    const valid = { ...input, label: '题组 🍎', text: [header, '题🍎' + row(3).slice(1)].join('\n') };
    expect(await (await request('import/preview', valid)).json()).toMatchObject({ changes: 1, invalid: 0 });
    const preview = QuestionPreviewSchema.parse(await (await request('import/preview', input)).json());
    expect(preview.lines.map(l => l.status)).toEqual(['add','invalid']);
    expect((await request('import/commit', { ...input, token: preview.token })).status).toBe(400);
    expect(repo.assessment('tester', 'en').library().items).toHaveLength(0);
  } finally { db.close(); }
});
