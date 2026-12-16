import { expect, it } from 'bun:test';
import type { AgentAdapter, AgentInput, AgentSession } from '@lexdistill/agent-runtime';
import { ok, type AudioPromptSupport } from '@lexdistill/shared';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';

const pcm = Buffer.alloc(3200, 42);
const header = Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000', 'hex');
header.writeUInt32LE(pcm.length + 36, 4);
header.writeUInt32LE(pcm.length, 40);
const wave = Buffer.concat([header, pcm]);
const clip = { data: wave.toString('base64'), mimeType: 'audio/wav' };

async function fixture() {
  const received: AgentInput[] = [];
  let opens = 0;
  let support: AudioPromptSupport = 'supported';
  let wait = false;
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const session: AgentSession = {
    sessionId: 'voice', threadId: 'voice-thread',
    get audioPromptSupport() { return support; },
    async *send(input) {
      received.push(input);
      started.resolve();
      if (wait) await stopped.promise;
      yield { type: 'COMPLETED', finalOutput: 'こんにちは' };
    },
    close: async () => ok(undefined),
    interrupt: async () => { stopped.resolve(); return ok(undefined); },
    steer: async () => ok(undefined),
    submitApproval: async () => ok(undefined),
    submitToolResult: async () => ok(undefined),
  };
  const adapter = { id: 'test', name: 'test',
    createSession: async () => { opens++; return ok(session); },
    resumeSession: async () => ok(session),
  } as AgentAdapter;
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo, adapter, memoryAcpLedgerBackend());
  const init = server.sessionManager.createSession('learner','ja','N5');
  if (!init.ok) throw init.error;
  const events: WsEnvelope[] = [];
  const send = (audio: unknown, intent = 'FREE_COACH') => server.handleClientMessage({
    id: 'test', type: WsEventTypes.CLIENT_TURN_SEND, version: '1.0', timestamp: Date.now(),
    sessionId: init.value.id, payload: { userId: 'learner', input: '请根据原音回答', audio, intent },
  }, event => events.push(event));
  return { send, events, received, opens: () => opens, support: (value: AudioPromptSupport) => { support = value; },
    ledger: () => server.acpLedger.getTranscriptItems('voice-thread'),
    startHanging: () => { wait = true; return started.promise; },
    interrupt: () => server.handleClientMessage({
      id: 'stop', type: WsEventTypes.CLIENT_TURN_INTERRUPT, version: '1.0', timestamp: Date.now(),
      sessionId: init.value.id, payload: { lane: 'coach', turnId: 'test' },
    }),
    async close() {
      await server.activeTurns.shutdown();
      await server.acpAdapterPool.closeAll();
      await server.telemetry.shutdown();
      repo.getRawDb().close();
    },
  };
}

it('rejects malformed, oversize and out-of-scope voice turns before session creation', async () => {
  const f = await fixture();
  try {
    const damaged = Buffer.from(wave);
    damaged.writeUInt32LE(44100, 24);
    for (const audio of [null, {}, { ...clip, mimeType: 'audio/mp3' }, { ...clip, data: 'AAAA' },
      { ...clip, data: clip.data + '!' }, { ...clip, data: damaged.toString('base64') },
      { ...clip, data: 'A'.repeat(1_300_000) }, { ...clip, transcript: 'fallback' }]) {
      expect((await f.send(audio)).ok).toBe(false);
    }
    expect((await f.send(clip, 'EXPLAIN')).ok).toBe(false);
    expect(f.opens()).toBe(0);
  } finally { await f.close(); }
});

it('delivers the exact recording once without serializing it into content or history, then rechecks the session', async () => {
  const f = await fixture();
  try {
    const response = await f.send(clip);
    expect(response.ok && response.value.payload).toMatchObject({ source: 'agent', status: 'COMPLETED' });
    const input = f.received[0]!;
    expect(input.audioAttachments?.[0]?.mimeType).toBe('audio/wav');
    expect(Buffer.from(input.audioAttachments![0]!.bytes).equals(wave)).toBe(true);
    expect(JSON.stringify([input.message, input.contextSnapshot, f.events, f.ledger()])).not.toContain(clip.data);
    for (const value of ['unsupported','unknown','transport-unavailable'] as const) {
      f.support(value);
      const denied = await f.send(clip);
      expect(!denied.ok && denied.error.code).toBe('E_AUDIO_INPUT');
    }
    expect(f.received).toHaveLength(1);
  } finally { await f.close(); }
});

it('stops an in-flight recording request with no late transcript', async () => {
  const f = await fixture();
  try {
    const started = f.startHanging();
    const running = f.send(clip);
    await started;
    expect((await f.interrupt()).ok).toBe(true);
    const response = await running;
    expect(response.ok && response.value.payload).toMatchObject({ status: 'INTERRUPTED' });
    expect(f.ledger()).toHaveLength(0);
    expect(f.events.filter(e => e.type === WsEventTypes.AGENT_TURN_COMPLETED)).toHaveLength(1);
  } finally { await f.close(); }
});
