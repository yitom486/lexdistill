import { describe, expect, it } from 'bun:test';
import { AcpAdapter, AcpAgentSession, type AcpPermissionPayload, type AcpPermissionResolution } from '../acp-adapter.js';
import type { AgentEvent } from '../../../contracts/event.js';

const HANDLE = {
  sessionId: 'acp-sess-1',
  prompt: async () => ({ ok: true as const, value: 'DONE' }),
  setConfigOption: async () => ({ ok: true as const, value: 'ok' }),
};

const PERMISSION = {
  sessionId: 'acp-sess-1',
  toolCall: { title: 'dictionary.lookup' },
  allowOptionId: 'allow-once',
};

// Real ACP prompts wait for the permission response before returning their terminal result.
function awaitingPermission(mode: string, trusted = false) {
  let done: (() => void) | undefined;
  const session = new AcpAgentSession('s1', HANDLE.sessionId, {
    ...HANDLE,
    isTrustedTool: () => trusted,
    async prompt() {
      await new Promise<void>(resolve => { done = resolve; });
      return HANDLE.prompt();
    },
  }, [], mode);
  async function request(input: AcpPermissionPayload) {
    try { return await session.requestPermission(input); }
    finally { done?.(); }
  }
  return { session, request };
}

function makeSession(approvalPolicy?: string) {
  return new AcpAgentSession('s1', 'acp-sess-1', HANDLE, [], approvalPolicy);
}

