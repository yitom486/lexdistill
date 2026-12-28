import assert from 'node:assert/strict';
import type { AgentAdapter, AgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';
import { z } from 'zod';
import { BankSubjectiveAnswerResultSchema, QuizGradingResultSchema } from '@lexdistill/protocol';
import { userId } from './desktop-fixture-api.js';

function fixtureGrader(submit: () => number): AgentAdapter {
  return {
    id: 'grading-probe',
    name: 'grading-probe',
    async createSession({ tools, sessionId, userId }) {
      const session: AgentSession = {
        sessionId,
        async *send() {
          const tool = tools?.[0];
          assert(tool);
          const saved = await tool.execute(
            { score: submit(), feedback: '请检查。', suggestions: ['重写'], revisedAnswer: '参考' },
            { userId, sessionId }
          );
          assert(saved.ok);
          yield { type: 'COMPLETED', finalText: 'done' };
        },
        submitToolResult: async () => ok(undefined),
        submitApproval: async () => ok(undefined),
        interrupt: async () => ok(undefined),
        steer: async () => ok(undefined),
        close: async () => ok(undefined),
      };
      return ok(session);
    },
    resumeSession: async () => {
      throw new Error('unexpected resume');
    },
  };
}

// Private temporary DB. TEMP triggers affect only the Gateway connection.
export async function checkDesktopGrading() {
  const { drizzleRepo: repo } = await import('../src/index.js');
  const { GatewayServer } = await import('../src/runtime/gateway-runtime.js');
  const { createTextbookPracticeRoutes } =
    await import('../src/modules/practice/http/textbook-practice-routes.js');
  let calls = 0;
  let score = 62;
  const server = new GatewayServer(
    repo,
    fixtureGrader(() => {
      calls++;
      return score;
    })
  );
  try {
    const routes = createTextbookPracticeRoutes({ repo, server, port: 0 });
    const db = repo.getRawDb();
    const data = {
      requestId: crypto.randomUUID(),
      language: 'ja',
      testedSkillId: 'jp.writing',
      questionId: 'isolated-writing',
      prompt: '作文',
      userSubmission: '回答',
      standardAnswer: '参考',
      model: 'model-fixture',
    };
    const send = (extra: Record<string, unknown> = {}, verify = false) =>
      routes.request('/api/practice/' + userId + '/grade-subjective' + (verify ? '/receipt' : ''), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...data, ...extra }),
      });
    db.exec(
      "CREATE TEMP TRIGGER only_host_writes BEFORE INSERT ON writing_receipts BEGIN SELECT RAISE(ABORT,'gateway write'); END"
    );
    try {
      assert.deepEqual(await (await send({}, true)).json(), { status: 'absent', requestId: data.requestId });
      db.exec("CREATE TRIGGER fail_mistake BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'test'); END");
      try {
        assert(!(await send()).ok);
        assert.equal(calls, 1);
      } finally {
        db.exec('DROP TRIGGER fail_mistake');
      }
      assert.deepEqual(
        db
          .query('SELECT completed,grade_json IS NOT NULL AS staged FROM writing_receipts WHERE request_id=?')
          .get(data.requestId),
        { completed: 0, staged: 1 }
      );
      const recovered = await (await send({}, true)).json();
      const grade = QuizGradingResultSchema.parse(recovered);
      assert(grade.mistakeRecorded && grade.score === 62);
      assert.deepEqual(await (await send()).json(), recovered);
      assert.equal((await send({ userSubmission: 'changed' })).status, 400);
      assert.equal(calls, 1);
      assert.deepEqual(
        db.query('SELECT count(*) AS n FROM mistakes WHERE question_id=?').get(data.questionId),
        { n: 1 }
      );
      assert(
        repo.writingReceipts
          .forHistory(userId, 'ja')
          .some((e) => e.requestId === data.requestId && e.writing.score === 62)
      );
      score = 79.5;
      const high = { requestId: crypto.randomUUID(), questionId: 'isolated-threshold' };
      const both = await Promise.all([send(high), send(high)]);
      assert(both.some((r) => r.ok));
      assert.equal(calls, 2);
      const result = QuizGradingResultSchema.parse(await (await send(high, true)).json());
      assert(result.isCorrect && result.score === 80 && !result.mistakeRecorded);
      const change = db.query('UPDATE writing_grade_context SET skill_id=? WHERE request_id=?');
      change.run('jp.other', high.requestId);
      try {
        assert(!(await send(high, true)).ok);
        assert.equal(calls, 2);
      } finally {
        change.run(data.testedSkillId, high.requestId);
      }
    } finally {
      db.exec('DROP TRIGGER only_host_writes');
    }
    score = 62.5;
    await checkBankGrading(repo, server, () => calls);
  } finally {
    await server.activeTurns.shutdown();
    await server.acpAdapterPool.closeAll();
    await server.telemetry.shutdown();
  }
}

