import { afterEach, expect, it } from 'bun:test';
import { TextbookASTSchema } from '@lexdistill/document-model';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { McpChapterScope } from '../mcp/textbook-mcp-scope.js';
import { submitRequired } from './textbook-pipeline-fixtures.js';

let repo: DrizzleLearnerRepository;
afterEach(() => repo?.getRawDb().close());
it('MCP exercise tool persists all eight shapes, actual difficulty and optional writing reference; rejects invalid batches atomically', async () => {
  repo = new DrizzleLearnerRepository(':memory:');
  await repo.seedTextbookTocSkeleton({ userId: 'u', documentId: 'b', title: 'Book', language: 'ja', entries: [{ id: 'c', title: 'Chapter', level: 'lesson', startPage: 1 }] });
  const scope = new McpChapterScope(repo, {
    userId: 'u', documentId: 'b', lessonId: 'c', assignmentId: 'a', allowAiExercises: true,
  });
  const binding = scope.submission;
  let rpcId = 0;
  const submit = (raw: unknown) => binding.execute('exercises', raw, ++rpcId);
  const items = [
    { type: 'CHOICE', prompt: 'Choose', options: ['a', 'b'], answer: 'a' },
    { type: 'MULTI_CHOICE', prompt: 'Select', options: ['a', 'b', 'c'], answer: ['a', 'c'] },
    { type: 'FILL_BLANK', prompt: 'Two blanks', answer: ['の', 'は'] },
    { type: 'ORDERING', prompt: 'Repeated words', options: ['a', 'b', 'a'], answer: ['a', 'a', 'b'] },
    { type: 'MATCHING', prompt: 'Reuse right', left: ['a', 'b'], right: ['x'], answer: [{ left: 'a', right: 'x' }, { left: 'b', right: 'x' }] },
    { type: 'TRANSLATION', prompt: 'Translate', answer: '参考表达', gradingNotes: 'Evaluate equivalent expressions' },
    { type: 'SHORT_ANSWER', prompt: 'Explain', gradingNotes: 'Explain the distinction' },
    { type: 'WRITING', prompt: 'Introduce yourself', gradingNotes: 'Identity, interests and coherence' },
  ].map((item, index) => ({ ...item, difficultyTier: index % 5 + 1, difficultyReason: `Controlled estimate for ${item.type}` }));
  const saved = await submit({ items, source: 'AI' });
  expect(saved.ok && saved.value).toMatchObject({ kind: 'exercises', status: 'staged' });
  expect((await submit({ items, source: 'AI' })).ok).toBe(true);
  expect(repo.getRawDb().query('SELECT count(*) AS n FROM textbook_exercise_items').get()).toEqual({ n: 0 });
  for (const invalid of [
    { ...items[0], difficultyTier: 0 }, { ...items[0], difficultyTier: 2.5 },
    { ...items[0], difficultyReason: '' }, { ...items[0], difficultyTier: undefined },
    { ...items[3], answer: ['a', 'b', 'b'] }, { ...items[2], answer: undefined },
    { ...items[7], gradingNotes: undefined }, { ...items[7], id: 'model-id' },
  ]) {
    expect((await submit({ items: [{ ...items[0], prompt: 'Must roll back' }, invalid] })).ok).toBe(false);
    expect(repo.getRawDb().query('SELECT count(*) AS n FROM textbook_exercise_items').get()).toEqual({ n: 0 });
  }
  expect((await submit({ items, source: 'AI' })).ok).toBe(true);
  await submitRequired((raw, kind) => binding.execute(kind, raw, ++rpcId), ['exercises']);
  expect((await binding.persist()).ok).toBe(true);
  const rows = repo.getRawDb().query<{ type: string; answer_json: string | null; difficulty_tier: number }, []>('SELECT type,answer_json,difficulty_tier FROM textbook_exercise_items ORDER BY ord').all();
  expect(rows).toHaveLength(8);
  expect(rows[2]!.answer_json).toBe('["の","は"]');
  expect(rows[3]!.answer_json).toBe('["a","a","b"]');
  expect(rows[7]!.answer_json).toBeNull();
  const doc = await repo.getDocumentById('b'); if (!doc.ok) throw doc.error;
  const read = TextbookASTSchema.parse(JSON.parse(doc.value!.astJson!)).lessons[0]!.learningContent!.exercises;
  expect(read[7]).toMatchObject({ type: 'WRITING', difficultyTier: 3, gradingNotes: 'Identity, interests and coherence' });
  expect(read[7]!.answer).toBeUndefined();
  scope.revoke();
  const late = await submit({ items });
  expect(late.ok ? '' : late.error.code).toBe('E_SUBMISSION_SCOPE_INVALID');
});