describe('AcpAgentSession send 文本回吐', () => {
  function chunkUpdate(text: string): Record<string, unknown> {
    return {
      sessionId: 'acp-sess-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    };
  }

  it('结果无文本字段（opencode 实测形状）时 COMPLETED 回吐累积增量，而非结果信封', async () => {
    // opencode 的 prompt 决议只有 stopReason/usage，没有文本；文本只走增量。
    const envelopeHandle = {
      ...HANDLE,
      prompt: async () => ({ ok: true as const, value: { stopReason: 'end_turn', usage: {} } }),
    };
    const session = new AcpAgentSession('s1', 'acp-sess-1', envelopeHandle, [], undefined);
    const events: AgentEvent[] = [];
    const consumer = (async () => {
      for await (const event of session.send({ message: 'hi' })) {
        events.push(event);
        if (event.type === 'COMPLETED') break;
      }
    })();
    // 决议前先推两段增量（模拟 opencode 粗粒度流式）
    session.pushUpdate(chunkUpdate('{"examples": ['));
    session.pushUpdate(chunkUpdate('{"sentence": "x"}]}'));
    await consumer;
    const completed = events.find((e) => e.type === 'COMPLETED');
    expect(completed).toMatchObject({
      type: 'COMPLETED',
      finalOutput: '{"examples": [{"sentence": "x"}]}',
    });
    expect(JSON.stringify(completed)).not.toContain('stopReason');
  });

  it('结果带文本时仍以结果文本为准（ACP 行为不变）', async () => {
    const session = makeSession(undefined);
    const events: AgentEvent[] = [];
    const consumer = (async () => {
      for await (const event of session.send({ message: 'hi' })) {
        events.push(event);
        if (event.type === 'COMPLETED') break;
      }
    })();
    session.pushUpdate(chunkUpdate('stale'));
    await consumer;
    expect(events.find((e) => e.type === 'COMPLETED')).toMatchObject({
      type: 'COMPLETED',
      finalOutput: 'DONE',
    });
  });
});

describe('AcpAgentSession approval', () => {
  it('revokes undecided requests at the prompt boundary before any later approval can grant trust', async () => {
    const finish = Promise.withResolvers<void>();
    const session = new AcpAgentSession('s', HANDLE.sessionId, {
      ...HANDLE,
      prompt: async () => { await finish.promise; return HANDLE.prompt(); },
    }, [], 'on-request');
    const stream = session.send({ message: 'one' })[Symbol.asyncIterator]();
    const first = stream.next();
    const pending = session.requestPermission({
      ...PERMISSION, rememberReadOnlyTool: true, mcpToolName: 'dictionary.lookup',
    });
    const approval = (await first).value;
    expect(approval.type).toBe('APPROVAL_REQUESTED');
    const late = session.requestPermission(PERMISSION);
    finish.resolve();
    const tail: AgentEvent[] = [];
    for (let event = await stream.next(); !event.done; event = await stream.next()) tail.push(event.value);
    try {
      expect((await session.submitApproval(approval.approvalId, 'acceptForSession')).ok).toBe(false);
      expect(await pending).toEqual({outcome: 'cancelled'});
      expect(await late).toEqual({outcome: 'cancelled'});
      expect(tail).toContainEqual({ type:'APPROVAL_RESOLVED', approvalId:approval.approvalId, decision:'cancel', reason:'interrupt' });
      expect(tail.at(-1)?.type).toBe('COMPLETED');
      expect(await Array.fromAsync(session.send({message:'two'}))).toMatchObject([{type:'COMPLETED'}]);
    } finally { await session.close(); }
  });

  it('never/缺席自动放行，不产生 APPROVAL_REQUESTED', async () => {
    for (const policy of [undefined, 'never'] as const) {
      const session = makeSession(policy);
      const stream = Array.fromAsync(session.send({ message: 'hi' }));
      const decided = await session.requestPermission(PERMISSION);
      await stream;
      expect(decided).toEqual({ outcome: 'selected', optionId: 'allow-once' });
    }
  });

  it('SDK 明示需要人工审批时不自动放行，撤销后拒绝迟到决策', async () => {
    const { session, request } = awaitingPermission('never');
    const controller = new AbortController();
    const stream = session.send({ message: 'hi' })[Symbol.asyncIterator]();
    const first = stream.next();
    const pending = request({
      ...PERMISSION, nonAutoApprovable: true, signal: controller.signal,
    });
    try {
      const event = (await first).value;
      expect(event.type).toBe('APPROVAL_REQUESTED');
      controller.abort();
      expect(await pending).toEqual({ outcome: 'cancelled' });
      expect((await session.submitApproval(event.approvalId, true)).ok).toBe(false);
    } finally {
      controller.abort();
      await session.close();
    }
  });

  it('拒绝仅含拒绝项的权限请求', async () => {
    const session = makeSession('never');
    const stream = Array.fromAsync(session.send({ message: 'hi' }));
    const result = await session.requestPermission({
      ...PERMISSION, allowOptionId: null,
    });
    expect(result).toEqual({ outcome: 'cancelled' });
    await stream;
  });

  it('显式策略挂起等决策：REQUESTED→submit→RESOLVED', async () => {
    const { session, request } = awaitingPermission('on-request');
    const events: AgentEvent[] = [];
    const consumer = (async () => {
      for await (const event of session.send({ message: 'hi' })) {
        events.push(event);
        if (event.type === 'APPROVAL_REQUESTED') {
          const res = await session.submitApproval(event.approvalId, 'accept');
          expect(res.ok).toBe(true);
        }
        if (event.type === 'COMPLETED') break;
      }
    })();
    const decided = await request(PERMISSION);
    await consumer;
    expect(decided).toEqual({ outcome: 'selected', optionId: 'allow-once' });
    expect(events.some(e => e.type === 'APPROVAL_REQUESTED')).toBe(true);
    expect(events.some(e => e.type === 'APPROVAL_RESOLVED' && e.decision === 'accept')).toBe(true);
    expect(events.some(e => e.type === 'COMPLETED')).toBe(true);
  });

  it('未知审批 id 明确拒绝；无允许项自动 cancelled', async () => {
    const session = makeSession('on-request');
    const unknown = await session.submitApproval('nope', 'accept');
    expect(unknown.ok).toBe(false);
    const auto = makeSession(undefined);
    const decided = await auto.requestPermission({ ...PERMISSION, allowOptionId: null });
    expect(decided).toEqual({ outcome: 'cancelled' });
  });

  it('usage_update 只读透传：数值存 latest，非数值忽略', () => {
    const session = makeSession(undefined);
    expect(session.getLastUsage()).toBeNull();
    session.pushUpdate({ sessionId: 'acp-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } });
    expect(session.getLastUsage()).toBeNull();
    session.pushUpdate({ sessionId: 'acp-sess-1', update: { sessionUpdate: 'usage_update', used: 23977, size: 258400 } });
    expect(session.getLastUsage()).toEqual({ used: 23977, size: 258400 });
    session.pushUpdate({ sessionId: 'acp-sess-1', update: { sessionUpdate: 'usage_update', used: 'many', size: null } });
    expect(session.getLastUsage()).toEqual({ used: 23977, size: 258400 });
  });

  it('pushUpdate 忽略 isReplay=true 的历史回放增量', () => {
    const session = makeSession(undefined);
    session.pushUpdate({
      sessionId: 'acp-sess-1',
      isReplay: true,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history' } },
    });
    expect(session.getLastUsage()).toBeNull();
  });

  it('interrupt 调用 handle.cancel 并取消挂起审批；无 cancel 时明确回 E_ACP_UNSUPPORTED', async () => {
    let cancelCalls = 0;
    const prompt = Promise.withResolvers<{ ok: true; value: { stopReason: string } }>();
    const cancelHandle = {

      ...HANDLE,
      prompt: () => prompt.promise,
      cancel: async () => {
        prompt.resolve({ ok: true, value: { stopReason: 'cancelled' } });
        cancelCalls += 1;
        return { ok: true as const };
      },
    };
    const withCancel = new AcpAgentSession('s1', 'acp-sess-1', cancelHandle, [], 'on-request');
    const consumer = Array.fromAsync(withCancel.send({ message: 'hi' }));
    const pending = withCancel.requestPermission(PERMISSION);
    const interrupted = await withCancel.interrupt();
    await consumer;
    expect(interrupted.ok).toBe(true);
    expect(cancelCalls).toBe(1);
    expect(await pending).toEqual({ outcome: 'cancelled' });

    const withoutCancel = makeSession(undefined);
    const unsupported = await withoutCancel.interrupt();
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) {
      expect(unsupported.error.code).toBe('E_ACP_UNSUPPORTED');
    }
  });

  it('closes without archiving an unverified thread, even for a temporary session', async () => {
    const calls: string[] = [];
    const session = new AcpAgentSession('probe', HANDLE.sessionId, {
      ...HANDLE,
      close: async () => { calls.push('close'); return { ok: true }; },
      delete: async () => { calls.push('delete'); return { ok: true }; },
    }, [], undefined, token => { calls.push(token); }, { ephemeral: true });
    session.attachMcpTokens(['revoke']);
    expect((await session.close({ preserveThread: true })).ok).toBe(true);
    expect((await session.close()).ok).toBe(true);
    expect(calls).toEqual(['revoke', 'close']);
  });

  it('close 按 ephemeral 分流 delete/close，容忍 ACP_UNSUPPORTED 并清理适配器会话表', async () => {
    const calls: string[] = [];
    let capturedOnPermission: ((payload: AcpPermissionPayload) => Promise<AcpPermissionResolution>) | undefined;
    let currentHandle = {
      ...HANDLE,
      sessionId: 'acp-temp',
      close: async () => {
        calls.push('close');
        return { ok: true as const };
      },
      delete: async () => {
        calls.push('delete');
        return { ok: false as const, error: { code: 'ACP_UNSUPPORTED', message: 'no delete' } };
      },
    };
    const adapter = new AcpAdapter({
      createClient: (callbacks) => {
        capturedOnPermission = callbacks.onPermissionRequest;
        return {
          connect: async () => ({ ok: true as const, value: {} }),
          createSession: async () => ({ ok: true as const, value: currentHandle }),
          disconnect: async () => undefined,
        };
      },
      buildMcpServers: () => [],
    });

    const ephemeralRes = await adapter.createSession({ sessionId: 's-eph', userId: 'u1', ephemeral: true });
    expect(ephemeralRes.ok).toBe(true);
    if (ephemeralRes.ok) {
      const stream = Array.fromAsync(ephemeralRes.value.send({ message: 'hi' }));
      expect(await capturedOnPermission?.({ ...PERMISSION, sessionId: 'acp-temp' })).toEqual({ outcome: 'selected', optionId: 'allow-once' });
      await stream;
      const closed = await ephemeralRes.value.close();
      expect(closed.ok).toBe(true);
      expect(calls).toEqual(['delete', 'close']);
      // 已从会话表移除：后续同 sessionId 权限回调保守拒绝而非命中已关闭会话
      expect(await capturedOnPermission?.({ ...PERMISSION, sessionId: 'acp-temp' })).toEqual({ outcome: 'cancelled' });
    }

    calls.length = 0;
    currentHandle = { ...currentHandle, sessionId: 'acp-persist' };
    const persistRes = await adapter.createSession({ sessionId: 's-per', userId: 'u1', ephemeral: false });
    expect(persistRes.ok).toBe(true);
    if (persistRes.ok) {
      const closed = await persistRes.value.close();
      expect(closed.ok).toBe(true);
      expect(calls).toEqual(['close']);
    }
  });

  it('pushSessionEvent 处理 agent/thought 流式增量并跳过 isReplay 历史回放', async () => {
    const envelopeHandle = {
      ...HANDLE,
      prompt: async () => ({ ok: true as const, value: { stopReason: 'end_turn' } }),
    };
    const session = new AcpAgentSession('s-ev', 'acp-sess-1', envelopeHandle, [], undefined);
    const events: AgentEvent[] = [];
    const consumer = (async () => {
      for await (const event of session.send({ message: 'hi' })) {
        events.push(event);
        if (event.type === 'COMPLETED') break;
      }
    })();
    session.pushSessionEvent({ sessionId: 'acp-sess-1', type: 'message_delta', role: 'agent', text: 'replay', isReplay: true });
    session.pushSessionEvent({ sessionId: 'acp-sess-1', type: 'message_delta', role: 'thought', text: 'thinking...' });
    session.pushSessionEvent({ sessionId: 'acp-sess-1', type: 'message_delta', role: 'agent', text: 'hello' });
    session.pushSessionEvent({
      sessionId: 'acp-sess-1',
      type: 'update',
      raw: { sessionId: 'acp-sess-1', update: { sessionUpdate: 'usage_update', used: 10, size: 100 } },
    });
    await consumer;
    expect(events.some(e => e.type === 'REASONING_DELTA' && e.delta === 'thinking...')).toBe(true);
    expect(events.find(e => e.type === 'COMPLETED')).toMatchObject({ type: 'COMPLETED', finalOutput: 'hello' });
    expect(session.getLastUsage()).toEqual({ used: 10, size: 100 });
  });

  it('audioAttachments 在 send 时组装含 text 与 audio 的 ACP blocks', async () => {
    let seenOptions: Record<string, unknown> | undefined;
    let initialText: string | undefined;
    const blockHandle = {
      ...HANDLE,
      capabilities: { audioPromptSupport: 'supported' as const },
      prompt: async (_text: string, options?: Record<string, unknown>) => {
        initialText = _text;
        seenOptions = options;
        return { ok: true as const, value: 'OK' };
      },
    };
    const session = new AcpAgentSession('s-aud', 'acp-sess-1', blockHandle, [], undefined);
    for await (const event of session.send({
      message: 'check audio',
      audioAttachments: [{ bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/wav' }],
    })) {
      if (event.type === 'COMPLETED') break;
    }
    expect(initialText).toBe('');
    expect(seenOptions?.['blocks']).toEqual([
      { type: 'text', text: 'check audio' },
      { type: 'audio', mimeType: 'audio/wav', data: Buffer.from([1, 2, 3]).toString('base64') },
    ]);
  });
});

describe('ACP cancellation proof', () => {
  for (const stopReason of ['cancelled', 'max_tokens', 'refusal', 'max_turn_requests']) {
    it('never completes partial output after ' + stopReason, async () => {
      const session = new AcpAgentSession('s', HANDLE.sessionId, {
        ...HANDLE, prompt: async () => ({ ok: true as const, value: { text: 'partial', stopReason } }),
      }, [], undefined);
      expect(await Array.fromAsync(session.send({ message: 'hi' }))).toMatchObject([
        { type: 'ERROR', error: { code: 'E_ACP_INCOMPLETE' } },
      ]);
    });
  }

  for (const reason of ['cancelled', 'end_turn']) {
    it('waits for prompt stopReason ' + reason + ' after notification', async () => {
      const prompt = Promise.withResolvers<{ ok: true; value: { stopReason: string } }>();
      const session = new AcpAgentSession('s', HANDLE.sessionId, {
        ...HANDLE, prompt: () => prompt.promise, cancel: async () => ({ ok: true }),
      }, [], undefined);
      const stream = Array.fromAsync(session.send({ message: 'hi' }));
      let settled = false;
      const cancelled = session.interrupt().then(result => { settled = true; return result; });
      await Bun.sleep(1);
      expect(settled).toBe(false);
      expect(await session.requestPermission(PERMISSION)).toEqual({ outcome: 'cancelled' });
      prompt.resolve({ ok: true, value: { stopReason: reason } });
      expect((await cancelled).ok).toBe(reason === 'cancelled');
      expect(await stream).toEqual([]);
      await session.close();
    });
  }

  it('restricts a temporary job to its exact registered tool, without approving engine actions or warnings',async()=>{
    const name='library.propose_toc';
    const decisions:AcpPermissionResolution[]=[];
    const session=new AcpAgentSession('job',HANDLE.sessionId,{...HANDLE,
      async prompt(){
        await Promise.resolve();
        for(const payload of [
          {},{mcpToolName:'unknown'},{mcpToolName:name,securityWarning:{message:'review'}},
          {mcpToolName:name,nonAutoApprovable:true},{mcpToolName:name},
        ])decisions.push(await session.requestPermission({...PERMISSION,...payload}));
        return HANDLE.prompt();
      },
    },[{name,businessName:name,description:'test',inputSchema:{}}],'never',undefined,{ephemeral:true,taskToolsOnly:true});
    for await (const ev of session.send({message:'test'})){
      if(ev.type==='APPROVAL_REQUESTED')throw new Error('no interactive prompts in a background job');
    }
    expect(decisions.map(d=>d.outcome)).toEqual(['cancelled','cancelled','cancelled','cancelled','selected']);
  });

  it('requires a release receipt and rejects permissions before the first prompt', async () => {
    const session = makeSession('never');
    expect(await session.requestPermission(PERMISSION)).toEqual({ outcome: 'cancelled' });
    expect(await session.close()).toMatchObject({ ok: false, error: { code: 'E_ACP_CLOSE_UNSUPPORTED' } });
  });

  it('disconnects the client even if a session never acknowledges close', async () => {
    let disconnected = 0;
    const never = Promise.withResolvers<{ ok: true }>();
    const adapter = new AcpAdapter({
      createClient: () => ({
        connect: async () => ({ ok: true, value: {} }),
        createSession: async () => ({ ok: true, value: { ...HANDLE, close: () => never.promise } }),
        disconnect: async () => { disconnected++; },
      }),
      buildMcpServers: () => [],
    });
    expect((await adapter.createSession({ userId: 'u', sessionId: 's' })).ok).toBe(true);
    try {
      await expect(adapter.shutdown('test', 20)).rejects.toThrow('未确认释放');
      expect(disconnected).toBe(1);
    } finally {
      never.resolve({ ok: true });
    }
  }, 500);

  it('closes a late handle after shutdown and revokes its MCP token', async () => {
    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const calls: string[] = [];
    const adapter = new AcpAdapter({
      createClient: () => ({
        connect: async () => ({ ok: true, value: {} }),
        createSession: async () => {
          opening.resolve();
          await resume.promise;
          return { ok: true, value: { ...HANDLE, close: async () => { calls.push('close'); return { ok: true }; } } };
        },
        disconnect: async () => {},
      }),
      buildMcpServers: () => [{}], resolveMcpToken: () => 'token',
      revokeMcpServer: token => { calls.push(token); },
    });
    const session = adapter.createSession({ userId: 'u', sessionId: 's' });
    await opening.promise;
    await adapter.shutdown();
    resume.resolve();
    expect((await session).ok).toBe(false);
    expect(calls.sort()).toEqual(['close', 'token']);
  });

  for (const stage of ['close','revoke'] as const) it('preserves failed '+stage+' when late setup is cancelled',async()=>{
    const controller=new AbortController();
    const calls:string[]=[];
    const adapter=new AcpAdapter({
      createClient:()=>({
        connect:async()=>({ok:true,value:{}}),
        createSession:async()=>{
          controller.abort();
          return {ok:true,value:{...HANDLE,close:async()=>{
            calls.push('close');
            if(stage==='close')return {ok:false as const,error:{code:'TEST',message:'private'}};
            return {ok:true as const};
          }}};
        },
        disconnect:async()=>{},
      }),
      buildMcpServers:()=>[{}],resolveMcpToken:()=>'token',
      revokeMcpServer:token=>{calls.push(token);if(stage==='revoke')throw new Error('private');},
    });
    try{
      const result=await adapter.createSession({userId:'u',sessionId:'s',signal:controller.signal});
      expect(result).toMatchObject({ok:false,error:{code:stage==='close'?'E_ACP_CLOSE':'E_MCP_CLEANUP'}});
      expect(String(!result.ok && result.error.message)).not.toContain('private');
      expect(calls.sort()).toEqual(['close','token']);
    }finally{await adapter.shutdown();}
  });

  it('revokes the bridge if opening fails', async () => {
    const revoked: string[] = [];
    const adapter = new AcpAdapter({
      createClient: () => ({
        connect: async () => ({ ok: true, value: {} }),
        createSession: async () => ({ ok: false, error: { message: 'no' } }),
        disconnect: async () => {},
      }),
      buildMcpServers: () => [{}], resolveMcpToken: () => 'token',
      revokeMcpServer: token => { revoked.push(token); },
    });
    expect((await adapter.createSession({ userId: 'u', sessionId: 's' })).ok).toBe(false);
    expect(revoked).toEqual(['token']);
  });
});

it('rechecks support before every audio send and never substitutes a text-only request', async () => {
  let state = 'supported';
  let prompts = 0;
  const session = new AcpAgentSession('audio', HANDLE.sessionId, {
    ...HANDLE,
    get capabilities() { return { audioPromptSupport: state }; },
    prompt: async () => { prompts++; return { ok: true as const, value: 'OK' }; },
  }, [], undefined);
  const input = { message: 'listen', audioAttachments: [{ bytes: new Uint8Array([1]), mimeType: 'audio/wav' }] };
  expect((await Array.fromAsync(session.send(input))).at(-1)?.type).toBe('COMPLETED');
  for (state of ['unsupported', 'transport-unavailable', 'unknown', 'unexpected']) {
    expect(await Array.fromAsync(session.send(input))).toMatchObject([{ type: 'ERROR' }]);
  }
  expect(prompts).toBe(1);
  expect((await Array.fromAsync(session.send({ message: 'text' }))).at(-1)?.type).toBe('COMPLETED');
});

it('会话审批只复用相同工具与参数，带警告的请求每次都询问', async () => {
  const { session, request } = awaitingPermission('session');
  const asks: string[] = [];
  async function run(path: string, securityWarning?: { message: string }) {
    const consume = (async () => {
      for await (const event of session.send({ message: 'test' })) {
        if (event.type !== 'APPROVAL_REQUESTED') continue;
        asks.push(path);
        await session.submitApproval(event.approvalId, 'accept');
      }
    })();
    const outcome = await request({
      ...PERMISSION, ...(securityWarning ? { securityWarning } : {}),
      params: { toolCall: { name: 'read', toolCallId: crypto.randomUUID(), rawInput: { path } } },
    });
    await consume;
    expect(outcome.outcome).toBe('selected');
  }
  await run('a');
  await run('a');
  await run('b');
  await run('a', { message: 'risk' });
  expect(asks).toEqual(['a', 'b', 'a']);
});

it('does not automatically trust a security warning, a question, or a mandatory confirmation', async () => {
  for (const extra of [{kind:'question' as const}, {securityWarning:{message:'risk'}}, {nonAutoApprovable:true}]) {
    const {session,request}=awaitingPermission('on-request',true);
    const stream=(async()=>{
      for await (const event of session.send({message:'test'})) {
        if (event.type==='APPROVAL_REQUESTED') await session.submitApproval(event.approvalId,'decline');
      }
    })();
    const result=await request({...PERMISSION,mcpToolName:'dictionary.lookup', ...extra});
    await stream;
    expect(result.outcome).toBe('cancelled');
  }
});

it('自动审批不代答问题，也不跳过安全警告', async () => {
  for (const extra of [{kind: 'question' as const}, {securityWarning: {message: 'risk'}}]) {
    const { session, request } = awaitingPermission('never');
    const consume = (async () => {
      for await (const event of session.send({message:'test'})) {
        if (event.type === 'APPROVAL_REQUESTED') await session.submitApproval(event.approvalId, 'decline');
      }
    })();
    const result = await request({...PERMISSION, ...extra});
    await consume;
    expect(result.outcome).toBe('cancelled');
  }
});

it('routes steering only to the live injectable ACP prompt and checks the receipt', async () => {
  const finished = Promise.withResolvers<{ ok: true; value: string }>();
  const calls: string[] = [];
  const handle = {
    ...HANDLE,
    controls: { steering: 'inject' },
    prompt: () => finished.promise,
    async steer(text: string) {
      calls.push(text);
      return text === 'deny' ? { ok: false, error: { message: 'denied' } } : { ok: true, value: null };
    },
  };
  const session = new AcpAgentSession('live', HANDLE.sessionId, handle, [], 'on-request');
  expect((await session.steer('before')).ok).toBe(false);
  const consume = (async () => { for await (const event of session.send({message:'start'})) {
    if (event.type === 'COMPLETED') break;
  } })();
  try {
    await Promise.resolve();
    expect((await session.steer('focus')).ok).toBe(true);
    expect((await session.steer('deny')).ok).toBe(false);
    handle.controls.steering = 'queue';
    expect((await session.steer('not injected')).ok).toBe(false);
    expect(calls).toEqual(['focus','deny']);
  } finally {
    finished.resolve({ok:true, value:'done'});
    await consume;
  }
  expect((await session.steer('after')).ok).toBe(false);
});

it('changes permission mode on the existing handle and clears explicit trust before switching', async () => {
  const calls: string[] = [];
  const handle = {
    ...HANDLE, controls: { steering: 'queue' },
    setTrustedMcpTools(rules: unknown[]) { calls.push('trust:' + rules.length); return {ok:true,value:undefined}; },
    setPermissionMode(mode: string) { calls.push(mode); return {ok:true,value:undefined}; },
  };
  const session = new AcpAgentSession('same', HANDLE.sessionId, handle, [], 'never');
  expect((await session.configureApproval('session')).ok).toBe(true);
  expect((await session.configureApproval('session')).ok).toBe(true);
  expect((await session.configureApproval('on-request')).ok).toBe(true);
  expect(calls).toEqual(['trust:0','session','trust:0','manual']);
  expect(session.threadId).toBe(HANDLE.sessionId);
});

it('does not disconnect a sibling when session/close is unavailable', async () => {
  let id = 0;
  let disconnected = 0;
  const adapter = new AcpAdapter({
    createClient: () => ({
      connect: async () => ({ ok: true, value: {} }),
      createSession: async () => ({ ok: true, value: {
        ...HANDLE, sessionId:'thread-' + ++id,
        close: async () => ({ok:false, error:{code:'ACP_UNSUPPORTED', message:'not advertised'}}),
      }}),
      disconnect: async () => { disconnected++; },
    }),
    buildMcpServers: () => [],
  });
  const open = (sessionId:string) => adapter.createSession({userId:'u',sessionId});
  const first = await open('first');
  const second = await open('second');
  if (!first.ok || !second.ok) throw Error('open');
  expect((await first.value.close()).ok).toBe(false);
  expect(disconnected).toBe(0);
  expect((await second.value.close()).ok).toBe(true);
  expect(disconnected).toBe(1);
  await adapter.shutdown();
  expect(disconnected).toBe(1);
});
