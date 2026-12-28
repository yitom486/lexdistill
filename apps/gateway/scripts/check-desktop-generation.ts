import assert from 'node:assert/strict';
import { z } from 'zod';
import { GenerationTaskSnapshotSchema } from '@lexdistill/protocol';
import { desktopFixture, userId } from './desktop-fixture-api.js';
import { config } from '../src/__tests__/question-generation.fixtures.js';

const root = 'generation/tasks';
const request = {
  userId,
  sessionId: 'native-session',
  turnId: 'native-turn',
  taskId: 'native-task',
  config,
  objective: ' One item ',
};
export async function checkGenerationHttp(base: string, source: boolean) {
  const db = source ? (await import('../src/index.js')).drizzleRepo.getRawDb() : null;
  db?.exec(
    "CREATE TEMP TRIGGER host_create BEFORE INSERT ON generation_tasks BEGIN SELECT RAISE(ABORT,'gateway create'); END"
  );
  db?.exec(
    "CREATE TEMP TRIGGER host_close BEFORE UPDATE OF status ON generation_tasks BEGIN SELECT RAISE(ABORT,'gateway close'); END"
  );
  try {
    const api = desktopFixture(base);
    const input = { ...request, expiresAt: new Date(Date.now() + 60000).toISOString() };
    const path = root + '/' + userId + '/' + input.taskId;
    const created = await api(root, input);
    assert.deepEqual(created, {
      taskId: input.taskId,
      binding: { userId, taskId: input.taskId, sessionId: input.sessionId, turnId: input.turnId },
    });
    assert.deepEqual(await api(root, input), created);
    await api(root, { ...input, objective: 'changed' }, 400);
    await api(
      root,
      {
        ...input,
        taskId: 'unowned-scope',
        config: { ...config, textbookScopes: [{ documentId: 'other', chapterId: 'unknown' }] },
      },
      400
    );
    await api(root, { ...input, taskId: 'past', expiresAt: new Date(0).toISOString() }, 400);
    const task = GenerationTaskSnapshotSchema.parse(await api(path));
    assert.equal(task.objective, 'One item');
    assert.deepEqual(task.config, config);
    const state = { taskId: input.taskId, status: 'ACTIVE', running: false, last: null };
    assert.deepEqual(await api(path + '/run-state'), state);
    const cancel = await api(path + '/cancel', {});
    assert.equal(GenerationTaskSnapshotSchema.parse(cancel).status, 'CANCELLED');
    assert.deepEqual(await api(path + '/cancel', {}), cancel);
    assert.deepEqual(await api(path + '/run-state'), { ...state, status: 'CANCELLED' });
    await api(path + '/run', {}, 400);
    await api(root + '/' + userId + '/unowned-scope/run-state', undefined, 403);
    await api(root, { ...input, taskId: 'orphaned' });
    assert.deepEqual(
      await api(root + '/' + userId + '/recover', {
        taskIds: ['orphaned', input.taskId, 'orphaned', 'unknown'],
      }),
      { recovered: ['orphaned'] }
    );
    if (source) await checkGenerationRunner(base);
  } finally {
    db?.exec('DROP TRIGGER host_create; DROP TRIGGER host_close');
  }
}

async function checkGenerationRunner(base: string) {
  const { drizzleRepo: repo, gatewayServer: server } = await import('../src/index.js');
  const { config, question } = await import('../src/__tests__/question-generation.fixtures.js');
  const { SqliteQuestionGenerationRepository } = await import('@lexdistill/storage-sqlite');
  const { GenerationRunManager } = await import('../src/modules/question-generation/run-manager.js');
  const { GenerationTaskService } = await import('../src/modules/question-generation/service.js');
  const { ok } = await import('@lexdistill/shared');
  const repository = new SqliteQuestionGenerationRepository(repo.getRawDb());
  const service = new GenerationTaskService({
    repository,
    native: (id) => repo.studyBridge(id)?.generationTasks,
  });
  let stopping = false,
    calls = 0,
    closed = 0;
  const interrupted = Promise.withResolvers<void>(),
    entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>();
  const adapter: import('@lexdistill/agent-runtime').AgentAdapter = {
    id: 'generation-fixture',
    name: 'generation-fixture',
    async createSession({ userId, sessionId, model, tools }) {
      calls++;
      assert.equal(model, config.modelId);
      const session: import('@lexdistill/agent-runtime').AgentSession = {
        sessionId,
        async *send() {
          if (stopping) {
            entered.resolve();
            await interrupted.promise;
          } else {
            const call = async (tool: string, args: object) => {
              const t = tools?.find((t) => t.name.startsWith('generation.' + tool + '.'));
              assert(t);
              const result = await t.execute(args, { userId, sessionId });
              assert(result.ok);
              return result.value;
            };
            const saved = await call('submit', { requestKey: 'fixture-submit', questions: [question()] });
            const { questionIds } = z.object({ questionIds: z.array(z.string()) }).parse(saved);
            await call('paper', { title: 'Native', requestKey: 'fixture-paper', questionIds });
          }
          yield { type: 'COMPLETED' };
        },
        interrupt: async () => {
          interrupted.resolve();
          return ok(undefined);
        },
        close: async () => {
          if (stopping) await gate.promise;
          closed++;
          return ok(undefined);
        },
        submitToolResult: async () => ok(undefined),
        submitApproval: async () => ok(undefined),
        steer: async () => ok(undefined),
      };
      return ok(session);
    },
    resumeSession: async () => {
      throw new Error('unexpected resume');
    },
  };
  const runs = new GenerationRunManager({
    service,
    repository,
    resolveRunAdapter: () => ({ adapter, acp: true }),
    toolRegistry: server.toolRegistry,
  });
  const api = desktopFixture(base);
  const launch = async (taskId: string) => {
    await api(root, { ...request, taskId });
    assert.deepEqual(await runs.start(userId, taskId), { started: true });
  };
  await launch('native-complete');
  for (let n = 0; n < 100 && (await runs.runState(userId, 'native-complete')).running; n++)
    await Bun.sleep(10);
  const done = await runs.runState(userId, 'native-complete');
  assert.equal(done.status, 'COMPLETED');
  assert.equal(done.running, false);
  assert.equal(z.object({ status: z.string() }).parse(done.last).status, 'COMPLETED');
  assert.equal((await service.cancelTask(userId, 'native-complete')).status, 'COMPLETED');
  stopping = true;
  const id = 'native-interrupt';
  await launch(id);
  await entered.promise;
  assert.deepEqual(await runs.start(userId, id), { started: false, reason: 'RUNNING' });
  let returned = false;
  const cancel = service.cancelTask(userId, id).then((t) => {
    returned = true;
    return t;
  });
  try {
    await interrupted.promise;
    assert((await runs.runState(userId, id)).running);
    assert(!returned);
  } finally {
    gate.resolve();
  }
  assert.equal((await cancel).status, 'CANCELLED');
  assert.equal(closed, 2);
  assert.equal(calls, 2);
}
