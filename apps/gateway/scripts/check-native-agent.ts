// Launched only by the desktop pipe harness with a disposable HOME and a synthetic CLI.
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { WsEventTypes as E, type WsEnvelope } from '@lexdistill/protocol';
import { z } from 'zod';
import { checkNativeExam } from './check-native-exam.js';
import { desktopFixture, userId } from './desktop-fixture-api.js';

const { HOME, PATH, GATEWAY_PORT, NODE_ENV } = process.env;
assert(NODE_ENV === 'test' && HOME && PATH === HOME && existsSync(join(HOME, 'codex')));
assert(GATEWAY_PORT && /^\d+$/.test(GATEWAY_PORT));
const base = 'http://127.0.0.1:' + GATEWAY_PORT;
const api = desktopFixture(base);
const deadline = Date.now() + 10_000;
for (;;) {
  try {
    await api('agent/status');
    break;
  } catch (error) {
    if (Date.now() > deadline) throw error;
    await Bun.sleep(50);
  }
}
const model = 'test-lex';
const options = z.object({ efforts: z.array(z.string()), audioPromptSupport: z.string() });
const runtime = 'agent/runtimes/codex-native/';
assert.deepEqual(options.parse(await api(runtime + 'options?model=' + model)), {
  efforts: ['low', 'high'],
  audioPromptSupport: 'supported',
});
z.object({ quota: z.object({ primaryWindow: z.object({ percentLeft: z.literal(81) }) }) }).parse(
  await api(runtime + 'quota'),
);
const provider = await api('agent/provider', {
  name: 'synthetic',
  baseUrl: 'https://example.invalid/v1',
  wireApi: 'responses',
  model,
  apiKey: 'fixture-only-one',
});
assert(!JSON.stringify(provider).includes('fixture-only'));
assert.deepEqual(options.parse(await api('agent/runtimes/custom/options?model=' + model)).efforts, [
  'low',
  'high',
]);

const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws');
let sessionId = 'init';
const frame = z.object({
  type: z.string(),
  sessionId: z.string(),
  turnId: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
});
type Frame = z.infer<typeof frame>;
function post(type: WsEnvelope['type'], payload: unknown) {
  const id = crypto.randomUUID();
  socket.send(JSON.stringify({ version: '1.0', id, sessionId, type, payload, timestamp: Date.now() }));
  return id;
}
function request(
  type: WsEnvelope['type'],
  payload: unknown,
  options: { interrupt?: boolean; decision?: 'accept' | 'decline' } = {},
) {
  return new Promise<Frame>((resolve, reject) => {
    const alarm = setTimeout(() => reject(new Error('Timed out waiting for ' + type)), 11000);
    let stopped = false;
    socket.onclose = () => reject(new Error('Agent socket closed'));
    socket.onerror = () => reject(new Error('Agent socket error'));
    socket.onmessage = ({ data }) => {
      try {
        const event = frame.parse(JSON.parse(String(data)));
        if (event.type === E.AGENT_ERROR) throw new Error(JSON.stringify(event.payload));
        if (type === E.CLIENT_SESSION_INIT ? event.payload.status !== 'INITIALIZED' : event.turnId !== turnId)
          return;
        if (event.type === E.AGENT_APPROVAL_REQUEST) {
          const approvalId = z.string().parse(event.payload.approvalId);
          post(E.CLIENT_APPROVAL_RESPOND, {
            turnId,
            lane: 'coach',
            approvalId,
            decision: options.decision ?? 'accept',
          });
        }
        if (event.type === E.AGENT_TEXT_DELTA && options.interrupt && !stopped) {
          stopped = true;
          post(E.CLIENT_TURN_INTERRUPT, { turnId, lane: 'coach' });
        }
        if (event.type === E.AGENT_TURN_COMPLETED) {
          clearTimeout(alarm);
          socket.onmessage = null;
          resolve(event);
        }
      } catch (error) {
        clearTimeout(alarm);
        reject(error);
      }
    };
    const turnId = post(type, payload);
  });
}
const profile = { model, effort: 'low', lane: 'coach', ephemeral: false, approvalPolicy: 'on-request' };
const completed = z.object({
  status: z.literal('COMPLETED'),
  threadId: z.string().min(1),
  finalOutput: z.string(),
});
async function chat(
  input: string,
  extra: Record<string, unknown> = {},
  decision: 'accept' | 'decline' = 'accept',
) {
  const response = await request(
    E.CLIENT_TURN_SEND,
    {
      userId,
      intent: 'FREE_COACH',
      input,
      agentOptions: { ...profile, ...extra },
    },
    { decision },
  );
  assert.equal(response.payload.status, 'COMPLETED', JSON.stringify(response.payload));
  return completed.parse(response.payload);
}
try {
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Agent socket connection failed'));
  });
  const init = await request(E.CLIENT_SESSION_INIT, { userId, targetLanguage: 'ja', targetLevel: 'N3' });
  sessionId = init.sessionId;
  const { targetLanguage } = z.object({ targetLanguage: z.string() }).parse(init.payload.session);
  const stale = {
    userId,
    intent: 'FREE_COACH',
    input: '[[private]]',
    agentOptions: profile,
    contextSnapshot: { targetLanguage: targetLanguage === 'ja' ? 'en' : 'ja' },
  };
  await assert.rejects(request(E.CLIENT_TURN_SEND, stale), /E_AGENT_STALE/);
  const custom = await chat('[[custom-chat]]', { runtimeId: 'custom' });
  assert.equal(custom.finalOutput, '回复 custom-chat');
  await assert.rejects(
    chat('[[private]]', { runtimeId: 'opencode', threadId: custom.threadId }),
    /E_SESSION_NOT_FOUND/,
  );
  const plugin = { runtimeId: 'opencode', tools: ['mistakes.list'] };
  const denied = await chat('[[plugin]]', plugin, 'decline');
  assert.equal(denied.finalOutput, '已拒绝');
  const allowed = await chat('[[plugin]]', { ...plugin, threadId: denied.threadId });
  assert.equal(allowed.threadId, denied.threadId);
  assert.equal(allowed.finalOutput, '已核对');
  await api('agent/provider', undefined, 200, 'DELETE');
  const coach = await chat('[[tool]]', { tools: ['mistakes.list'] });
  assert(![custom.threadId, allowed.threadId].includes(coach.threadId));
  assert.equal(coach.finalOutput, '已核对');
  const threadId = coach.threadId;
  const path = 'agent/sessions/' + encodeURIComponent(threadId);
  const item = z.object({ id: z.string() }).parse(await api(path + '/queue', { message: '[[queued]]' }));
  const queued = await request(E.CLIENT_QUEUE_START, {
    threadId,
    lane: 'coach',
    queuedSubmissionId: item.id,
  });
  assert.deepEqual(completed.parse(queued.payload), {
    threadId,
    status: 'COMPLETED',
    finalOutput: '回复 queued',
  });
  const history = z
    .object({ items: z.array(z.object({ text: z.string(), createdAt: z.number().int().positive() })) })
    .parse(await api(path + '/items'));
  assert.deepEqual(
    history.items.map((item) => item.text),
    ['[[tool]]', '已核对', '[[queued]]', '回复 queued'],
  );
  const tutor = await request(E.CLIENT_TURN_SEND, {
    userId,
    intent: 'EXPLAIN',
    input: '[[question]]',
    agentOptions: { ...profile, lane: 'learning', approvalPolicy: 'never' },
    contextSnapshot: {
      targetLanguage,
      focus: {
        kind: 'QUESTION',
        surface: 'question-only',
        skillTag: 'reading',
        questionType: 'READING',
        correctAnswer: 'A',
        userAnswer: 'B',
      },
    },
  });
  const learning = completed.parse(tutor.payload);
  assert.equal(learning.finalOutput, '已核对');
  assert.notEqual(learning.threadId, threadId);
  const study = await chat('[[study]]', { fresh: true });
  assert.equal(study.finalOutput, '已核对学习摘要');
  assert.notEqual((await chat('[[other]]', { fresh: true })).threadId, study.threadId);
  assert.equal((await chat('[[back]]', { threadId: study.threadId })).threadId, study.threadId);
  const interrupted = await request(
    E.CLIENT_TURN_SEND,
    {
      userId,
      intent: 'FREE_COACH',
      input: '[[hold]]',
      agentOptions: { ...profile, threadId: study.threadId },
    },
    { interrupt: true },
  );
  assert.equal(interrupted.payload.status, 'INTERRUPTED');
} finally {
  socket.onclose = null;
  socket.close();
}

