import { afterEach, describe, it, expect, beforeEach } from 'bun:test';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { BusinessError, err, isOk, ok } from '@lexdistill/shared';
import type { AgentEvent, AgentSession } from '@lexdistill/agent-runtime';
import type { AgentAdapter } from '@lexdistill/agent-runtime';
import { LearningContentTool } from '../modules/learning-content/public.js';
import { LearningAssessTool } from '../modules/practice/tools/learning-assess-tool.js';

/**
 * 确定性 mock adapter：模板短路删除后，流式回合必须走真实 adapter 通路；
 * 此处用 mock 保证不断网可测（此前两用例误用模板短路秒回）。
 */
function makeStreamingMockAdapter(): AgentAdapter {
  const session: AgentSession = {
    sessionId: 'mock-stream-sess',
    threadId: 'mock-thread-stream',
    async *send(): AsyncIterable<AgentEvent> {
      yield { type: 'TEXT_DELTA', delta: '助词「に」表示存在场所，' };
      yield { type: 'TEXT_DELTA', delta: '「で」表示动作场所。' };
      yield {
        type: 'COMPLETED',
        finalOutput: '助词「に」表示存在场所，「で」表示动作场所。',
      };
    },
    async submitToolResult() {
      return ok(undefined);
    },
    async submitApproval() {
      return ok(undefined);
    },
    async steer() {
      return ok(undefined);
    },
    async interrupt() {
      return ok(undefined);
    },
    async close() {
      return ok(undefined);
    },
  };
  return {
    id: 'mock-stream',
    name: 'MockStream',
    async createSession() {
      return ok(session);
    },
    async resumeSession() {
      return ok(session);
    },
    async queueList() {
      return ok({ items: [] });
    },
  } as unknown as AgentAdapter;
}

function openConnection(server: GatewayServer, userId = 'student_web_01') {
  const connected = server.sessionManager.createSession(userId, 'ja', 'N3');
  if (!connected.ok) throw connected.error;
  return connected.value.id;
}

