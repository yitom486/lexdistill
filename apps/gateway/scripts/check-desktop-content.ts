import assert from 'node:assert/strict';
import { z } from 'zod';
import { GeneratedQuestionSchema } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';

export async function checkContentHttp(base: string) {
  const api = desktopFixture(base);
  const content = (body: unknown) => api('learning/content/' + userId, body);
  const quiz = z.object({ questions: GeneratedQuestionSchema.array().nonempty() });
  for (const [language, weaknessSkillId] of [
    ['ja', 'jp.particle.ni_vs_de'],
    ['ko', 'ko.grammar.particle_eseo'],
    ['en', 'en.grammar.subjunctive'],
  ] as const) {
    const result = quiz.parse(
      await api('questions/' + userId + '/generate', { targetLanguage: language, count: 2, weaknessSkillId })
    );
    assert.equal(result.questions[0].testedSkillId, weaknessSkillId);
    assert(result.questions[0].id.startsWith('q_dyn_'));
    const generate = (collect: boolean) =>
      content({
        action: 'generate_writing_prompt',
        genre: 'translation',
        language,
        count: 3,
        difficulty: 4,
        collect,
      });
    for (const collect of [false, true]) {
      const writing = quiz
        .extend({
          writingPrompts: z.object({ id: z.string(), standardAnswer: z.string() }).array().length(3),
          collectionId: z.string().optional(),
        })
        .parse(await generate(collect));
      assert.equal(!!writing.collectionId, collect);
      if (collect) assert(writing.collectionId?.startsWith('pcol_content_'));
      writing.writingPrompts.forEach((p, i) => {
        assert.equal(p.id, writing.questions[i]?.id);
        assert.equal(p.standardAnswer, writing.questions[i]?.correctAnswer);
      });
    }
  }
  const d = quiz
    .extend({
      dictationItems: z.object({ id: z.string(), fullJapanese: z.string() }).array().nonempty(),
      collectionId: z.string(),
    })
    .parse(
      await content({
        action: 'generate_quiz',
        format: 'LISTENING_DICTATION',
        language: 'ja',
        count: 2,
        collect: true,
      })
    );
  assert.equal(d.questions[0].dictation?.fullJapanese, d.dictationItems[0].fullJapanese);
  assert.equal(d.questions[0].id, d.dictationItems[0].id);
}
