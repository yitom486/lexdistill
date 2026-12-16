import { afterEach, describe, expect, it } from 'bun:test';
import type {
  AgentAdapter,
  AgentEvent,
  AgentInput,
  AgentSession,
  CreateSessionOptions,
} from '@lexdistill/agent-runtime';
import { QuizGradingResultSchema } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../../../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../../../runtime/gateway-runtime.js';
import { createPracticeRoutes } from '../http/practice-routes.js';
import { createTextbookPracticeRoutes } from '../http/textbook-practice-routes.js';

const repos: DrizzleLearnerRepository[] = [];
afterEach(() => {
  repos.splice(0).forEach((repo) => repo.getRawDb().close());
});

function createMockGrader(
  handler: (options: CreateSessionOptions, input: AgentInput) => AsyncIterable<AgentEvent>
): AgentAdapter {
  return {
    id: 'mock-subjective-grader',
    name: 'MockSubjectiveGrader',
    createSession: async (options: CreateSessionOptions) => {
      const session: AgentSession = {
        sessionId: options.sessionId,
        send: (input) => handler(options, input),
        submitToolResult: async () => ok(undefined),
        submitApproval: async () => ok(undefined),
        steer: async () => ok(undefined),
        interrupt: async () => ok(undefined),
        close: async () => ok(undefined),
      };
      return ok(session);
    },
    resumeSession: async () => err(new BusinessError('E_UNSUPPORTED', 'not supported', 'VALIDATION')),
  } as unknown as AgentAdapter;
}