describe('AI Native Agent Streaming & Parameterized Tools', () => {
  let server: GatewayServer;
  let repo: DrizzleLearnerRepository;

  beforeEach(() => {
    repo = new DrizzleLearnerRepository(':memory:');
    server = new GatewayServer(repo, makeStreamingMockAdapter(), memoryAcpLedgerBackend());
  });

  afterEach(async () => {
    await server.activeTurns.shutdown();
    repo.getRawDb().close();
  });

  it('should stream agent turn with AGENT_TURN_START, AGENT_TEXT_DELTA, and AGENT_TURN_COMPLETED', async () => {
    const emittedEvents: WsEnvelope[] = [];
    const envelope: WsEnvelope = {
      version: '1.0',
      id: 'env_stream_test',
      sessionId: openConnection(server),
      type: WsEventTypes.CLIENT_TURN_SEND,
      payload: {
        userId: 'student_web_01',
        input: '请给我几个关于助词的例句',
        intent: 'EXPLAIN',
        contextSnapshot: {
          targetLanguage: 'ja',
          focus: {
            kind: 'QUESTION',
            surface: '助词「に」与「で」',
            skillTag: 'jp.particle.ni_vs_de',
          },
        },
      },
      timestamp: Date.now(),
    };

    const res = await server.handleClientMessage(envelope, (evt) => {
      emittedEvents.push(evt);
    });

    expect(isOk(res)).toBe(true);

    // 验证事件流序列
    const types = emittedEvents.map((e) => e.type);
    expect(types).toContain(WsEventTypes.AGENT_TURN_START);
    expect(types).toContain(WsEventTypes.AGENT_TEXT_DELTA);
    expect(types).toContain(WsEventTypes.AGENT_TURN_COMPLETED);

    // 验证 Delta 文本流非空
    const deltas = emittedEvents.filter((e) => e.type === WsEventTypes.AGENT_TEXT_DELTA);
    expect(deltas.length).toBeGreaterThan(1);
    const accumulatedText = deltas
      .map((d) => {
        const delta = (d.payload as { delta?: unknown }).delta;
        return typeof delta === 'string' ? delta : '';
      })
      .join('');
    expect(accumulatedText).toContain('助词');

    // 验证最终完成事件：模板短路删除后必须为 Agent streamed，不再是 not_requested
    const completeEvt = emittedEvents.find((e) => e.type === WsEventTypes.AGENT_TURN_COMPLETED);
    expect(completeEvt).toBeDefined();
    const completedPayload = (completeEvt?.payload ?? {}) as {
      status?: unknown;
      finalOutput?: unknown;
      outcome?: unknown;
      source?: unknown;
    };
    expect(completedPayload.status).toBe('COMPLETED');
    expect(completedPayload.finalOutput).toBe(accumulatedText);
    expect(completedPayload.outcome).toBe('streamed');
    expect(completedPayload.source).toBe('agent');
  });

  it('助词查询进入 ACP，不被旧课程快查截获', async () => {
    const events: WsEnvelope[] = [];
    const res = await server.handleClientMessage({
      version: '1.0',
      id: 'env_lite_miss',
      sessionId: openConnection(server),
      type: WsEventTypes.CLIENT_TURN_SEND,
      payload: { userId: 'student_web_01', input: '助词之间有哪些细微区别？', intent: 'EXPLAIN' },
      timestamp: Date.now(),
    }, (event) => { events.push(event); });
    expect(isOk(res)).toBe(true);
    expect(events.find((event) => event.type === WsEventTypes.AGENT_TURN_COMPLETED)?.payload)
      .toMatchObject({ source: 'agent', outcome: 'streamed' });
  });

  it('should allow CLIENT_TURN_INTERRUPT to halt streaming generation', async () => {
    const emittedEvents: WsEnvelope[] = [];
    const sessionId = openConnection(server);

    const envelope: WsEnvelope = {
      version: '1.0',
      id: 'env_interrupt_test',
      sessionId,
      type: WsEventTypes.CLIENT_TURN_SEND,
      payload: {
        userId: 'student_web_01',
        input: '请详细讲透这个语法点的所有考点辨析和规则',
      },
      timestamp: Date.now(),
    };

    // 启动流式，并在第一次收到 delta 后立即发起打断
    const handlePromise = server.handleClientMessage(envelope, (evt) => {
      emittedEvents.push(evt);
      if (evt.type === WsEventTypes.AGENT_TEXT_DELTA && emittedEvents.length === 2) {
        // 立即触发打断
        void server.handleClientMessage({
          version: '1.0',
          id: 'env_interrupt_call',
          sessionId,
          type: WsEventTypes.CLIENT_TURN_INTERRUPT,
          payload: {},
          timestamp: Date.now(),
        });
      }
    });

    const res = await handlePromise;
    expect(isOk(res)).toBe(true);

    // 验证流被中止并且状态为 INTERRUPTED
    const completeEvt = emittedEvents.find(
      (e) =>
        e.type === WsEventTypes.AGENT_TURN_COMPLETED &&
        (e.payload as { status?: unknown }).status === 'INTERRUPTED'
    );
    expect(completeEvt).toBeDefined();
  });

  it('should execute learning.content tool with parameterized actions', async () => {
    const tool = server.toolRegistry.get('learning.content') as LearningContentTool;
    expect(tool).toBeDefined();

    // 1. generate_quiz
    const quizRes = await tool.execute(
      {
        action: 'generate_quiz',
        count: 2,
        difficulty: 3,
        skillIds: ['jp.particle.ni_vs_de'],
        language: 'ja',
      },
      { userId: 'student_web_01', sessionId: 's1' }
    );
    expect(isOk(quizRes)).toBe(true);
    if (isOk(quizRes)) {
      expect(quizRes.value.questions).toHaveLength(2);
      expect(quizRes.value.questions?.[0]?.testedSkillId).toBe('jp.particle.ni_vs_de');
    }

    // 2. explain
    const explainRes = await tool.execute(
      {
        action: 'explain',
        topic: '格助词辨析',
        language: 'ja',
      },
      { userId: 'student_web_01', sessionId: 's1' }
    );
    expect(isOk(explainRes)).toBe(true);
    if (isOk(explainRes)) {
      expect(explainRes.value.explanation).toBeDefined();
      expect(explainRes.value.explanation?.rules.length).toBeGreaterThan(0);
      expect(explainRes.value.explanation?.mnemonicTip).toBeDefined();
    }

    // 3. example_set
    const exampleRes = await tool.execute(
      {
        action: 'example_set',
        topic: '助词',
        language: 'ja',
      },
      { userId: 'student_web_01', sessionId: 's1' }
    );
    expect(isOk(exampleRes)).toBe(true);
    if (isOk(exampleRes)) {
      expect(exampleRes.value.examples?.length).toBe(3);
    }
  });

  it('should execute learning.assess tool for objective matching and subjective diagnosis', async () => {
    const tool = server.toolRegistry.get('learning.assess') as LearningAssessTool;
    expect(tool).toBeDefined();

    // 1. 精确匹配
    const exactRes = await tool.execute(
      {
        prompt: '选择助词',
        standardAnswer: 'で',
        userSubmission: 'で',
        testedSkillId: 'jp.particle.ni_vs_de',
      },
      { userId: 'student_web_01', sessionId: 's1' }
    );
    expect(isOk(exactRes)).toBe(true);
    if (isOk(exactRes) && !('results' in exactRes.value)) {
      expect(exactRes.value.isCorrect).toBe(true);
      expect(exactRes.value.score).toBe(100);
      expect(exactRes.value.mistakeDetected).toBe(false);
    }

    // 2. 负迁移混淆诊断 (例如输入 'に' 对应正解 'で')
    const diagRes = await tool.execute(
      {
        prompt: '选择场所助词',
        standardAnswer: 'で',
        userSubmission: 'に',
        testedSkillId: 'jp.particle.ni_vs_de',
      },
      { userId: 'student_web_01', sessionId: 's1' }
    );
    expect(isOk(diagRes)).toBe(true);
    if (isOk(diagRes) && !('results' in diagRes.value)) {
      expect(diagRes.value.isCorrect).toBe(false);
      expect(diagRes.value.mistakeDetected).toBe(true);
      expect(diagRes.value.grammarFeedback).toContain('归着点');
      expect(diagRes.value.negativeTransferTag).toBe('PARTICLE_NI_INSTEAD_OF_DE');
    }
  });
});

