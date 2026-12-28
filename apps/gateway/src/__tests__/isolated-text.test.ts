import { expect, it } from 'bun:test';
import type { AgentAdapter, AgentSession, CreateSessionOptions, AgentEvent } from '@lexdistill/agent-runtime';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { runIsolatedText } from '../infrastructure/acp/isolated-text.js';

function mock(send: AgentSession['send'], options: { failStop?: boolean; failClose?: boolean; openDelay?: number } = {}) {
  const events: string[] = [];
  const creates: CreateSessionOptions[] = [];
  const failure = err(new BusinessError('E_TEST', 'unconfirmed', 'AGENT_RUNTIME'));
  const session: AgentSession = {
    sessionId: 'synthetic', send,
    submitApproval: async () => ok(undefined), submitToolResult: async () => ok(undefined), steer: async () => ok(undefined),
    interrupt: async () => { events.push('stop'); return options.failStop ? failure : ok(undefined); },
    close: async () => { events.push('close'); return options.failClose ? failure : ok(undefined); },
  };
  const adapter: AgentAdapter = {
    id: 'test', name: 'test', resumeSession: async () => failure,
    createSession: async o => {
      creates.push(o);
      if (options.openDelay) await Bun.sleep(options.openDelay);
      events.push('open');
      return ok(session);
    },
  };
  return { events, creates, input: {
    select: async () => adapter, userId: 'user', systemPrompt: 'no tools', message: 'safe', model: 'm', effort: 'low',
    timeoutMs: 200, cleanupMs: 150,
  } };
}

it('interrupts model discovery and waits for the last probe to release before acknowledging a timeout',async()=>{
  const m=mock(async function*(){yield {type:'COMPLETED',finalOutput:'never'};});
  let released=false;
  await expect(runIsolatedText({...m.input,timeoutMs:10,
    select:async(signal:AbortSignal)=>{
      await new Promise<void>(resolve=>signal?.addEventListener('abort',()=>resolve(),{once:true}));
      await Bun.sleep(15);
      released=true;
      return m.input.select();
    }
  })).rejects.toMatchObject({code:'E_TEXT_TIMEOUT'});
  expect(released).toBeTrue();
  expect(m.events).toEqual([]);
});

for (const where of ['probe','open'] as const) it('preserves cleanup failure during a cancelled '+where,async()=>{
  const state=mock(async function*(){throw new Error('must not send');});
  const controller=new AbortController();
  const failure=new BusinessError('E_ACP_CLOSE','release failed','AGENT_RUNTIME');
  const select=async()=>{
    const adapter=await state.input.select();
    if(where==='probe'){
      controller.abort();
      throw failure;
    }
    adapter.createSession=async()=>{
      controller.abort();
      return err(failure);
    };
    return adapter;
  };
  await expect(runIsolatedText({...state.input,select,signal:controller.signal})).rejects.toMatchObject({code:'E_TEXT_CLEANUP'});
  expect(state.events).toEqual([]);
});

it('creates separate temporary sessions, rejects tools, partial streams, and failed close', async () => {
  const a = mock(async function* () { yield { type: 'TEXT_DELTA', delta: 'draft' }; yield { type: 'COMPLETED', finalOutput: 'final' }; });
  expect(await runIsolatedText(a.input)).toBe('final');
  expect(await runIsolatedText(a.input)).toBe('final');
  expect(a.events).toEqual(['open','close','open','close']);
  expect(a.creates[0]).toMatchObject({ tools: [], codeMode: 'off', ephemeral: true, approvalPolicy: 'on-request', model: 'm', effort: 'low' });
  expect(a.creates[0]!.sessionId).not.toBe(a.creates[1]!.sessionId);
  const b = mock(async function* () { yield { type: 'TEXT_DELTA', delta: 'partial' }; });
  await expect(runIsolatedText(b.input)).rejects.toMatchObject({ code: 'E_TEXT_INCOMPLETE' });
  expect(b.events).toEqual(['open','stop','close']);
  const c = mock(async function* () { yield { type: 'TOOL_CALL_REQUESTED', callId: 'x', toolName: 'read', input: {} }; });
  await expect(runIsolatedText(c.input)).rejects.toMatchObject({ code: 'E_TEXT_TOOLS' });
  expect(c.events).toEqual(['open','stop','close']);
  const d = mock(async function* () { yield { type: 'COMPLETED', finalOutput: 'ok' }; }, { failClose: true });
  await expect(runIsolatedText(d.input)).rejects.toMatchObject({ code: 'E_TEXT_CLEANUP' });
});

it('aborts a live turn, waits for stop then close, and exposes unconfirmed cancellation', async () => {
  for (const failStop of [false,true]) {
    const controller = new AbortController();
    const m = mock(async function* (): AsyncIterable<AgentEvent> {
      controller.abort();
      yield { type: 'COMPLETED', finalOutput: 'late' };
    }, { failStop });
    await expect(runIsolatedText({ ...m.input, signal: controller.signal })).rejects.toMatchObject({
      code: failStop ? 'E_TEXT_STOP_UNCONFIRMED' : 'E_TEXT_CANCELLED',
    });
    expect(m.events).toEqual(['open','stop','close']);
    await expect(runIsolatedText({ ...m.input, signal: controller.signal })).rejects.toMatchObject({ code: 'E_TEXT_CANCELLED' });
    expect(m.creates).toHaveLength(1);
  }
});

it('bounds waits for open, stream and cleanup; late sessions close without a send', async () => {
  let sends = 0;
  const m = mock(async function* () { sends++; yield { type: 'COMPLETED', finalOutput: 'late' }; }, { openDelay: 35 });
  await expect(runIsolatedText({ ...m.input, timeoutMs: 5 })).rejects.toMatchObject({ code: 'E_TEXT_TIMEOUT' });
  expect(sends).toBe(0);
  expect(m.events).toEqual(['open','close']);
  const n = mock(async function* () {
    await Bun.sleep(35);
    yield { type: 'COMPLETED', finalOutput: 'late' };
  });
  await expect(runIsolatedText({ ...n.input, timeoutMs: 5 })).rejects.toMatchObject({ code: 'E_TEXT_TIMEOUT' });
  expect(n.events).toEqual(['open','stop','close']);
  const delayed = mock(async function* () { sends++; yield { type: 'COMPLETED', finalOutput: 'x' }; }, { openDelay: 45 });
  await expect(runIsolatedText({ ...delayed.input, timeoutMs: 3, cleanupMs: 4 })).rejects.toMatchObject({ code: 'E_TEXT_CLEANUP' });
  await Bun.sleep(60);
  expect(delayed.events).toEqual(['open','close']);
  expect(sends).toBe(0);
  const before = mock(async function* () { sends++; yield { type: 'COMPLETED', finalOutput: 'x' }; });
  await expect(runIsolatedText({ ...before.input, beforeSend: () => { throw new BusinessError('STALE', 'stale', 'VALIDATION'); } }))
    .rejects.toMatchObject({ code: 'STALE' });
  expect(before.events).toEqual(['open','close']);
  expect(sends).toBe(0);
});
