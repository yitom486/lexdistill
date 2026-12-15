import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { GeneratedQuestionSchema, WsEventTypes } from '@lexdistill/protocol';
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

  function http() {
    return createPracticeRoutes({ repo, server, port: 0 }).request('/api/questions/learner?lang=ja');
  }

  function ws() {
    return server.handleClientMessage({
      version: '1.0', id: 'generate', sessionId: 'quiz-test',
      type: WsEventTypes.CLIENT_QUIZ_GENERATE, timestamp: Date.now(),
      payload: { userId: 'learner', targetLanguage: 'ja', count: 1 },
    });
  }

  for (const transport of ['HTTP', 'WS']) {
    it(transport + ' 只调用一次题库写入，保留学习者、语种和题目难度', async () => {
      const save = spyOn(repo, 'saveQuestions');
      if (transport === 'HTTP') {
        expect((await http()).status).toBe(200);
      } else {
        expect((await ws()).ok).toBe(true);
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
  }

  it('工具缺失时 HTTP 和 WS 都明确失败，不生成备用题', async () => {
    server.toolRegistry.unregister('learning.content');
    const response = await http();
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: 'E_TOOL_NOT_FOUND' } });
    expect(await ws()).toMatchObject({ ok: false, error: { code: 'E_TOOL_NOT_FOUND' } });
  });

  it('写入失败时两个入口都不返回成功', async () => {
    spyOn(repo, 'saveQuestions').mockResolvedValue(err(new BusinessError('E_TEST_WRITE', '写入失败', 'DATABASE')));
    const response = await http();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: 'E_TEST_WRITE' } });
    expect(await ws()).toMatchObject({ ok: false, error: { code: 'E_TEST_WRITE' } });
  });
});