describe('Agent turn ownership', () => {
  function controlled(interrupt: AgentSession['interrupt'], close: AgentSession['close'] = async () => ok(undefined), totalMs = 600_000) {
    const started = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    const adapter = makeStreamingMockAdapter();
    adapter.createSession = async ({ sessionId }) => ok({
      sessionId, threadId: sessionId, interrupt, close,
      async *send(): AsyncIterable<AgentEvent> {
        started.resolve();
        yield { type: 'TEXT_DELTA', delta: 'partial' };
        await late.promise;
        yield { type: 'TEXT_DELTA', delta: 'late' };
        yield { type: 'COMPLETED', finalOutput: 'late' };
      },
      async submitToolResult() { return ok(undefined); },
      async submitApproval() { return ok(undefined); },
      async steer() { return ok(undefined); },
    });
    const gateway = new GatewayServer(undefined, adapter, memoryAcpLedgerBackend(), undefined,
      { interruptMs: 80, cleanupMs: 100, totalMs });
    const created = gateway.sessionManager.createSession('student_web_01', 'ja', 'N3');
    if (!created.ok) throw created.error;
    const sessionId = created.value.id;
    const events: WsEnvelope[] = [];
    const request = (type: WsEnvelope['type'], payload: unknown) => gateway.handleClientMessage({
      id: crypto.randomUUID(), sessionId, type, version: '1.0', timestamp: Date.now(), payload,
    }, event => events.push(event));
    const send = (lane = 'coach') => request(WsEventTypes.CLIENT_TURN_SEND, { input: 'go', agentOptions: { lane } });
    const stop = (lane = 'coach') => request(WsEventTypes.CLIENT_TURN_INTERRUPT, { lane });
    return { send, stop, gateway, events, started: started.promise, late, sessionId };
  }

  it('bounds idle session cleanup during shutdown', async () => {
    const never = Promise.withResolvers<Awaited<ReturnType<AgentSession['close']>>>();
    const t = controlled(async () => ok(undefined), () => never.promise);
    t.late.resolve();
    await t.send();
    try {
      await t.gateway.activeTurns.shutdown();
      expect(t.gateway.sessionManager.ids()).toHaveLength(0);
    } finally {
      never.resolve(ok(undefined));
    }
  }, 500);

  it('rejects idle interrupts and does not interrupt the other lane', async () => {
    const t = controlled(async () => ok(undefined));
    expect((await t.stop()).ok).toBe(false);
    const turn = t.send();
    await t.started;
    expect((await t.stop('learning')).ok).toBe(false);
    expect((await t.send()).ok).toBe(false);
    t.late.resolve();
    expect(await turn).toMatchObject({ value: { payload: { status: 'COMPLETED' } } });
  });

  it('cannot reuse a warm lane with an unregistered runtime', async () => {
    const t = controlled(async () => ok(undefined));
    t.late.resolve();
    await t.send();
    const result = await t.gateway.handleClientMessage({
      id: 'next', sessionId: t.sessionId, type: WsEventTypes.CLIENT_TURN_SEND,
      payload: { input: 'go', agentOptions: { lane: 'coach', runtimeId: 'unregistered' } },
      version: '1.0', timestamp: Date.now(),
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'E_ACP_RUNTIME_UNKNOWN' } });
  });

  it('isolates concurrent lanes and rejects stale or ambiguous interrupts', async () => {
    const t = controlled(async () => ok(undefined));
    const coach = t.send();
    const learning = t.send('learning');
    await t.started;
    expect((await t.gateway.activeTurns.interrupt(t.sessionId, undefined)).ok).toBe(false);
    expect((await t.gateway.activeTurns.interrupt(t.sessionId, 'coach', 'old')).ok).toBe(false);
    await t.stop();
    expect(await coach).toMatchObject({ value: { payload: { status: 'INTERRUPTED' } } });
    t.late.resolve();
    expect(await learning).toMatchObject({ value: { payload: { status: 'COMPLETED', finalOutput: 'partiallate' } } });
  });

  it('cancels during session creation, closes the late handle and never sends', async () => {
    const adapter = makeStreamingMockAdapter();
    const opening = Promise.withResolvers<void>();
    const allow = Promise.withResolvers<void>();
    const original = adapter.createSession.bind(adapter);
    let sent = 0;
    let closed = 0;
    adapter.createSession = async options => {
      opening.resolve();
      await allow.promise;
      const result = await original(options);
      if (!result.ok) return result;
      return ok({
        ...result.value,
        async *send(): AsyncIterable<AgentEvent> { sent++; },
        async close() {
          closed++;
          return err(new BusinessError('E_SETUP_RELEASE', '释放失败', 'AGENT_RUNTIME'));
        },
      });
    };
    const gateway = new GatewayServer(undefined, adapter, memoryAcpLedgerBackend());
    const envelope = { id: 'early', version: '1.0' as const, sessionId: openConnection(gateway), timestamp: Date.now() };
    const turn = gateway.handleClientMessage({ ...envelope, type: WsEventTypes.CLIENT_TURN_SEND, payload: { input: 'go' } });
    await opening.promise;
    const result = gateway.handleClientMessage({ ...envelope, type: WsEventTypes.CLIENT_TURN_INTERRUPT, payload: {} });
    allow.resolve();
    expect(await result).toMatchObject({ ok: false, error: { code: 'E_SETUP_RELEASE' } });
    expect(await turn).toMatchObject({ value: { payload: { status: 'FAILED' } } });
    expect({ sent, closed }).toEqual({ sent: 0, closed: 1 });
  });

  it('disconnect closes the active owner and prevents a late completion', async () => {
    const t = controlled(async () => ok(undefined));
    const turn = t.send();
    await t.started;
    await t.gateway.activeTurns.disconnect(t.sessionId);
    expect(t.gateway.sessionManager.getSession(t.sessionId).ok).toBe(false);
    t.late.resolve();
    expect(await turn).toMatchObject({ value: { payload: { status: 'INTERRUPTED' } } });
    expect(t.events.filter(event => event.type === WsEventTypes.AGENT_TURN_COMPLETED)).toHaveLength(1);
  });

  it('times out silent turns and invokes the engine once', async () => {
    let calls = 0;
    const t = controlled(async () => { calls++; return ok(undefined); }, undefined, 50);
    expect(await t.send()).toMatchObject({ value: { payload: { status: 'FAILED', failure: { code: 'E_TURN_TIMEOUT' } } } });
    t.late.resolve();
    expect(calls).toBe(1);
  });

  it('cannot acknowledge an unconfirmed release', async () => {
    const t = controlled(async () => ok(undefined), async () => err(new BusinessError('E_CLOSE', '释放失败', 'AGENT_RUNTIME')));
    const turn = t.send();
    await t.started;
    expect((await t.stop()).ok).toBe(false);
    t.late.resolve();
    expect(await turn).toMatchObject({ value: { payload: { status: 'FAILED', failure: { code: 'E_CLOSE' } } } });
  });

  for (const mode of ['refuse', 'timeout', 'throw']) {
    it('never acknowledges cancellation on ' + mode, async () => {
      const t = controlled(async () => {
        if (mode === 'throw') throw new Error('private');
        if (mode === 'timeout') await t.late.promise;
        return err(new BusinessError('E_DENIED', '拒绝停止', 'AGENT_RUNTIME'));
      });
      const turn = t.send();
      await t.started;
      const result = await t.stop();
      t.late.resolve();
      const code = mode === 'refuse' ? 'E_DENIED' : mode === 'timeout' ? 'E_INTERRUPT_TIMEOUT' : 'E_INTERRUPT_FAILED';
      expect(result).toMatchObject({ ok: false, error: { code } });
      expect(await turn).toMatchObject({ value: { payload: { status: 'FAILED', failure: { code } } } });
      expect(t.gateway.sessionManager.getAgentSession(t.sessionId, 'coach')).toBeUndefined();
      expect(JSON.stringify(t.events)).not.toContain('late');
    });
  }

  it('coalesces interrupts, waits for close and discards partial history', async () => {
    const closing = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    let calls = 0;
    const t = controlled(async () => { calls++; return ok(undefined); }, async () => {
      closing.resolve();
      await released.promise;
      return ok(undefined);
    });
    const turn = t.send();
    await t.started;
    let replied = false;
    const ack = t.stop().then(result => { replied = true; return result; });
    const duplicate = t.stop();
    await closing.promise;
    expect(replied).toBe(false);
    released.resolve();
    expect((await duplicate).ok).toBe(true);
    expect((await ack).ok).toBe(true);
    expect(await turn).toMatchObject({ value: { payload: { status: 'INTERRUPTED', finalOutput: '' } } });
    t.late.resolve();
    expect(calls).toBe(1);
    expect(await t.gateway.listAgentSessionItems({ sessionId: t.sessionId + ':coach' })).toMatchObject({ value: { items: [] } });
  });
});

