import assert from 'node:assert/strict';
import { z } from 'zod';
import { CoachPreviewSchema, FocusPreviewSchema } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';

// Executed in the temporary source sidecar. The model gateway is not called.
export async function checkAssessmentPreviews(base: string) {
  const { drizzleRepo: repo } = await import('../src/index.js');
  const api = desktopFixture(base);
  const revoke = z.object({ revoked: z.boolean() });
  for (const [language, studyGoal] of [
    ['en', 'IELTS'],
    ['ja', 'JLPT_N3'],
    ['ko', 'TOPIK_I'],
  ] as const) {
    const profile = await repo.updateLearnerProfile(userId, {
      targetLanguage: language,
      studyGoal,
      learnerLevel: 'ADVANCED',
    });
    if (!profile.ok) throw profile.error;
    const service = repo.assessment(userId, language);
    const path = 'assessment/' + userId + '/' + language + '/';
    if (language === 'en') {
      const open = service.open({ mode: 'check', requestId: 'check-desktop' });
      const data = { paperId: open.id };
      await api(path + 'coach-preview', data, 400);
      await service.answer(
        open.id,
        { answers: ['A', 'B', 'C'], revision: 0, assistance: 'declared-solo' },
        'submit'
      );
      const original = service.coachSnapshot(open.id);
      const native = await service.previewCoach(open.id);
      assert.deepEqual(native, original);
      const result = CoachPreviewSchema.parse(await api(path + 'coach-preview', data));
      assert.deepEqual(result.context, original.context);
      const grant = { token: result.token };
      assert.equal(revoke.parse(await api(path + 'focus-revoke', grant)).revoked, false);
      assert.equal(revoke.parse(await api(path + 'coach-revoke', grant)).revoked, true);
      assert.equal(revoke.parse(await api(path + 'coach-revoke', grant)).revoked, false);
    }
    const skillId = (language === 'ja' ? 'jp' : language) + '.reading.detail';
    const file = {
      label: 'not for the coach',
      rights: 'authorized' as const,
      url: null,
      format: 'json' as const,
      text: JSON.stringify([
        {
          id: 'q1',
          language,
          skillId,
          type: 'choice',
          level: 'B1',
          passage: 'Mira meets Theo at two.',
          prompt: 'When?',
          options: ['At two', 'At six'],
          answer: 'A',
          explanation: 'not-for-preview',
        },
      ]),
    };
    service.commit(file, service.preview(file).token);
    const origin = service.library().items.find((i) => i.skillId === skillId)?.origins[0];
    assert(origin);
    const p = service.open({ requestId: 'solo-' + language, mode: 'practice', origins: [origin.id] });
    await service.answer(p.id, { answers: ['B'], assistance: 'declared-solo', revision: 0 }, 'submit');
    const focus = { paperId: p.id, ordinal: 0 };
    const original = service.focusSnapshot(focus);
    const snapshot = await service.previewFocus(focus);
    assert.deepEqual(snapshot, original);
    const result = FocusPreviewSchema.parse(await api(path + 'focus-preview', focus));
    assert.deepEqual(result.context, original.context);
    assert(!JSON.stringify(result.context).includes('Mira'));
    await api(path + 'focus-preview', { paperId: p.id, ordinal: 1 }, 400);
    if (language !== 'en') await api('assessment/' + userId + '/en/focus-preview', focus, 400);
  }
}
