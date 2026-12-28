import assert from 'node:assert/strict';
import { z } from 'zod';
import { ReadingPassageSetSchema } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';

export async function checkCurriculumHttp(base: string) {
  const api = desktopFixture(base);
  for (const [kind, language, scriptType] of [
    ['kana', 'ja', 'HIRAGANA'],
    ['hangul', 'ko', 'CONSONANT'],
  ] as const) {
    const rows = z
      .object({ id: z.string(), type: z.string() })
      .array()
      .min(2)
      .parse(await api('curriculum/' + kind));
    const row = rows.find((x) => x.type === (language === 'ja' ? 'SEION' : 'CONSONANT'))!;
    const selected = z
      .object({ id: z.string(), type: z.literal(row.type) })
      .array()
      .min(1)
      .parse(await api('curriculum/' + kind + '?type=' + row.type));
    assert(selected.some((r) => r.id === row.id));
    const practice = 'curriculum/' + kind + '/practice/' + userId;
    const entry = { [kind + 'Id']: row.id, scriptType, isCorrect: false, requestId: 'desktop-' + kind };
    await api(practice, { ...entry, isCorrect: 'false' }, 400);
    const receipt = await api(practice, entry);
    assert.deepEqual(await api(practice, entry), receipt);
    await api(practice, { ...entry, isCorrect: true }, 400);
    if (language === 'ja') {
      const queue = await api(
        'curriculum/kana/queue/' + userId + '?kanaIds=' + encodeURIComponent(row.id) + '&limit=1'
      );
      assert.deepEqual(queue, [
        z.array(z.unknown()).parse(await api('curriculum/kana?type=' + row.type))[
          selected.findIndex((x) => x.id === row.id)
        ],
      ]);
    }
    const words = await api('learning/content/' + userId, {
      action: 'generate_' + kind + '_words',
      count: 2,
      language,
    });
    z.object({
      [kind + 'Words']: z.object({ entryId: z.string(), audioText: z.string() }).array().min(1).max(2),
    }).parse(words);
  }
  const lessons = 'lessons/' + userId;
  const [{ skillId }] = z
    .object({ skillId: z.string() })
    .array()
    .nonempty()
    .parse(await api(lessons + '?lang=ja'));
  const mark = await api(lessons + '/complete', { skillId });
  assert.deepEqual(await api(lessons + '/complete', { skillId }), mark);
  assert.deepEqual(await api(lessons + '?lang=ko'), []);
  for (const language of ['EN', 'KO', 'JA'] as const) {
    const request = { language, origin: 'ai', difficulty: 3, requestId: crypto.randomUUID() };
    const path = 'reading/generate/' + userId;
    const entry = ReadingPassageSetSchema.parse(await api(path, request));
    assert.equal(entry.id, 'read_ai_' + request.requestId);
    assert.deepEqual(ReadingPassageSetSchema.parse(await api(path, request)), entry);
    await api(path, { ...request, topic: 'replacement' }, 400);
    assert.equal(entry.language, language);
    assert(entry.questions.length && entry.sourceKind === 'local_template');
    const rows = ReadingPassageSetSchema.array().parse(
      await api('reading/sets/' + userId + '?lang=' + language + '&origin=ai')
    );
    assert(rows.every((r) => r.language === language && r.origin === 'ai'));
    assert.deepEqual(
      rows.find((r) => r.id === entry.id),
      entry
    );
  }
}