describe('Agent thread restoration', () => {
  function fixture() {
    const adapter = makeStreamingMockAdapter();
    const create = adapter.createSession.bind(adapter);
    const releases: unknown[] = [];
    const openings: Parameters<AgentAdapter['createSession']>[0][] = [];
    adapter.createSession = async options => {
      openings.push(options);
      const result = await create(options);
      if (result.ok) result.value.close = async options => {
        releases.push(options);
        return ok(undefined);
      };
      return result;
    };
    const gateway = new GatewayServer(undefined, adapter, memoryAcpLedgerBackend());
    const sessionId = openConnection(gateway, 'u');
    const send = (threadId?: string, connection = sessionId) => gateway.handleClientMessage({
      id: crypto.randomUUID(), version: '1.0', type: WsEventTypes.CLIENT_TURN_SEND,
      sessionId: connection, timestamp: Date.now(),
      payload: {
        userId: 'u', input: 'go', contextSnapshot: { userIntentHint: 'FREE_COACH' },
        agentOptions: { threadId },
      },
    });
    return { gateway, ledger: gateway.acpLedger, openings, releases, send, sessionId };
  }

  it('rejects an unbound connection before creating a provider session or reading learning data', async () => {
    const { gateway, openings, send } = fixture();
    try {
      let reads = 0;
      const build = gateway.contextBuilder.buildTurnSnapshot.bind(gateway.contextBuilder);
      gateway.contextBuilder.buildTurnSnapshot = (...args) => { reads++; return build(...args); };
      expect(await send(undefined, 'unknown')).toMatchObject({ ok: false, error: { code: 'E_SESSION_NOT_FOUND' } });
      expect({ reads, opens: openings.length }).toEqual({ reads: 0, opens: 0 });
    } finally {
      await gateway.activeTurns.shutdown();
    }
  });

  it('checks the effective lane, runtime and owner before opening a thread', async () => {
    const { gateway, ledger, openings, send } = fixture();
    try {
      for (const [userId, lane, runtimeId] of [
        ['other', 'coach', 'codex-native'], ['u', 'learning', 'codex-native'], ['u', 'coach', 'custom'],
      ] as const) {
        const id = crypto.randomUUID();
        ledger.recordSessionCreated({ acpSessionId: id, userId, lane, runtimeId });
        expect((await send(id)).ok).toBe(false);
      }
      expect((await send('unknown')).ok).toBe(false);
      expect(openings).toHaveLength(0);
      ledger.recordSessionCreated({ acpSessionId: 'mock-thread-stream', userId: 'u', lane: 'coach', runtimeId: 'codex-acp' });
      expect((await send('mock-thread-stream')).ok).toBe(true);
      expect(openings).toMatchObject([{ resumeThreadId: 'mock-thread-stream', restorePolicy: 'restore-only' }]);
    } finally {
      await gateway.activeTurns.shutdown();
    }
  });

  it('never reassigns an existing transcript when the adapter returns a colliding thread', async () => {
    const { gateway, ledger, releases, send, sessionId } = fixture();
    const id = 'mock-thread-stream';
    ledger.recordSessionCreated({ acpSessionId: id, userId: 'other', lane: 'coach', runtimeId: 'codex-native' });
    ledger.recordTurn(id, { user: 'before', agent: 'original', source: 'agent' });
    const before = ledger.getTranscriptItems(id);
    try {
      expect((await send()).ok).toBe(false);
      expect(ledger.getTranscriptItems(id)).toEqual(before);
      expect(releases).toEqual([{ preserveThread: true }]);
      expect(gateway.sessionManager.getAgentSession(sessionId, 'coach') ?? null).toBeNull();
    } finally {
      await gateway.activeTurns.shutdown();
    }
  });
});
