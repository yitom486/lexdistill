import { test, expect } from 'bun:test';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { z } from 'zod';

const userId = 'student_web_01';

test('desktop vocabulary checks word identity, language, mastery and the saved task before acknowledging', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const sent: string[] = [];
  const pipe = desktopReviewPipe('a'.repeat(32), (line) => sent.push(line));
  repo.nativeDictionary = pipe.dictionary;
  function reply(action: string, data: unknown) {
    const line = sent.at(-1)!;
    const frame = z.object({ id: z.string() }).parse(JSON.parse(line.slice(line.indexOf('{'))));
    pipe.receive(
      '@review ' +
        JSON.stringify({ id: frame.id, study: { operation: 'studyDictionary', userId, action, data } })
    );
  }
  try {
    expect(await repo.getVocabularyById('other', 'ja', 'school')).toEqual({ ok: true, value: undefined });
    expect(sent).toHaveLength(0);
    const word = repo.getVocabularyById(userId, 'ja', 'school');
    expect(sent).toHaveLength(1);
    reply('word', { userId, language: 'ja', vocabularyId: 'cat', scope: {}, entries: [] });
    expect((await word).ok).toBeFalse();
    const resolved = repo.resolveTextbookWord(userId, 'row-a');
    reply('resolveWord', { textbookVocabularyId: 'row-b', word: { vocabularyId: 'school', language: 'ja' } });
    expect((await resolved).ok).toBeFalse();
    const mastery = repo.getVocabularyMasteryByJlpt(userId, 'ja');
    reply('mastery', { language: 'ja', rows: [{ jlpt: 'N5', total: 1, stable: 2 }] });
    expect((await mastery).ok).toBeFalse();
    const input = {
      target: { kind: 'global', vocabularyId: 'school' },
      language: 'ja',
      taskId: 'vl-one',
      sessionId: 'teach',
      content: { source: 'AI', explanation: '教室'.repeat(2000) },
    } as const;
    const save = repo.saveVocabularyLearning(userId, input);
    expect(sent).toHaveLength(4);
    reply('saveLearning', {
      language: 'ja',
      target: input.target,
      taskId: 'vl-two',
      version: 1,
      updatedAt: '2026-12-27T00:00:00.000Z',
    });
    const uncertain = await save;
    expect(!uncertain.ok && uncertain.error.code).toBe('E_DICTIONARY_UNCONFIRMED');
    pipe.close();
    const disconnected = await repo.saveVocabularyLearning(userId, input);
    expect(!disconnected.ok && disconnected.error.code).toBe('E_DICTIONARY_NOT_SENT');
  } finally {
    pipe.close();
    repo.getRawDb().close();
  }
});