await checkNativeExam(api, HOME, model);

// Exercise the regular production import endpoint, including the private storage pipe.
const lessons = ['alpha', 'beta', 'gamma'];
const pipeline = 'documents/' + userId + '/execute-textbook-pipeline';
const book = {
  language: 'ja',
  title: '受控教材',
  documentId: 'native-agent-book',
  runtimeId: 'codex-native',
  model,
  effort: 'low',
  poolSize: 2,
  modelRetries: 0,
  tocEntries: lessons.map((id, i) => ({ id, title: id, level: 'lesson', startPage: i + 1 })),
  lessonJobs: lessons.map((lessonId) => ({
    lessonId,
    text: '[[' + lessonId + ']] 学校（がっこう）。语法是へ表示方向。练习方向助词？',
  })),
};
for (let i = 0; i < 2; i++) {
  const value = await api(pipeline, book);
  assert(
    z
      .object({
        allLessonsReady: z.literal(true),
        task: z.object({ status: z.literal('done'), lessons: z.literal(3) }),
      })
      .safeParse(value).success,
    JSON.stringify(value).slice(0, 800),
  );
  // A second import creates a new task. Its already-ready chapters have no new attempts.
  const db: Database = new Database(join(HOME, '学习.db'), { readonly: true });
  try {
    const receipts: unknown[] = db
      .query(
        'SELECT chapter_id,state,attempts FROM textbook_chapter_requests WHERE document_id=? ORDER BY chapter_id',
      )
      .all(book.documentId);
    assert.deepEqual(
      receipts,
      lessons.map((chapter_id) => ({
        chapter_id,
        state: i === 0 ? 'committed' : 'prepared',
        attempts: i === 0 ? 1 : 0,
      })),
    );
    const saved: unknown[] = db
      .query(
        'SELECT chapter_id,count(*) AS n FROM textbook_vocabulary WHERE document_id=? GROUP BY chapter_id ORDER BY chapter_id',
      )
      .all(book.documentId);
    assert.deepEqual(
      saved,
      lessons.map((chapter_id) => ({ chapter_id, n: 1 })),
    );
  } finally {
    db.close();
  }
}
