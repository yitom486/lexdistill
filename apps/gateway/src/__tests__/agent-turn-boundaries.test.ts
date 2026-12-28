import { expect, it } from 'bun:test';
import { createDesktopAgent } from '../infrastructure/desktop-agent.js';
import { desktopOwner } from '../infrastructure/desktop-owner.js';
import { AcpAgentSession, type AgentAdapter } from '@lexdistill/agent-runtime';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';

const userId = 'learner';
const handle = {
  sessionId: 'first',
  async prompt() {
    return ok('reply');
  },
  async setConfigOption() {
    return ok(null);
  },
  async close() {
    return ok(undefined);
  },
};

function fixture(userId = 'learner') {
  const repo = new DrizzleLearnerRepository(':memory:');
  const opened: string[] = [];
  const adapter: AgentAdapter = {
    id: 'test',
    name: 'test',
    async createSession(opts) {
      const id = opts.resumeThreadId ?? 'thread-' + opened.length;
      opened.push(id);
      const tools = (opts.tools ?? []).map((tool) => ({
        name: tool.name,
        businessName: tool.name,
        description: tool.description,
        inputSchema: {},
      }));
      return ok(
        new AcpAgentSession(opts.sessionId, id, { ...handle, sessionId: id }, tools, opts.approvalPolicy),
      );
    },
    async resumeSession() {
      throw new Error('requires a thread');
    },
  };
  const server = new GatewayServer(repo, adapter, memoryAcpLedgerBackend());
  const conn = server.sessionManager.createSession(userId, 'ja', 'UNKNOWN');
  if (!conn.ok) throw conn.error;
  const sessionId = conn.value.id;
  const request = (input: string, agentOptions: Record<string, unknown> = {}, lang = 'ja'): WsEnvelope => ({
    version: '1.0',
    id: crypto.randomUUID(),
    sessionId,
    timestamp: Date.now(),
    type: WsEventTypes.CLIENT_TURN_SEND,
    payload: {
      userId,
      input,
      intent: 'FREE_COACH',
      agentOptions: { lane: 'coach', ...agentOptions },
      contextSnapshot: { targetLanguage: lang },
    },
  });
  async function close() {
    await server.activeTurns.disconnect(sessionId);
    await server.acpAdapterPool.closeAll();
    repo.getRawDb().close();
  }
  return { server, opened, sessionId, request, close };
}

for (const mode of ['changed-language', 'duplicate-id'] as const)
  it('releases the opened desktop thread before sending on ' + mode, async () => {
    const { server, opened, request, close, sessionId } = fixture(desktopOwner);
    let sent = 0,
      closed = 0;
    server.agentAdapter.createSession = async (opts) => {
      opened.push('thread');
      return ok(
        new AcpAgentSession(
          opts.sessionId,
          'thread',
          {
            ...handle,
            sessionId: 'thread',
            async prompt() {
              sent++;
              return ok('reply');
            },
            async close() {
              closed++;
              return ok(undefined);
            },
          },
          [],
          'on-request',
        ),
      );
    };
    if (mode === 'duplicate-id')
      server.acpLedger.recordSessionCreated({
        acpSessionId: 'thread',
        userId: desktopOwner,
        lane: 'coach',
        runtimeId: 'codex-native',
        language: 'ja',
      });
    server.nativeAgent = createDesktopAgent(server.acpLedger, async (input) => {
      if (input.operation !== 'studyAgent') throw new Error('unexpected request');
      const action = input.query.action;
      if (mode === 'changed-language' && opened.length) return { error: 'stale' };
      const data =
        action === 'turn'
          ? {
              decision: 'open',
              current: null,
              requested: null,
              resume: null,
              language: 'ja',
              lane: 'coach',
              runtimeId: 'codex-native',
            }
          : { language: 'ja' };
      return { operation: 'studyAgent', action, userId: desktopOwner, data };
    });
    try {
      const result = await server.handleClientMessage(request('private request'));
      expect(opened).toHaveLength(1);
      expect(sent).toBe(0);
      expect(closed).toBe(1);
      expect(result).toMatchObject({
        ok: false,
        error: { code: mode === 'changed-language' ? 'E_AGENT_STALE' : 'E_SESSION_OWNER' },
      });
      expect(server.sessionManager.getAgentSession(sessionId, 'coach')).toBeUndefined();
      expect(server.acpLedger.has('thread')).toBe(mode === 'duplicate-id');
    } finally {
      await close();
    }
  });

