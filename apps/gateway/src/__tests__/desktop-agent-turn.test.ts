import { expect, test } from 'bun:test';
import { createDesktopAgent, type AgentRequest } from '../infrastructure/desktop-agent.js';
import { desktopOwner } from '../infrastructure/desktop-owner.js';
import {
  AcpConversationLedger,
  memoryAcpLedgerBackend,
} from '../runtime/acp-history/acp-conversation-ledger.js';

const selection = {
  language: 'ja',
  lane: 'coach',
  runtimeId: 'codex-native',
  tools: ['lookup'],
  control: false,
  fresh: false,
  explicitTools: false,
} as const;
const live = { threadId: 'thread', retired: false, matchingSelection: true, tools: ['lookup'] };
const receipt = {
  language: 'ja',
  lane: 'coach',
  runtimeId: 'codex-native',
  requested: 'thread',
  current: 'thread',
  decision: 'reuse',
  resume: null,
};
function setup(change: (ledger: AcpConversationLedger) => unknown) {
  const ledger = new AcpConversationLedger(memoryAcpLedgerBackend());
  ledger.recordSessionCreated({
    acpSessionId: 'thread',
    userId: desktopOwner,
    lane: 'coach',
    language: 'ja',
    runtimeId: 'codex-acp',
    model: 'private-model',
  });
  ledger.recordTurn('thread', { user: 'private-user-text', agent: 'private-reply' });
  const calls: AgentRequest[] = [];
  const agent = createDesktopAgent(ledger, async (input) => {
    if (input.operation !== 'studyAgent') throw new Error('unexpected request');
    calls.push(input);
    return { operation: 'studyAgent', userId: desktopOwner, action: 'turn', data: change(ledger) };
  });
  return { agent, calls };
}

test('only desktop binding metadata crosses the turn policy pipe', async () => {
  const { agent, calls } = setup(() => receipt);
  expect(await agent.plan({ ...selection, tools: ['lookup'] }, 'thread', live)).toEqual({
    ok: true,
    value: { decision: 'reuse', resume: undefined },
  });
  expect(JSON.stringify(calls)).not.toContain('private-');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.query).toMatchObject({
    action: 'turn',
    turn: {
      requested: { userId: desktopOwner, runtimeId: 'codex-native' },
      active: { binding: { id: 'thread' } },
    },
  });
  expect((await agent.plan({ ...selection, tools: [] }, 'absent', live)).ok).toBeFalse();
  expect(calls).toHaveLength(1);
});

test('rejects stale, malformed and cross-session desktop receipts before touching the live handle', async () => {
  const options = { ...selection, tools: ['lookup'] };
  for (const changed of [
    { requested: 'foreign' },
    { lane: 'learning' },
    { language: 'ko' },
    { runtimeId: 'custom' },
    { decision: 'open' },
    { current: 'other' },
    { decision: 'replace', resume: 'foreign' },
    { decision: 'reuse', resume: 'thread' },
    { decision: 'missing' },
    { extra: 1 },
  ]) {
    const { agent } = setup(() => ({ ...receipt, ...changed }));
    expect((await agent.plan(options, 'thread', live)).ok).toBeFalse();
  }
  const { agent } = setup((ledger) => {
    ledger.archive('thread');
    return receipt;
  });
  expect((await agent.plan(options, 'thread', live)).ok).toBeFalse();
});

test('does not restore a thread when a fresh tool surface was required', async () => {
  const { agent } = setup(() => ({ ...receipt, decision: 'replace', resume: 'thread' }));
  expect(
    (await agent.plan({ ...selection, tools: ['read'], explicitTools: true }, 'thread', live)).ok,
  ).toBeFalse();
});
