import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { backupExistingDatabase } from '../bootstrap/backup-database.js';

it('restores a standalone snapshot with pending drafts, frozen sources, excluded results and replay receipts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lexdistill-restore-'));
  const source = join(root, 'source.db');
  const target = join(root, '题库备份.db');
  let repo = new DrizzleLearnerRepository(source);
  try {
    const original = repo.assessment('student','en');
    const input = { label: 'Archive', rights: 'authorized' as const, url: null, format: 'json' as const,
      text: JSON.stringify([{ language: 'en', id: '1', type: 'fill', skillId: 'en.grammar.present',
        prompt: 'She ___ well.', answers: ['sings'], explanation: 'Third person.' }]) };
    original.commit(input, original.preview(input).token);
    const exam = { mode: 'exam' as const, requestId: 'exam', origins: [original.library().items[0]!.origins[0]!.id] };
    const draft = original.open(exam);
    const saved = await original.answer(draft.id, { answers: ['sin'], revision: 0, assistance: 'unknown' }, 'draft');
    const open = original.open({ mode: 'check', requestId: 'reading' });
    const submit = { answers: ['C', 'C', 'A'], revision: 0, assistance: 'declared-solo' as const };
    await original.answer(open.id, submit, 'submit');
    const decision = { requestId: 'bad', ordinal: 0, versionId: open.items[0]!.versionId, action: 'dispute' as const };
    const result = original.change(open.id, decision);
    const profile = original.profile();
    const snapshot = repo.practiceHistory('student','en');
    const counts = () => repo.getRawDb().query('SELECT * FROM study_activity_logs').all();
    const day = counts();
    expect(day).toHaveLength(1);
    expect(await backupExistingDatabase([source,target])).toBe(0);
    repo.getRawDb().close();
    for (const path of [source,target]) {
      repo = new DrizzleLearnerRepository(path);
      const active = repo.assessment('student','en');
      expect(active.open(exam)).toEqual(saved);
      expect(active.list()).toHaveLength(2);
      expect(active.change(open.id, decision)).toEqual(result);
      expect((await active.answer(open.id, submit, 'submit')).answers).toEqual(submit.answers);
      expect(counts()).toEqual(day);
      expect(active.profile()).toEqual(profile);
      expect(repo.practiceHistory('student','en')).toEqual(snapshot);
      expect(repo.getRawDb().query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(repo.getRawDb().query('PRAGMA foreign_key_check').all()).toEqual([]);
      repo.getRawDb().close();
    }
    repo = new DrizzleLearnerRepository(target);
    const restored = repo.assessment('student','en');
    const complete = await restored.answer(saved.id, { revision: 1, assistance: 'unknown', answers: ['sings'] }, 'submit');
    expect(complete).toMatchObject({ status: 'submitted', score: { earned: 1, possible: 1 } });
    expect(repo.practiceHistory('student','en').observations).toBe(3);
  } finally {
    repo.getRawDb().close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}, 30000);

it('reopens material review and replays the receipt from a backup without resending the excerpt', async () => {
  const { fakeTextModel, testModelChoice } = await import('./assessment-model-fixture.js');
  const root = await mkdtemp(join(tmpdir(), 'lex-material-'));
  const source = join(root, 'source.db');
  const backup = join(root, 'backup.db');
  let repo = new DrizzleLearnerRepository(source);
  try {
    const service = repo.assessment('user', 'en');
    const mock = fakeTextModel();
    const host = { signal: new AbortController().signal, select: async () => mock.adapter };
    const material = { label: 'Workshop', url: 'https://course.example/week1', rights: 'authorized' as const,
      type: 'fill' as const, text: 'The workshop begins at noon on Fridays.' };
    mock.control.output = JSON.stringify({ questions: [{
      content: { passage: null, skillId: 'en.reading.detail', level: null, type: 'fill',
        prompt: 'The workshop begins at ___.', answers: ['noon'], explanation: 'at noon 表示在中午。' },
      evidence: { kind: 'quote', quote: 'begins at noon' },
    }] });
    const input = { material, token: service.previewMaterial(material).token, requestId: 'excerpt',
      consent: true as const, model: testModelChoice };
    const { type: _type, ...fields } = material;
    const original = { ...fields, category: '讲座' };
    const heading = service.archive(original);
    const receipt = await service.generate(input, host);
    const pending = service.pending();
    expect(await backupExistingDatabase([source,backup])).toBe(0);
    repo.getRawDb().close();
    repo = new DrizzleLearnerRepository(backup);
    const restored = repo.assessment('user', 'en');
    expect(restored.archivedMaterial(heading.id).material).toEqual(original);
    expect(restored.archive(original)).toEqual(heading);
    expect(restored.pending()).toEqual(pending);
    expect(await restored.generate(input, host)).toEqual(receipt);
    expect(mock.sent).toHaveLength(1);
    restored.review({ requestId: 'approve', action: 'approve', versionId: receipt.versionIds[0]! });
    const origin = restored.library().items[0]!.origins[0]!;
    expect(origin.provenance.url).toBe(material.url);
    const paper = restored.open({ requestId: 'open', mode: 'practice', origins: [origin.id] });
    expect(paper.items[0]?.passage).toBe(material.text);
    const graded = await restored.answer(paper.id, { answers: ['noon'], revision: 0, assistance: 'assisted' }, 'submit');
    expect(graded).toMatchObject({ review: [{ correct: true, evidence: { quote: 'begins at noon' } }] });
    expect(repo.getRawDb().query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(repo.getRawDb().query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    repo.getRawDb().close();
    await rm(root, { recursive: true, force: true });
  }
});
