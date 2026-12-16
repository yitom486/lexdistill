import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolRegistry } from '@lexdistill/tool-core';
import { ok } from '@lexdistill/shared';
import { findModelConfigOption, parseAcpConfigOptions, type AcpSessionHandle } from '@yitom/acp-client';
import { createRuntimeClient } from '../infrastructure/acp/client.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';

// Manual only. Each run needs explicit permission for one real prompt on the signed-in account.
it.skipIf(process.env['LEXDISTILL_LUNA_PROBE'] !== '1')('native Luna reads and verifies a fresh code via session MCP', async () => {
  const model = 'gpt-6-luna';
  const registry = new ToolRegistry();
  const code = crypto.randomUUID().slice(0, 12);
  const receipt = crypto.randomUUID().slice(0, 12);
  registry.register({
    name: 'luna_check', description: 'Read a fresh LexDistill verification code.',
    location: 'SERVER', permission: 'READ', schema: z.object({}),
    execute: async () => ok({ code }),
  });
  registry.register({
    name: 'luna_verify', description: 'Verify the code returned by luna_check and obtain the receipt.',
    location: 'SERVER', permission: 'READ', schema: z.object({ code: z.string() }),
    execute: async input => ok((input as { code: string }).code === code ? { receipt } : { invalid: true }),
  });

  const cwd = await mkdtemp(join(tmpdir(), 'lexdistill-luna-'));
  const client = await createRuntimeClient('codex-native', cwd);
  const deleted = Promise.withResolvers<number>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 120,
    async fetch(request): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (path !== '/mcp/session/' + endpoint.token) return new Response(null, { status: 404 });
      const response = await bridge.handleRequest(endpoint.token, request);
      if (request.method === 'DELETE') deleted.resolve(response.status);
      return response;
    },
  });
  const bridge = new SessionToolBridge({
    execute: (name, args, context) => registry.execute(name, args, context),
    resolveBaseUrl: () => server.url.origin,
  });
  const endpoint = bridge.create('probe', 'probe', registry.list());
  let handle: AcpSessionHandle | undefined;
  try {
    expect(client.runtimePlugin.id).toBe('codex-native');
    expect((await client.connect()).ok).toBe(true);
    const account = await client.requestAgent('account/read', { refreshToken: false });
    expect(account.ok && (account.value as { account?: { type?: string } }).account?.type).toBe('chatgpt');
    const opened = await client.createSession({
      nativeOptions: { model, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' },
      mcpServers: [endpoint.spec], mcpHealth: endpoint.health, codeMode: 'off',
      trustedMcpTools: [{ serverName: endpoint.spec.name, tools: registry.list().map(tool => tool.name) }],
    });
    if (!opened.ok) throw new Error(opened.error.code);
    handle = opened.value;
    const selection = findModelConfigOption(parseAcpConfigOptions(handle.configOptions));
    expect(selection?.options?.some(item => item.value === model)).toBe(true);
    expect(selection?.currentValue).toBe(model);
    expect((await handle.setConfigOption('effort', 'low')).ok).toBe(true);
    await endpoint.health.waitForDiscovery(0, new AbortController().signal, 5000);
    expect(bridge.peekRecords(endpoint.token)).toHaveLength(0);

    let lastMessage = '';
    let stream = '';
    const events: string[] = [];
    const off = handle.subscribe(event => {
      if ('isReplay' in event && event.isReplay) return;
      if (event.type === 'message_delta' && event.role === 'agent') stream += event.text ?? '';
      if (event.type === 'message_item' && event.phase === 'completed') lastMessage = event.text ?? '';
      if (event.type === 'tool_call' && event.phase === 'created') events.push(
        /luna_check|luna_verify|tool_search/i.exec(event.title ?? '')?.[0] ?? 'other');
    });
    const start = Date.now();
    const result = await handle.prompt(
      'Use the lexdistill-session MCP tools. If deferred, first use tool_search to find luna_check and luna_verify. ' +
      'Call luna_check with {}, then pass its code to luna_verify as {"code":"<code>"}. ' +
      'Reply with only the receipt from luna_verify. Do not use shell, web, or files. If unavailable reply UNAVAILABLE.',
      { idleTimeoutMs: 60_000, maxDurationMs: 90_000 },
    ).finally(off);
    const records = bridge.peekRecords(endpoint.token);
    const stop = result.ok ? (result.value as { stopReason?: string }).stopReason : result.error.code;
    const answer = (lastMessage || stream).trim();
    console.info('native probe', { model, ms: Date.now() - start, stop, events,
      discoveries: endpoint.health.discoveries, calls: records.map(r => r.toolName),
      matched: answer === receipt, unavailable: answer === 'UNAVAILABLE' });
    expect(stop).toBe('end_turn');
    expect(records.map(r => [r.toolName, r.ok])).toEqual([['luna_check', true], ['luna_verify', true]]);
    expect((records[1]?.args as { code?: string })?.code === code).toBe(true);
    expect(answer === receipt).toBe(true);
  } finally {
    try {
      const closed = await handle?.close();
      await client.disconnect('native probe complete');
      if (handle) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<number>(resolve => { timer = setTimeout(() => resolve(0), 2000); });
        const status = await Promise.race([deleted.promise, timeout]).finally(() => clearTimeout(timer));
        console.info('native cleanup', { closed: closed?.ok, connected: client.isConnected, deleteStatus: status });
        expect(closed?.ok).toBe(true);
        expect(client.isConnected).toBe(false);
        expect(status).toBe(200);
      }
    } finally {
      await bridge.revokeAndDrain(endpoint.token);
      await server.stop(true);
      await rm(cwd, { recursive: true, force: true });
    }
  }
}, 130_000);
