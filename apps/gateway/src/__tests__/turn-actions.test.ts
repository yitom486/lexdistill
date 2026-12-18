import { expect, it } from 'bun:test';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
import { WsEventTypes } from '@lexdistill/protocol';
import { ok } from '@lexdistill/shared';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { ActiveTurn } from '../runtime/session/active-turns.js';
import { handleToolResult } from '../runtime/handlers/control-handlers.js';
import { streamAgent } from '../runtime/handlers/agent-stream.js';
import { TurnActions } from '../runtime/mcp/turn-actions.js';
import { UiNavigateTool } from '../transport/tools/ui-command-tools.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';

const tool = new UiNavigateTool();
const args = { target: 'CARDS' };
const signal = new AbortController().signal;

it('missing, interrupted and revoked UI requests do not signal success', async () => {
  for (const stop of ['timeout', 'interrupt', 'revoke']) {
    const gate = new TurnActions(20);
    const controller = new AbortController();
    const sent = Promise.withResolvers<string>();
    const close = gate.bind('s', 'ws', async () => true, msg => sent.resolve(msg.callId));
    const outcome = gate.run('s', tool, args, controller.signal, async () => ok(args));
    const callId = await sent.promise;
    if (stop === 'interrupt') close();
    if (stop === 'revoke') controller.abort();
    expect((await outcome).ok).toBe(false);
    expect(gate.settle('ws', { callId, toolName: tool.name, ok: true })).toBe(false);
    close();
  }
});

it('the live ACP policy controls dispatch, a matching WS receipt completes the call', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const server = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
  try {
    for (const policy of ['never', 'on-request']) {
      const turn = new ActiveTurn('t', 'coach');
      const events: string[] = [];
      const session = new AcpAgentSession('s', 'thread', {
        sessionId: 'thread',
        async setConfigOption() { return ok('ok'); },
        async prompt() {
          await Promise.resolve();
          const result = await server.turnActions.run('s', tool, args, signal, async () => ok(args));
          return ok(result.ok ? 'confirmed' : 'failed');
        },
      }, [], policy);
      const result = await streamAgent(server, turn, 'ws', session, { message: 'cards' }, event => {
        if (event.type === WsEventTypes.AGENT_APPROVAL_REQUEST) {
          events.push('approval');
          session.settleApproval((event.payload as { approvalId: string }).approvalId, 'accept');
        }
        if (event.type === WsEventTypes.AGENT_TOOL_CALL) {
          const command = event.payload as { clientCommand?: boolean };
          if (command.clientCommand) events.push('ui');
          void handleToolResult(server, { ...event, type: WsEventTypes.CLIENT_TOOL_RESULT, payload: { ...command, ok: true } });
        }
      });
      expect(result).toEqual(ok('confirmed'));
      expect(events).toEqual(policy === 'never' ? ['ui'] : ['approval', 'ui']);
      expect((await server.turnActions.run('s', tool, args, signal, async () => ok(args))).ok).toBe(false);
      await session.close();
    }
  } finally {
    await server.telemetry.shutdown();
    repo.getRawDb().close();
  }
});
