import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { WsEventTypes as E } from '@lexdistill/protocol';
import { type Run, host, userId, withAgent } from './fixtures/desktop-agent.js';
const model = 'test-lex';
const profile = { model, effort: 'low', ephemeral: false, approvalPolicy: 'on-request' };
const payload = (input: string, threadId?: string) => ({
  userId,
  input,
  intent: 'FREE_COACH',
  agentOptions: { ...profile, lane: 'coach', threadId, tools: ['mistakes.list'] },
});
type Reply = Awaited<ReturnType<Run['send']>>;
function result(response: Reply) {
  if (!response.ok) throw response.error;
  const value = response.value.payload as { status: string; threadId: string; finalOutput: string };
  expect(value.status).toBe('COMPLETED');
  return value;
}

describe.skipIf(!host)('Desktop Agent with synthetic CLI and actual MCP', () => {
  it(
    'only the pending approval can authorize a scoped read',
    () =>
      withAgent(async ({ gateway, send, trace }) => {
        const answers: Promise<Reply>[] = [];
        const reply = await send(E.CLIENT_TURN_SEND, payload('[[tool]]'), (event, turnId) => {
          if (event.type !== E.AGENT_APPROVAL_REQUEST) return;
          const { approvalId } = event.payload as { approvalId: string };
          const approve = (id: string) =>
            send(E.CLIENT_APPROVAL_RESPOND, { lane: 'coach', turnId: id, approvalId, decision: 'accept' });
          answers.push(approve('unrelated'), approve(turnId));
        });
        const { threadId, finalOutput } = result(reply);
        expect((await Promise.all(answers)).map((r) => r.ok)).toEqual([false, true]);
        expect(finalOutput).toBe('已核对');
        expect(trace().match(/called mistakes.list/g)).toHaveLength(1);
        expect(gateway.acpLedger.getTranscriptItems(threadId)?.map((i) => i.text)).toEqual([
          '[[tool]]',
          '已核对',
        ]);
        const denied = await send(E.CLIENT_TURN_SEND, payload('[[tool]]', threadId), (event, turnId) => {
          if (event.type === E.AGENT_APPROVAL_REQUEST) {
            const { approvalId } = event.payload as { approvalId: string };
            answers.push(
              send(E.CLIENT_APPROVAL_RESPOND, { lane: 'coach', turnId, approvalId, decision: 'decline' }),
            );
          }
        });
        expect(result(denied).finalOutput).toBe('已拒绝');
        expect((await answers[2])?.ok).toBeTrue();
        expect(trace().match(/called mistakes.list/g)).toHaveLength(1);
      }),
    20000,
  );

  it(
    'interrupts without resending, saving partial text or holding the lane',
    () =>
      withAgent(async ({ gateway, session, send, trace }) => {
        let stop: Promise<Reply> | undefined;
        const deltas: unknown[] = [];
        const response = await send(E.CLIENT_TURN_SEND, payload('[[hold]]'), (event, turnId) => {
          if (event.type === E.AGENT_TEXT_DELTA) {
            deltas.push(event.payload);
            stop ??= send(E.CLIENT_TURN_INTERRUPT, { lane: 'coach', turnId });
          }
        });
        expect(await stop).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPT_ACK' } } });
        expect(response).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPTED' } } });
        expect(deltas).toHaveLength(1);
        expect(trace()).toContain('turn/interrupt');
        expect(gateway.sessionManager.getAgentSession(session, 'coach')).toBeFalsy();
        for (const row of gateway.acpLedger.listConversations())
          expect(gateway.acpLedger.getTranscriptItems(row.id)).toHaveLength(0);
      }),
    20000,
  );

  it(
    'keeps tutor material and learning activity outside free chat',
    () =>
      withAgent(async ({ gateway, send, trace }) => {
        const coach = result(await send(E.CLIENT_TURN_SEND, payload('[[chat]]')));
        const tutor = result(
          await send(E.CLIENT_TURN_SEND, {
            userId,
            input: '[[question]]',
            intent: 'EXPLAIN',
            agentOptions: { ...profile, lane: 'learning', approvalPolicy: 'never' },
            contextSnapshot: {
              targetLanguage: 'ja',
              focus: {
                kind: 'QUESTION',
                surface: 'question-only',
                skillTag: 'reading',
                questionType: 'READING',
                correctAnswer: 'A',
                userAnswer: 'B',
              },
            },
          }),
        );
        expect(tutor.threadId).not.toBe(coach.threadId);
        expect(tutor.finalOutput).toBe('已核对');
        expect(trace()).toContain('called tutor_current_question');
        expect(gateway.acpLedger.tutorActivity(userId, 'ja')).toMatchObject([{ followUps: 1 }]);
        expect(gateway.acpLedger.tutorActivity(userId, 'en')).toEqual([]);
        expect(JSON.stringify(gateway.acpLedger.getTranscriptItems(coach.threadId))).not.toContain(
          'question-only',
        );
      }),
    20000,
  );

  it(
    'checks native media, sealed usage, public summaries and quota',
    () =>
      withAgent(async ({ gateway, send }) => {
        const summaries: unknown[] = [];
        const reply = await send(E.CLIENT_TURN_SEND, payload('[[usage]]'), (event) => {
          if (event.type === E.AGENT_REASONING_DELTA) summaries.push(event.payload);
        });
        expect(result(reply)).toMatchObject({ contextUsage: { used: 21, size: 8192 } });
        expect(summaries).toEqual([{ lane: 'coach', delta: '摘要' }]);
        expect(await gateway.acpAdapterPool.getRuntimeQuota('codex-native')).toMatchObject({
          primaryWindow: { percentLeft: 81, usedPercent: 19, windowDurationMins: 300 },
        });
        const options = await gateway.acpAdapterPool.getRuntimeOptions('codex-native');
        expect(options).toMatchObject({ efforts: ['low', 'high'], audioPromptSupport: 'supported' });
        const { adapter } = gateway.resolveBatchAdapter('codex-native', 'media');
        const created = await adapter.createSession({
          userId,
          sessionId: 'batch',
          ...profile,
          ephemeral: true,
        });
        if (!created.ok) throw created.error;
        try {
          const events = await Array.fromAsync(
            created.value.send({
              message: '[[media]]',
              attachments: [{ png: Uint8Array.of(120) }],
              audioAttachments: [{ bytes: Uint8Array.of(82, 73, 70, 70), mimeType: 'audio/wav' }],
            }),
          );
          expect(events.at(-1)).toEqual({ type: 'COMPLETED', finalOutput: '回复 media' });
        } finally {
          expect((await created.value.close()).ok).toBeTrue();
        }
      }),
    20000,
  );

  it(
    'forks at the tip, rewinds only the parent, compacts, and reads quota without prompts',
    () =>
      withAgent(async ({ gateway, send, trace }) => {
        const parent = result(await send(E.CLIENT_TURN_SEND, payload('[[one]]'))).threadId;
        const message = async (text: string) => result(await send(E.CLIENT_TURN_SEND, payload(text, parent)));
        await message('[[two]]');
        const child = (await message('/agent fork')).threadId;
        expect(child).not.toBe(parent);
        expect(gateway.acpLedger.getTranscriptItems(child)).toHaveLength(4);
        await message('/agent rewind 1 confirm');
        expect(gateway.acpLedger.getTranscriptItems(parent)).toHaveLength(2);
        expect(gateway.acpLedger.getTranscriptItems(child)).toHaveLength(4);
        await message('/agent compact');
        expect((await message('/agent quota')).finalOutput).toContain('percentLeft');
        expect(trace()).toContain('thread/revert');
        expect(trace()).toContain('thread/compact/start');
        expect(trace().match(/turn\/start/g)).toHaveLength(2);
      }),
    20000,
  );

  it(
    'steers the active request once without starting a second prompt',
    () =>
      withAgent(async ({ send, trace }) => {
        let steer: Promise<Reply> | undefined;
        const response = await send(E.CLIENT_TURN_SEND, payload('[[hold]]'), (event, turnId) => {
          if (event.type === E.AGENT_TEXT_DELTA)
            steer ??= send(E.CLIENT_TURN_STEER, { turnId, lane: 'coach', input: '请简短' });
        });
        expect(await steer).toMatchObject({ ok: true, value: { payload: { status: 'STEER_ACK' } } });
        expect(result(response).finalOutput).toBe('等待追加成功');
        expect(trace().match(/turn\/start/g)).toHaveLength(1);
      }),
    20000,
  );

  it(
    'authorizes only listed tools and clears trust when queue permissions change',
    () =>
      withAgent(async ({ gateway, send, trace }) => {
        const threadId = result(await send(E.CLIENT_TURN_SEND, payload('[[unknown]]'))).threadId;
        const message = async (text: string) =>
          result(await send(E.CLIENT_TURN_SEND, payload(text, threadId)));
        await message('/agent trust mistakes.list');
        expect((await message('[[tool]]')).finalOutput).toBe('已核对');
        const queued = gateway.acpLedger.queueAdd(threadId, '[[tool]]');
        const claims = { lane: 'coach', threadId, approvalPolicy: 'session', queuedSubmissionId: queued.id };
        let decision: Promise<Reply> | undefined;
        const response = await send(E.CLIENT_QUEUE_START, claims, (event, turnId) => {
          if (event.type === E.AGENT_APPROVAL_REQUEST) {
            const { approvalId } = event.payload as { approvalId: string };
            decision = send(E.CLIENT_APPROVAL_RESPOND, {
              approvalId,
              turnId,
              lane: 'coach',
              decision: 'decline',
            });
          }
        });
        expect((await decision)?.ok).toBeTrue();
        expect(result(response).finalOutput).toBe('已拒绝');
        expect(await send(E.CLIENT_QUEUE_START, claims)).toMatchObject({
          ok: true,
          value: { payload: { status: 'FAILED' } },
        });
        expect(gateway.acpLedger.queueCount(threadId)).toBe(0);
        expect(trace().match(/called mistakes.list/g)).toHaveLength(1);
        expect(trace()).not.toContain('called unknown');
      }),
    20000,
  );

  it(
    'does not claim a queue after a stale thread, track switch or archive',
    () =>
      withAgent(async ({ gateway, session, send, trace }) => {
        const { threadId } = result(await send(E.CLIENT_TURN_SEND, payload('[[start]]')));
        const queued = gateway.acpLedger.queueAdd(threadId, '[[private]]');
        const conn = gateway.sessionManager.getSession(session);
        if (!conn.ok) throw conn.error;
        const reject = async (scope: string) => {
          const reply = await send(E.CLIENT_QUEUE_START, { lane: 'coach', threadId: scope });
          expect(reply.ok && (reply.value.payload as { status: string }).status === 'COMPLETED').toBeFalse();
          expect(gateway.acpLedger.queuePeek(threadId)).toEqual(queued);
        };
        await reject('stale');
        conn.value.targetLanguage = 'ko';
        await reject(threadId);
        conn.value.targetLanguage = 'ja';
        expect(gateway.acpLedger.archive(threadId)).toBeTrue();
        const archived = await send(E.CLIENT_QUEUE_START, { lane: 'coach', threadId });
        expect(
          archived.ok && (archived.value.payload as { status: string }).status === 'COMPLETED',
        ).toBeFalse();
        expect(trace()).not.toContain('marker private');
      }),
    20000,
  );

  it(
    'does not replay a failed CLI turn or keep a dead handle attached',
    () =>
      withAgent(async ({ gateway, session, send, trace }) => {
        const failed = await send(E.CLIENT_TURN_SEND, payload('[[exit]]'));
        expect(failed).toMatchObject({ ok: true, value: { payload: { status: 'FAILED' } } });
        expect(gateway.sessionManager.getAgentSession(session, 'coach')).toBeFalsy();
        expect(result(await send(E.CLIENT_TURN_SEND, payload('[[retry]]'))).finalOutput).toBe('回复 retry');
        expect(trace().match(/marker exit/g)).toHaveLength(1);
        expect(trace().match(/marker retry/g)).toHaveLength(1);
        expect(JSON.stringify(gateway.acpLedger.listConversations())).not.toContain('[[exit]]');
      }),
    20000,
  );

  it(
    'shuts down outstanding quota and catalog probes and refuses late runtimes',
    () =>
      withAgent(async ({ gateway, dir, trace }) => {
        const pool = gateway.acpAdapterPool;
        writeFileSync(join(dir, 'silent'), '');
        const quota = pool.getRuntimeQuota('codex-native');
        const catalog = pool.getRuntimeOptions('codex-native', { model });
        const pids = () => Array.from(trace().matchAll(/silent (\d+)/g), (match) => Number(match[1]));
        const deadline = Date.now() + 6000;
        while (pids().length < 2 && Date.now() < deadline) await Bun.sleep(20);
        const running = pids();
        expect(running).toHaveLength(2);
        const closing = pool.closeAll();
        const drained = await Promise.allSettled([closing, pool.closeAll(), catalog]);
        expect(drained.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
        for (const pid of running) expect(() => process.kill(pid, 0)).toThrow();
        expect(await quota).toBeNull();
        expect((await catalog).error).toBeDefined();
        expect(() => pool.get('codex-native')).toThrow();
        expect(await pool.getRuntimeQuota('codex-native')).toBeNull();
        expect(trace()).not.toContain('turn/start');
      }),
    20000,
  );

  it(
    'never gives a late chapter opener a lease after shutdown',
    () =>
      withAgent(async ({ gateway, dir }) => {
        const pool = gateway.acpAdapterPool;
        const opened = pool.openChapterDriver({ cwd: dir, poolSize: 1, mcpServersForWorker: () => [] });
        const stopped = pool.closeAll();
        const [result] = await Promise.allSettled([opened]);
        await stopped;
        expect(result.status).toBe('rejected');
        await expect(pool.changeProvider(async () => true)).rejects.toThrow();
      }),
    20000,
  );

  for (const phase of ['probe', 'session'])
    it(
      'stops silent initialization before acknowledging cancellation and reaps the CLI: ' + phase,
      () =>
        withAgent(async ({ dir, send, trace, gateway, session }) => {
          if (phase === 'session') await gateway.acpAdapterPool.getRuntimeOptions('codex-native', { model });
          writeFileSync(join(dir, 'silent'), '');
          let turnId = '';
          const running = send(E.CLIENT_TURN_SEND, payload('[[private]]'), (event, id) => {
            if (event.type === E.AGENT_TURN_START) turnId = id;
          });
          const deadline = Date.now() + 6000;
          while (!trace().includes('silent ') && Date.now() < deadline) await Bun.sleep(20);
          const pid = Number(/silent (\d+)/.exec(trace())?.[1]);
          expect(pid).toBeGreaterThan(1);
          expect(turnId.length).toBeGreaterThan(0);
          const cancelled = await send(E.CLIENT_TURN_INTERRUPT, { lane: 'coach', turnId });
          const reply = await running;
          expect(cancelled).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPT_ACK' } } });
          expect(reply).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPTED' } } });
          expect(() => process.kill(pid, 0)).toThrow();
          expect(trace()).not.toContain('turn/start');
          expect(gateway.sessionManager.getAgentSession(session, 'coach')).toBeFalsy();
        }),
      20000,
    );

  for (const marker of ['race', 'ignore'])
    it(
      'rejects a cancel response without interrupted status: ' + marker,
      () =>
        withAgent(async ({ send, trace, gateway, session }) => {
          let stop: Promise<Reply> | undefined;
          const deltas: unknown[] = [];
          const reply = await send(E.CLIENT_TURN_SEND, payload('[[' + marker + ']]'), (event, turnId) => {
            if (event.type === E.AGENT_TEXT_DELTA) {
              deltas.push(event.payload);
              stop ??= send(E.CLIENT_TURN_INTERRUPT, { lane: 'coach', turnId });
            }
          });
          expect(await stop).toMatchObject({ ok: false });
          expect(reply).toMatchObject({ ok: true, value: { payload: { status: 'FAILED' } } });
          expect(JSON.stringify(deltas)).not.toContain('迟到');
          expect(gateway.sessionManager.getAgentSession(session, 'coach')).toBeFalsy();
          expect(trace().match(/turn\/start/g)).toHaveLength(1);
          expect(trace().match(/turn\/interrupt/g)).toHaveLength(1);
        }),
      20000,
    );

  it(
    'cancels outstanding approval tickets without granting a later read',
    () =>
      withAgent(async ({ send, trace }) => {
        let interrupt: Promise<Reply> | undefined;
        let approval: Record<string, unknown> | undefined;
        const reply = await send(E.CLIENT_TURN_SEND, payload('[[wait]]'), (event, turnId) => {
          if (event.type === E.AGENT_APPROVAL_REQUEST) {
            const { approvalId } = event.payload as { approvalId: string };
            approval = { approvalId, turnId, lane: 'coach', decision: 'acceptForSession' };
            interrupt = send(E.CLIENT_TURN_INTERRUPT, { lane: 'coach', turnId });
          }
        });
        expect(await interrupt).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPT_ACK' } } });
        expect(reply).toMatchObject({ ok: true, value: { payload: { status: 'INTERRUPTED' } } });
        expect((await send(E.CLIENT_APPROVAL_RESPOND, approval)).ok).toBeFalse();
        expect(trace()).not.toContain('called mistakes.list');
      }),
    20000,
  );

  it(
    'applies identity only on the first successful prompt, including after restore',
    () =>
      withAgent(async ({ gateway, send, session, trace }) => {
        const open = (text: string, threadId?: string) =>
          send(E.CLIENT_TURN_SEND, {
            userId,
            input: text,
            intent: 'FREE_COACH',
            agentOptions: { ...profile, lane: 'coach', threadId },
          });
        const { threadId } = result(await open('[[first]]'));
        expect(gateway.acpLedger.owns(threadId, userId, 'coach', 'codex-native', 'ja')).toBeTrue();
        result(await open('[[second]]', threadId));
        const original = gateway.sessionManager.getAgentSession(session, 'coach');
        gateway.sessionManager.detachAgentSession(session, 'coach');
        expect((await original?.close())?.ok).toBeTrue();
        expect(result(await open('[[third]]', threadId)).threadId).toBe(threadId);
        expect(trace()).toContain('thread/resume');
        expect(trace().match(/identity/g)).toHaveLength(1);
        expect(trace()).toContain('tools.search');
      }),
    20000,
  );
});
