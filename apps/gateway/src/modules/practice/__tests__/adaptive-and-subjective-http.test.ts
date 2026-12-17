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
    let calls = 0;
    const server = new GatewayServer(repo, createMockGrader(async function* () {
      calls++;
      yield { type: 'COMPLETED', finalText: 'not a grade' };
    }));
    server.acpAdapterPool.getRuntimeOptions = async () => ({
      models: [{ value: 'not-authorized', label: '未选择的模型' }], efforts: [],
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

    expect(calls).toBe(0);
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
    const send = (api: typeof app, { verifyOnly, ...extra }: Record<string, unknown> = {}) =>
      api.request('/api/practice/u_subj_http/grade-subjective' + (verifyOnly ? '/receipt' : ''), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, ...extra }),
    });
    const checked = await send(app, { verifyOnly: true });
    expect(await checked.json()).toEqual({ status: 'absent', requestId: input.requestId });
    expect(calls).toBe(0);
    expect(repo.getRawDb().query('SELECT COUNT(*) AS n FROM writing_receipts').get()).toEqual({ n: 0 });
    const unknown = { requestId: crypto.randomUUID(), language: undefined, testedSkillId: 'general' };
    expect((await send(app, unknown)).status).toBe(400);
    expect(calls).toBe(0);
    const lowRes = await send(app);
    expect(lowRes.status).toBe(200);
    const lowBody = QuizGradingResultSchema.parse(await lowRes.json());
    expect(lowBody.isCorrect).toBe(false);
    expect(lowBody.score).toBe(62);
    expect(lowBody.mistakeRecorded).toBe(true);

    const reopened = createTextbookPracticeRoutes({ repo, server, port: 0 });
    expect(await (await send(reopened, { verifyOnly: true })).json()).toEqual(await (await send(app)).json());
    expect((await send(reopened, { verifyOnly: true, model: 'changed-model' })).status).toBe(400);
    expect((await send(reopened, { verifyOnly: true, requestId: undefined })).status).toBe(400);
    expect(calls).toBe(1);
    expect((await send(app, { userSubmission: 'changed' })).status).toBe(400);
    expect((await send(app, { language: 'ko' })).status).toBe(400);
    expect(calls).toBe(1);
    const history = () => repo.practiceHistory('u_subj_http', 'ja');
    const first = history();
    expect(first).toMatchObject({
      algorithmVersion: '1.6.0', observations: 1,
      entries: [{
        source: 'writing', skillId: 'jp.particle.ni_vs_de', seen: 'unknown', assistance: 'unknown',
        correct: null, round: null, total: 1, grading: 'model',
        writing: { score: 62, modelId: input.model, rubricVersion: 'textbook-grade-v1' },
      }],
      groups: [{
        source: 'writing', model: 1, firstRecorded: { total: 0 }, repeated: { total: 0 }, uncertain: { total: 0 },
      }],
    });
    expect(JSON.stringify(first)).not.toMatch(/图书馆|図書館|地点格助词|w_low/);
    expect(JSON.stringify(first)).not.toContain(input.requestId);
    expect(repo.practiceHistory('u_subj_http', 'en').observations).toBe(0);
    expect(repo.practiceHistory('other', 'ja').observations).toBe(0);
    expect((await send(app, { requestId: crypto.randomUUID(), testedSkillId: 'en.writing' })).status).toBe(400);
    expect((await send(app, { requestId: crypto.randomUUID(), testedSkillId: '  ' })).status).toBe(400);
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
    expect(history()).toEqual(first);
    db.exec('DROP TRIGGER block_writing');
    const recovered = await send(reopened, { ...retry, verifyOnly: true });
    expect(recovered.ok).toBe(true);
    expect(await recovered.json()).toMatchObject({ requestId: retry.requestId, mistakeRecorded: true });
    expect(calls).toBe(2);
    expect(history().observations).toBe(2);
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
    expect(history().observations).toBe(4);
    expect(history().groups[0]?.model).toBe(4);
    expect(history().entries.map(e => e.writing?.score).sort()).toEqual([62, 62, 62, 92]);

    // 写入元数据出现异常时，不能存在一半的评分，原请求仍应挡住重复付费。
    const broken = { requestId: crypto.randomUUID() };
    db.exec("CREATE TEMP TRIGGER block_meta BEFORE INSERT ON writing_grade_context BEGIN SELECT RAISE(ABORT,'test'); END");
    expect((await send(app, broken)).ok).toBe(false);
    db.exec('DROP TRIGGER block_meta');
    expect(db.query('SELECT grade_json,completed FROM writing_receipts WHERE request_id=?').get(broken.requestId))
      .toEqual({ grade_json: null, completed: 0 });
    expect((await send(reopened, broken)).ok).toBe(false);
    expect(calls).toBe(5);
    expect(history().observations).toBe(4);

    // 模拟旧回执以及本机数据损坏。旧回执仍可核对，损坏必须阻止误用。
    db.query('DELETE FROM writing_grade_context WHERE request_id=?').run(input.requestId);
    expect((await send(reopened, { verifyOnly: true })).ok).toBe(true);
    expect(history().observations).toBe(3);
    db.query("UPDATE writing_grade_context SET model_id='changed' WHERE request_id=?").run(retry.requestId);
    expect(() => history()).toThrow('无法核验');
    expect((await send(reopened, { ...retry, verifyOnly: true })).ok).toBe(false);
    expect(calls).toBe(5);
    db.query('UPDATE writing_grade_context SET model_id=? WHERE request_id=?').run(input.model, retry.requestId);
    expect(history().observations).toBe(3);
    db.query("UPDATE writing_receipts SET grade_json=json_set(grade_json,'$.score',63) WHERE request_id=?").run(retry.requestId);
    expect(() => history()).toThrow('无法核验');
    expect(repo.practiceHistory('other', 'ja').observations).toBe(0);
    expect(repo.practiceHistory('u_subj_http', 'ko').observations).toBe(0);
  });
});
