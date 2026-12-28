import { test, expect } from 'bun:test';
import { desktopReviewPipe } from '../bootstrap/desktop-review.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { createCurriculumRoutes } from '../modules/curriculum/http/curriculum-routes.js';

const userId = 'student_web_01';

test('字符练习拒绝字符串布尔值和跨语种脚本，写入前校验请求编号', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo);
  const app = createCurriculumRoutes({ repo, server, port: 0 });
  try {
    const kana = await repo.getCurriculumKana();
    if (!kana.ok) throw kana.error;
    const input = { kanaId: kana.value[0]!.id, isCorrect: false };
    for (const wrong of [{ isCorrect: 'false' }, { scriptType: 'VOWEL' }, { requestId: 'get/it' }]) {
      const res = await app.request('/api/curriculum/kana/practice/' + userId, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...input, ...wrong }),
      });
      expect(res.status).toBe(400);
    }
  } finally {
    await server.telemetry.shutdown();
    repo.getRawDb().close();
  }
});

test('桌面课程必须收到同档案、同题、同范围回执，失败不在 Gateway 二次落库', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const frames: { id: string; input: unknown }[] = [];
  const pipe = desktopReviewPipe('b'.repeat(32), (line) =>
    frames.push(JSON.parse(line.slice(line.indexOf('{'))))
  );
  repo.nativeStudy = pipe.study;
  const reply = (study: unknown) =>
    pipe.receive('@review ' + JSON.stringify({ id: frames.shift()!.id, study }));
  try {
    const q = repo.getAdaptiveKanaQueue(userId, { limit: 2 });
    expect(frames[0]?.input).toMatchObject({
      operation: 'studyCurriculum',
      userId,
      query: { action: 'queue' },
    });
    reply({ userId, request: { types: [], limit: 1, scriptType: 'HIRAGANA' }, items: [] });
    expect((await q).ok).toBeFalse();
    const a = repo.recordHangulPractice(userId, 'g', false, 'CONSONANT');
    expect(frames[0]?.input).toMatchObject({ userId, query: { action: 'drill', language: 'ko' } });
    reply({
      userId,
      language: 'ko',
      answer: { itemId: 'other', scriptType: 'CONSONANT', isCorrect: false, requestId: 'm' },
      success: true,
      proficiency: 0.2,
    });
    expect((await a).ok).toBeFalse();
    const rows = repo.listLessons(userId, 'ja');
    reply({ userId: 'other', language: 'ja', data: [] });
    expect((await rows).ok).toBeFalse();
    expect((await repo.listLessons('foreign', 'ja')).ok).toBeTrue();
    pipe.close();
    expect((await repo.getCurriculumKana()).ok).toBeFalse();
    expect((await repo.completeLesson(userId, 'jp.grammar')).ok).toBeFalse();
    expect(frames.length).toBe(0);
  } finally {
    pipe.close();
    repo.getRawDb().close();
  }
});
