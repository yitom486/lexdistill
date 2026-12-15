import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { GeneratedQuestionSchema } from '@lexdistill/protocol';
import { BusinessError, err } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { createPracticeRoutes } from '../modules/practice/http/practice-routes.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';

describe('自适应出题的持久化边界', () => {
  let repo: DrizzleLearnerRepository;
  let server: GatewayServer;
  beforeEach(async () => {
    repo = new DrizzleLearnerRepository(':memory:');
    server = new GatewayServer(repo);
    expect((await repo.completeLesson('learner', 'jp.particle.ni_vs_de')).ok).toBe(true);
  });
  afterEach(() => repo.getRawDb().close());

  function request(method: 'GET' | 'POST') {
    const app = createPracticeRoutes({ repo, server, port: 0 });
    return method === 'GET'
      ? app.request('/api/questions/learner?lang=ja')
      : app.request('/api/questions/learner/generate', {
          method, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetLanguage: 'ja', count: 1, weaknessSkillId: 'jp.particle.ni_vs_de' }),
        });
  }

  for (const method of ['GET', 'POST'] as const) {
    it(method + ' 只调用一次题库写入，保留学习者、语种和题目难度', async () => {
      const save = spyOn(repo, 'saveQuestions');
      const response = await request(method);
      expect(response.status).toBe(200);
      const body = await response.json();
      if (method === 'GET') {
        expect(Array.isArray(body)).toBe(true);
      } else {
        expect(body).toMatchObject({ targetSkillId: 'jp.particle.ni_vs_de', questions: [expect.any(Object)] });
      }
      expect(save).toHaveBeenCalledTimes(1);
      const [questions] = save.mock.calls[0]!;
      expect(questions.length).toBeGreaterThan(0);
      for (const question of questions) {
        expect(question).toMatchObject({ userId: 'learner', language: 'ja' });
        expect(question.difficulty).toBe(GeneratedQuestionSchema.parse(question).difficultyTier);
      }
      const saved = await repo.getQuestions('learner', undefined, 'ja');
      expect(saved.ok && saved.value.length).toBe(questions.length);
    });

    it(method + ' 工具缺失时明确失败，不生成备用题', async () => {
      server.toolRegistry.unregister('learning.content');
      const response = await request(method);
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ error: { code: 'E_TOOL_NOT_FOUND' } });
    });

    it(method + ' 写入失败时不返回成功', async () => {
      spyOn(repo, 'saveQuestions').mockResolvedValue(err(new BusinessError('E_TEST_WRITE', '写入失败', 'DATABASE')));
      const response = await request(method);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: { code: 'E_TEST_WRITE' } });
    });
  }
});
