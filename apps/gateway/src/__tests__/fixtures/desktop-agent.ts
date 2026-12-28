import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import type { WsEnvelope } from '@lexdistill/protocol';
import { GatewayServer } from '../../runtime/gateway-runtime.js';
import { DrizzleLearnerRepository } from '../../infrastructure/drizzle-learner-repository.js';
import { memoryAcpLedgerBackend } from '../../runtime/acp-history/acp-conversation-ledger.js';
import { nativeFixture } from './native-agent.js';

export const userId = 'isolated';
export const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
export type Run = {
  repo: DrizzleLearnerRepository;
  gateway: GatewayServer;
  session: string;
  send: (
    type: WsEnvelope['type'],
    payload: unknown,
    emit?: (event: WsEnvelope, turnId: string) => void,
  ) => ReturnType<GatewayServer['handleClientMessage']>;
  dir: string;
  trace: () => string;
};
export async function withAgent(test: (run: Run) => Promise<void>) {
  if (!host) throw new Error('Missing native host');
  const fixture = nativeFixture();
  const repo = new DrizzleLearnerRepository(':memory:');
  const gateway = new GatewayServer(repo, undefined, memoryAcpLedgerBackend(), undefined, {
    totalMs: 12_000,
  });
  const http = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const token = /^\/mcp\/session\/([^/]+)$/.exec(new URL(req.url).pathname)?.[1];
      return token
        ? gateway.sessionToolBridge.handleRequest(token, req)
        : new Response(null, { status: 404 });
    },
  });
  try {
    gateway.mcpBaseUrl = http.url.origin;
    gateway.acpAdapterPool.attachNativeHost(host, fixture.env);
    const session = gateway.sessionManager.createSession(userId, 'ja', 'N5');
    if (!session.ok) throw session.error;
    const send: Run['send'] = (type, payload, emit) => {
      const req: WsEnvelope = {
        type,
        id: crypto.randomUUID(),
        version: '1.0',
        sessionId: session.value.id,
        timestamp: Date.now(),
        payload,
      };
      return gateway.handleClientMessage(req, (e) => emit?.(e, req.id));
    };
    const trace = () =>
      existsSync(join(fixture.dir, 'trace')) ? readFileSync(join(fixture.dir, 'trace'), 'utf8') : '';
    try {
      await test({ repo, gateway, session: session.value.id, send, trace, dir: fixture.dir });
    } catch (error) {
      console.error(trace());
      throw error;
    }
  } finally {
    try {
      await gateway.activeTurns.shutdown();
      await gateway.acpAdapterPool.closeAll();
    } finally {
      await http.stop(true);
      await gateway.telemetry.shutdown();
      repo.getRawDb().close();
      fixture.close();
    }
  }
}
