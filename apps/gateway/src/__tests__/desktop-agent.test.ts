import { test, expect } from 'bun:test';
import {
  AcpConversationLedger,
  memoryAcpLedgerBackend,
} from '../runtime/acp-history/acp-conversation-ledger.js';

const userId = 'student_web_01';
const session = { userId, acpSessionId: 'live', lane: 'coach', runtimeId: 'codex-native' };

test('消息、标题和预览的 UTF-16 边界不会产生损坏的代理对', () => {
  const ledger = new AcpConversationLedger(memoryAcpLedgerBackend());
  ledger.recordSessionCreated(session);
  const message = 'x'.repeat(3999) + '😀';
  const title = 'z'.repeat(119) + '🪼';
  ledger.recordTurn('live', { user: title, agent: message });
  expect(ledger.queueAdd('live', message).message).toBe('x'.repeat(3999) + '…');
  expect(ledger.getTranscriptItems('live')?.[1]?.text).toBe('x'.repeat(3999) + '…');
  expect(ledger.listConversations()[0]?.name).toBe('z'.repeat(119) + '…');
});

test('归档后不再允许带练续写、回放或保留待发队列', () => {
  const ledger = new AcpConversationLedger(memoryAcpLedgerBackend());
  ledger.recordSessionCreated(session);
  ledger.queueAdd('live', 'message');
  expect(ledger.archive('live')).toBeTrue();
  expect(ledger.owns('live', userId, session.lane, session.runtimeId)).toBeFalse();
  expect(ledger.isCoachSession('live')).toBeFalse();
  expect(ledger.queueCount('live')).toBe(0);
});

test('用户操作无法持久化时不得修改当前会话或清空待发消息', () => {
  let fail = false;
  const ledger = new AcpConversationLedger({
    load: () => null,
    save: () => {
      if (fail) throw new Error('read-only');
    },
  });
  ledger.recordSessionCreated(session);
  ledger.queueAdd('live', 'keep');
  fail = true;
  expect(() => ledger.rename('live', 'wrong')).toThrow();
  expect(ledger.listConversations()[0]?.name).toBe('新的对话');
  expect(() => ledger.archive('live')).toThrow();
  expect(ledger.queueCount('live')).toBe(1);
  expect(ledger.isCoachSession('live')).toBeTrue();
});