it('starts a fresh conversation on explicit new, track change or archived ownership', async () => {
  const { server, opened, request, close } = fixture();
  const send = async (options: Record<string, unknown>, lang = 'ja') =>
    server.handleClientMessage(request('hello', options, lang));
  try {
    expect((await send({})).ok).toBeTrue();
    expect((await send({ threadId: 'thread-0' })).ok).toBeTrue();
    expect(opened).toEqual(['thread-0']);
    expect((await send({ fresh: true })).ok).toBeTrue();
    expect((await send({}, 'ko')).ok).toBeTrue();
    expect(opened).toEqual(['thread-0', 'thread-1', 'thread-2']);
    expect(server.acpLedger.archive('thread-2')).toBeTrue();
    expect((await send({}, 'ko')).ok).toBeTrue();
    expect(opened.at(-1)).toBe('thread-3');
    expect((await send({ threadId: 'thread-0' }, 'ko')).ok).toBeFalse();
    expect((await send({ threadId: 'thread-0', fresh: true })).ok).toBeFalse();
    expect((await send({ threadId: 'thread-0' })).ok).toBeTrue();
    expect(opened.at(-1)).toBe('thread-0');
  } finally {
    await close();
  }
});

it('does not acknowledge an interrupted open when the native handle did not close', async () => {
  const { server, sessionId, request, close } = fixture();
  const started = Promise.withResolvers<void>();
  server.agentAdapter.createSession = async (opts) => {
    started.resolve();
    await new Promise<void>((done) => opts.signal?.addEventListener('abort', () => done(), { once: true }));
    return err(new BusinessError('E_ACP_CLOSE', '未确认释放', 'AGENT_RUNTIME'));
  };
  try {
    const message = request('private');
    const running = server.handleClientMessage(message);
    await started.promise;
    const stopped = await server.activeTurns.interrupt(sessionId, 'coach', message.id);
    expect(stopped).toMatchObject({ ok: false, error: { code: 'E_ACP_CLOSE' } });
    expect(await running).toMatchObject({ ok: true, value: { payload: { status: 'FAILED' } } });
  } finally {
    await close();
  }
});

it('rejects late cancellation when an irreversible conversation control has started', async () => {
  const { server, sessionId, request, close } = fixture();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const controls = {
    ...handle,
    controls: { rewind: 'conversation' },
    async rewind() {
      entered.resolve();
      await release.promise;
      return ok(null);
    },
  };
  const session = new AcpAgentSession(sessionId + ':coach', 'first', controls, [], 'on-request');
  server.sessionManager.attachAgentSession(sessionId, session, 'coach');
  server.acpLedger.recordSessionCreated({
    acpSessionId: 'first',
    userId,
    lane: 'coach',
    runtimeId: 'codex-native',
  });
  server.acpLedger.recordTurn('first', { user: 'one', agent: 'reply' });
  server.acpLedger.recordTurn('first', { user: 'two', agent: 'reply' });
  try {
    const msg = request('/agent rewind 1 confirm', { threadId: 'first' });
    const running = server.handleClientMessage(msg);
    await entered.promise;
    const cancelled = server.activeTurns.interrupt(sessionId, 'coach', msg.id);
    const closed = server.activeTurns.disconnect(sessionId);
    release.resolve();
    await closed;
    const result = await running;
    expect((await cancelled).ok).toBeFalse();
    expect(result).toMatchObject({
      ok: true,
      value: { payload: { restoredItems: [{ text: 'one' }, { text: 'reply' }] } },
    });
    expect(server.acpLedger.getTranscriptItems('first')).toHaveLength(2);
  } finally {
    release.resolve();
    await close();
  }
});

it('requires a live approval and a consistent lane, turn and decision', async () => {
  const { server, sessionId, request, close } = fixture();
  const event = request('start');
  const session = new AcpAgentSession(sessionId + ':coach', 'first', handle, [], 'on-request');
  server.sessionManager.attachAgentSession(sessionId, session, 'coach');
  const decisions: string[] = [];
  session.submitApproval = async (id) => {
    decisions.push(id);
    return ok(undefined);
  };
  const send = (extra: Record<string, unknown>) =>
    server.handleClientMessage({
      ...event,
      type: WsEventTypes.CLIENT_APPROVAL_RESPOND,
      payload: {
        approvalId: 'ask',
        decision: 'accept',
        approved: true,
        lane: 'coach',
        turnId: event.id,
        ...extra,
      },
    });
  try {
    const responses: boolean[] = [];
    const result = await server.activeTurns.run(event, 'coach', undefined, async (turn) => {
      turn.sending = true;
      turn.session = session;
      for (const bad of [
        { turnId: 'expired' },
        { approved: false },
        { decision: 'bad' },
        { lane: 'other' },
        { lane: 'learning' },
      ]) {
        responses.push((await send(bad)).ok);
      }
      responses.push((await send({})).ok);
      return ok(event);
    });
    expect(result.ok).toBeTrue();
    expect(responses).toEqual([false, false, false, false, false, true]);
    expect((await send({})).ok).toBeFalse();
    expect(decisions).toEqual(['ask']);
  } finally {
    await close();
  }
});