describe('HTTP practice generation & subjective grading (Wave 3)', () => {
  it('POST /api/questions/:userId/generate routes through learning.content and persists questions', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const server = new GatewayServer(repo);
    const app = createPracticeRoutes({ repo, server, port: 0 });

    const response = await app.request('/api/questions/u_gen_http/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetLanguage: 'ja',
        weaknessSkillId: 'jp.particle.ni_vs_de',
        count: 1,
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      targetSkillId: string;
      questions: Array<{ id: string }>;
    };
    expect(body.targetSkillId).toBe('jp.particle.ni_vs_de');
    expect(body.questions.length).toBe(1);

    const saved = await repo.getQuestions('u_gen_http', undefined, 'ja');
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.value.some((q) => q.id === body.questions[0]!.id)).toBe(true);
    }
  });

  it('POST /api/questions/:userId/generate returns honest error when learning.content is missing (no fake fallback)', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const server = new GatewayServer(repo);
    server.toolRegistry.unregister('learning.content');
    const app = createPracticeRoutes({ repo, server, port: 0 });

    const response = await app.request('/api/questions/u_gen_missing/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: 'ja', count: 1 }),
    });

    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('E_TOOL_NOT_FOUND');
  });

  it('POST /api/practice/:userId/grade-subjective fails loudly with E_GRADING_MODEL_REQUIRED when unconfigured', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const server = new GatewayServer(repo);
    server.acpAdapterPool.getRuntimeOptions = async () => ({
      models: [],
      efforts: [],
      error: '未配置可用模型',
    });
    const app = createTextbookPracticeRoutes({ repo, server, port: 0 });

    const response = await app.request('/api/practice/u_no_model/grade-subjective', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: 'w_no_model',
        prompt: '翻译：在图书馆学习。',
        standardAnswer: '図書館で勉強します。',
        userSubmission: '図書館勉強します。',
        testedSkillId: 'jp.particle.ni_vs_de',
      }),
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('E_GRADING_MODEL_REQUIRED');
  });

  it('POST /api/practice/:userId/grade-subjective routes via TextbookGrading preview and records mistakes below 80', async () => {
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    let calls = 0;
    let scoreToReturn = 62;
    const adapter = createMockGrader(async function* (options) {
      calls++;
      const tool = options.tools![0]!;
      const saved = await tool.execute(
        {
          score: scoreToReturn,
          feedback: scoreToReturn < 80 ? '缺少地点格助词「で」。' : '表达自然地道。',
          suggestions: scoreToReturn < 80 ? ['动作发生的场所要用「で」。'] : ['继续保持。'],
          revisedAnswer: '図書館で勉強します。',
        },
        { userId: options.userId, sessionId: options.sessionId }
      );
      expect(saved.ok).toBe(true);
      yield { type: 'COMPLETED', finalText: 'done' };
    });
    const server = new GatewayServer(repo, adapter);
    const app = createTextbookPracticeRoutes({ repo, server, port: 0 });

    const input = {
      requestId: crypto.randomUUID(), language: 'ja', questionId: 'w_low', prompt: '翻译：在图书馆学习。',
      standardAnswer: '図書館で勉強します。', userSubmission: '図書館勉強します。',
      testedSkillId: 'jp.particle.ni_vs_de', model: 'chosen-test-model',
    };
    const send = (api: typeof app, extra = {}) => api.request('/api/practice/u_subj_http/grade-subjective', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...extra }),
    });
    const lowRes = await send(app);
    expect(lowRes.status).toBe(200);
    const lowBody = QuizGradingResultSchema.parse(await lowRes.json());
    expect(lowBody.isCorrect).toBe(false);
    expect(lowBody.score).toBe(62);
    expect(lowBody.mistakeRecorded).toBe(true);

    const reopened = createTextbookPracticeRoutes({ repo, server, port: 0 });
    expect(await (await send(reopened)).json()).toEqual(await (await send(app)).json());
    expect(calls).toBe(1);
    expect((await send(app, { userSubmission: 'changed' })).status).toBe(400);
    expect((await send(app, { language: 'ko' })).status).toBe(400);
    expect(calls).toBe(1);
    const mistakesRes = await repo.getMistakes('u_subj_http', { language: 'ja' });
    expect(mistakesRes.ok).toBe(true);
    if (mistakesRes.ok) {
      expect(mistakesRes.value.filter((m) => m.questionId === 'w_low')).toHaveLength(1);
    }

    const other = await repo.getMistakes('u_subj_http', { language: 'en' });
    expect(other.ok && other.value).toEqual([]);

    // 模拟错题事务失败，回执留在本地，重新请求只补写错题。
    const db = repo.getRawDb();
    db.exec("CREATE TEMP TRIGGER block_writing BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'test'); END");
    const retry = { requestId: crypto.randomUUID(), questionId: 'w_recovery' };
    expect((await send(app, retry)).ok).toBe(false);
    expect(calls).toBe(2);
    db.exec('DROP TRIGGER block_writing');
    const recovered = await send(reopened, retry);
    expect(recovered.ok).toBe(true);
    expect(await recovered.json()).toMatchObject({ requestId: retry.requestId, mistakeRecorded: true });
    expect(calls).toBe(2);
    const replay = { requestId: crypto.randomUUID(), questionId: 'concurrent' };
    const results = await Promise.all([send(app, replay), send(reopened, replay)]);
    expect(results.some(response => response.ok)).toBe(true);
    expect(calls).toBe(3);
    expect(db.query("SELECT COUNT(*) AS n FROM mistakes WHERE question_id='concurrent'").get()).toEqual({ n: 1 });

    scoreToReturn = 92;
    const highRes = await app.request('/api/practice/u_subj_http/grade-subjective', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: 'w_high',
        prompt: '翻译：在图书馆学习。',
        standardAnswer: '図書館で勉強します。',
        userSubmission: '図書館で勉強します。',
        testedSkillId: 'jp.particle.ni_vs_de',
        model: 'chosen-test-model',
      }),
    });
    expect(highRes.status).toBe(200);
    const highBody = QuizGradingResultSchema.parse(await highRes.json());
    expect(highBody.isCorrect).toBe(true);
    expect(highBody.score).toBe(92);
    expect(highBody.mistakeRecorded).toBe(false);
  });
});