async function checkBankGrading(
  repo: import('../src/infrastructure/drizzle-learner-repository.js').DrizzleLearnerRepository,
  server: import('../src/runtime/gateway-runtime.js').GatewayServer,
  calls: () => number
) {
  const { createBankGradingRoutes } = await import('../src/modules/practice/http/bank-grading-routes.js');
  const { GenerationTaskService } = await import('../src/modules/question-generation/service.js');
  const { createQuestionGenerationTools } = await import('../src/modules/question-generation/public.js');
  const { SqliteQuestionGenerationRepository } = await import('@lexdistill/storage-sqlite');
  const { config, sixFormats } = await import('../src/__tests__/question-generation.fixtures.js');
  const db = repo.getRawDb();
  const repository = new SqliteQuestionGenerationRepository(db);
  const service = new GenerationTaskService({ repository });
  const binding = service.createTask({ userId, sessionId: 'bank-grading', turnId: 'test', config });
  const { taskId } = binding;
  const facts = service.queryTask(userId, taskId);
  const tools = createQuestionGenerationTools({ repository }, binding, config, facts.expiresAt, {
    runLimits: facts.runLimits,
  });
  const saved = await tools.registry.execute(
    'generation.submit',
    { requestKey: 'write', questions: [sixFormats()[5]] },
    binding
  );
  assert(saved.ok);
  const { questionIds } = z.object({ questionIds: z.array(z.string()) }).parse(saved.value);
  const paper = await tools.registry.execute(
    'generation.paper',
    { requestKey: 'paper', title: 'Writing practice', questionIds },
    binding
  );
  assert(paper.ok);
  const { paperId } = z.object({ paperId: z.string() }).parse(paper.value);
  await tools.dispose('COMPLETED');
  const questionId = questionIds[0];
  assert(questionId);
  const id = 'desktop-bank-grading';
  const answer = {
    submissionId: id,
    taskId,
    paperId,
    questionId,
    userAnswer: 'I am a student.',
    timeSpentMs: 127,
  };
  assert((await repo.submitBankSubjectiveAnswer(userId, answer)).ok);
  const app = createBankGradingRoutes({ repo, server, port: 0 });
  const submit = (submissionId = id, body: object = {}, scope = paperId) =>
    app.request(
      '/api/generation/tasks/' +
        userId +
        '/' +
        taskId +
        '/papers/' +
        scope +
        '/answers/subjective/' +
        submissionId +
        '/grade',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    );
  const grade = async () => BankSubjectiveAnswerResultSchema.parse(await (await submit()).json());
  const before = calls();
  assert(!(await submit(id, { score: 100 })).ok);
  assert(!(await submit(id, {}, 'elsewhere')).ok);
  assert.equal(calls(), before);
  db.exec(
    "CREATE TEMP TRIGGER only_host_grades BEFORE UPDATE OF status ON bank_submissions BEGIN SELECT RAISE(ABORT,'gateway grade'); END"
  );
  try {
    db.exec(
      "CREATE TRIGGER fail_bank_mistake BEFORE INSERT ON mistakes BEGIN SELECT RAISE(ABORT,'test'); END"
    );
    try {
      const failed = await grade();
      assert.equal(failed.status, 'GRADING_FAILED');
      assert(!failed.grading && failed.score === undefined);
      assert.equal(calls(), before + 1);
      assert(repository.getBankSubmission(userId, id)?.grading);
      assert.deepEqual(
        db.query('SELECT count(*) AS n FROM quiz_attempts WHERE question_id=?').get(questionId),
        { n: 0 }
      );
    } finally {
      db.exec('DROP TRIGGER fail_bank_mistake');
    }
    const result = await grade();
    assert.equal(result.score, 0.625);
    assert.equal(result.grading?.score, 62.5);
    assert.equal(result.status, 'GRADED');
    assert.deepEqual(await grade(), result);
    assert.equal(calls(), before + 1);
    assert.deepEqual(
      db.query('SELECT score,time_spent_ms FROM quiz_attempts WHERE question_id=?').all(questionId),
      [{ score: 0.625, time_spent_ms: 127 }]
    );
    assert.deepEqual(
      db
        .query("SELECT json_extract(last_grading,'$.score') AS points FROM mistakes WHERE question_id=?")
        .all(questionId),
      [{ points: 62.5 }]
    );
    const short = 'too-short';
    assert(
      (await repo.submitBankSubjectiveAnswer(userId, { ...answer, submissionId: short, userAnswer: 'short' }))
        .ok
    );
    assert.equal(
      BankSubjectiveAnswerResultSchema.parse(await (await submit(short)).json()).gradingError,
      'E_WRITING_LENGTH'
    );
    assert.equal(calls(), before + 1);
  } finally {
    db.exec('DROP TRIGGER only_host_grades');
  }
}
