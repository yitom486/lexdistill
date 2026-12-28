import assert from 'node:assert/strict';
import { z } from 'zod';
import { ok } from '@lexdistill/shared';
import { VocabularyEntrySchema } from '@lexdistill/protocol';

const userId = 'student_web_01';
const vocabularyId = 'parity-word';
const language = 'ja';
const reading = (
  base: string,
  documentId: string,
  lessonId: string,
  lang: string,
  headword: string,
  kana = ''
) =>
  fetch(base + '/api/documents/' + userId + '/' + documentId + '/reading-exposures', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ language: lang, lessonId, terms: [{ headword, reading: kana }] }),
    signal: AbortSignal.timeout(7000),
  });

export async function checkVocabularyHttp(base: string) {
  const invented = await reading(base, 'ready-book', 'one', 'en', 'invented-word');
  assert.equal(invented.status, 400, await invented.text());
  const url = base + '/api/vocabulary/' + userId + '?lang=en&documentId=ready-book&chapterId=one';
  const response = await fetch(url, { signal: AbortSignal.timeout(7000) });
  const [entry] = VocabularyEntrySchema.array()
    .length(1)
    .parse(await response.json());
  assert.equal(entry?.word, 'harbor');
  assert.equal(entry?.learning?.explanation, '可作名词或动词。');
  assert.equal(entry?.sources[0]?.learning?.explanation, '本课指港口。');
  const post = () => reading(base, 'ready-book', 'one', 'en', 'harbor');
  assert.deepEqual(await (await post()).json(), { recorded: 1, skipped: false });
  assert.deepEqual(await (await post()).json(), { recorded: 0, skipped: true });
}

export async function checkVocabularyTools(base: string) {
  const { drizzleRepo: repo, gatewayServer } = await import('../src/index.js');
  const { DrizzleLearnerRepository } = await import('../src/infrastructure/drizzle-learner-repository.js');
  const path = process.env.LEXDISTILL_DB;
  assert(path && repo.nativeDictionary);
  const db = repo.getRawDb();
  const reference = new DrizzleLearnerRepository(path);
  const ctx = { userId, sessionId: 'teaching-check' };
  try {
    const row = db
      .query<{ id: string }, []>(
        "SELECT id FROM textbook_vocabulary WHERE vocabulary_id='parity-word' AND document_id='parity' AND chapter_id='a'"
      )
      .get();
    assert(row);
    const textbookVocabularyId = row.id;
    const card = () => db.query("SELECT id,fsrs FROM flashcards WHERE vocabulary_id='parity-word'").get();
    const before = card();
    assert(before);
    db.run("UPDATE global_vocabulary SET jlpt_level='N5' WHERE id='parity-word'");
    const found = await repo.resolveTextbookWord(userId, row.id);
    assert.deepEqual(found, ok({ vocabularyId, language }));
    assert.deepEqual(found, await reference.resolveTextbookWord(userId, row.id));
    assert.deepEqual(await repo.getVocabularyById(userId, 'en', vocabularyId), ok(undefined));
    const stats = await repo.getVocabularyMasteryByJlpt(userId, language);
    assert(stats.ok && stats.value.some((r) => r.jlpt === 'N5' && r.total >= 1));
    assert.deepEqual(stats, await reference.getVocabularyMasteryByJlpt(userId, language));

    for (const lesson of [false, true]) {
      const target = lesson ? { textbookVocabularyId } : { vocabularyId, language };
      const content = { source: 'AI', explanation: lesson ? '本课指早晨。' : '通用讲解。' };
      const outcome = await gatewayServer.vocabularyTurns.generate(ctx, target, async (prompt) => {
        assert(prompt.includes(vocabularyId));
        const context = await gatewayServer.toolRegistry.execute(
          'vocabulary.learning.context',
          { vocabularyId, language, ...target },
          ctx
        );
        if (!context.ok) throw context.error;
        const { task } = z.object({ task: z.object({ taskId: z.string().min(1) }) }).parse(context.value);
        const save = () =>
          gatewayServer.toolRegistry.execute(
            'vocabulary.learning.submit',
            { taskId: task.taskId, content },
            ctx
          );
        const replies = await Promise.all([save(), save()]);
        const success = replies.filter((r) => r.ok);
        assert.equal(success.length, 1, JSON.stringify(replies));
        const table = lesson ? 'textbook_vocabulary' : 'global_vocabulary';
        const stored = db
          .query(
            'SELECT learning_version AS version,learning_updated_at AS updatedAt FROM ' +
              table +
              ' WHERE id=?'
          )
          .get(lesson ? row.id : vocabularyId);
        assert(stored);
        assert.deepEqual(success[0], ok({ ...stored, vocabularyId }));
        return ok('saved');
      });
      assert.deepEqual(outcome, ok('saved'));
    }
    const entry = await repo.getVocabularyById(userId, language, vocabularyId);
    assert(entry.ok && entry.value);
    assert.equal(entry.value.learning?.explanation, '通用讲解。');
    assert.equal(entry.value.sources[0]?.learning?.explanation, '本课指早晨。');
    assert.deepEqual(entry, await reference.getVocabularyById(userId, language, vocabularyId));
    const scope = { documentId: 'parity', chapterId: 'a' };
    assert.deepEqual(
      await repo.listVocabulary(userId, language, scope),
      await reference.listVocabulary(userId, language, scope)
    );
    assert.deepEqual(card(), before);
    const post = (word: string) => reading(base, 'parity', 'a', language, word, 'あさ');
    assert.equal((await post('夜')).status, 400);
    assert.deepEqual(await (await post('朝')).json(), { recorded: 1, skipped: false });
    assert.deepEqual(await (await post('朝')).json(), { recorded: 0, skipped: true });
  } finally {
    reference.getRawDb().close();
  }
}
