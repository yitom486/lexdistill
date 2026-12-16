import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolRegistry } from '@lexdistill/tool-core';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { findModelConfigOption, parseAcpConfigOptions, type AcpSessionHandle } from '@yitom/acp-client';
import { createRuntimeClient } from '../infrastructure/acp/client.js';
import { nativeMcpCallbacks } from '../infrastructure/acp/native-mcp.js';
import { SESSION_MCP_SERVER_NAME, SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';

const model = 'gpt-6-luna';
const mode = process.env['LEXDISTILL_LUNA_PROBE'];
const resume = mode === 'resume';
const firstPrompt = 'Use only lexdistill-session MCP tools. Search for luna_check and luna_verify if deferred. ' +
  'Call luna_check once with {}. Wait for its result. Each MCP result contains JSON encoded in content[0].text. ' +
  'Parse that JSON first. Call luna_verify once with the exact string from the parsed code field as its code argument. ' +
  'Parse its JSON the same way. Reply only with its receipt, without formatting. No shell, web or files.';
const nextPrompt = 'Use only the lexdistill-session MCP tool luna_save. Search for it if deferred. ' +
  'Pass the exact receipt from your previous reply as the receipt argument once. ' +
  'Parse the JSON in content[0].text and reply only with its confirmation, without formatting. No shell, web or files.';

function challenge() {
  const registry = new ToolRegistry();
  const code = crypto.randomUUID();
  const receipt = crypto.randomUUID();
  const confirmation = crypto.randomUUID();
  const saved = new Set<string>();
  const invalid = () => err(new BusinessError('E_PROBE_INVALID', 'Invalid challenge response.', 'VALIDATION'));
  registry.register({
    name: 'luna_check', description: 'Read a fresh LexDistill verification code.',
    location: 'SERVER', permission: 'READ', schema: z.object({}),
    execute: async () => ok({ code }),
  });
  registry.register({
    name: 'luna_verify', description: 'Verify the code returned by luna_check and obtain the receipt.',
    location: 'SERVER', permission: 'READ', schema: z.object({ code: z.string() }),
    execute: async input => (input as { code: string }).code === code ? ok({ receipt }) : invalid(),
  });
  registry.register({
    name: 'luna_save', description: 'Save the previous receipt once in this in-memory test and return a confirmation.',
    location: 'SERVER', permission: 'WRITE', schema: z.object({ receipt: z.string() }),
    execute: async input => {
      if ((input as { receipt: string }).receipt !== receipt || saved.size) return invalid();
      saved.add(receipt);
      return ok({ confirmation });
    },
  });
  return { registry, code, receipt, confirmation, saved };
}

it('rejects incorrect or duplicate challenge input without exposing a receipt', async () => {
  const { registry, code, receipt, saved } = challenge();
  const context = { userId: 'probe', sessionId: 'probe' };
  const verify = (code: string) => registry.execute('luna_verify', { code }, context);
  const save = (receipt: string) => registry.execute('luna_save', { receipt }, context);
  expect((await verify('<code>')).ok).toBe(false);
  expect((await save('wrong')).ok).toBe(false);
  expect(saved.size).toBe(0);
  expect(await verify(code)).toEqual(ok({ receipt }));
  expect((await save(receipt)).ok).toBe(true);
  expect((await save(receipt)).ok).toBe(false);
  expect(saved.size).toBe(1);
});

// Manual only. One approved run sends one prompt, or at most two in explicit resume mode.
it.skipIf(mode !== '1' && !resume)('native Luna verifies a fresh code and optionally resumes with a new endpoint', async () => {
  const { registry, code, receipt, confirmation, saved } = challenge();
  const cwd = await mkdtemp(join(tmpdir(), 'lexdistill-luna-'));
  let active: { thread: string; token: string } | undefined;
  const deletes = new Map<string, ReturnType<typeof Promise.withResolvers<number>>>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 120,
    async fetch(request): Promise<Response> {
      const token = /^\/mcp\/session\/([^/]+)$/.exec(new URL(request.url).pathname)?.[1];
      if (!token || !deletes.has(token)) return new Response(null, { status: 404 });
      const response = await bridge.handleRequest(token, request);
      if (request.method === 'DELETE') deletes.get(token)?.resolve(response.status);
      return response;
    },
  });
  const bridge = new SessionToolBridge({
    execute: (name, args, context) => registry.execute(name, args, context),
    resolveBaseUrl: () => server.url.origin,
  });
  const client = await createRuntimeClient('codex-native', cwd, nativeMcpCallbacks('codex-native',
    (thread, name, tool) => !!active && active.thread === thread && name === SESSION_MCP_SERVER_NAME &&
      tool === 'luna_save' && bridge.canRequestTool(active.token, tool)));

  async function run(thread?: string) {
    const tools = registry.list().filter(tool => (tool.name === 'luna_save') === !!thread);
    const endpoint = bridge.create('probe', 'probe', tools);
    const deleted = Promise.withResolvers<number>();
    deletes.set(endpoint.token, deleted);
    let handle: AcpSessionHandle | undefined;
    try {
      const opened = await client.createSession({
        nativeOptions: { model, sandbox: 'read-only', approvalPolicy: thread ? 'on-request' : 'never',
          ...(!thread ? { ephemeral: !resume } : {}) },
        ...(thread ? { resumeSessionId: thread, restorePolicy: 'restore-only', suppressReplayUpdates: true } : {}),
        mcpServers: [endpoint.spec], mcpHealth: endpoint.health, codeMode: 'off',
      });
      if (!opened.ok) throw new Error(opened.error.code);
      handle = opened.value;
      if (thread) {
        expect(handle.sessionId === thread && handle.openReport.sessionRestored).toBe(true);
        active = { thread, token: endpoint.token };
      }
      const selection = findModelConfigOption(parseAcpConfigOptions(handle.configOptions));
      expect(selection?.options?.some(item => item.value === model)).toBe(true);
      expect(selection?.currentValue).toBe(model);
      expect((await handle.setConfigOption('effort', 'low')).ok).toBe(true);
      await endpoint.health.waitForDiscovery(0, new AbortController().signal, 5000);
      expect(bridge.peekRecords(endpoint.token)).toHaveLength(0);

      let lastMessage = '';
      let stream = '';
      const off = handle.subscribe(event => {
        if ('isReplay' in event && event.isReplay) return;
        if (event.type === 'message_delta' && event.role === 'agent') stream += event.text ?? '';
        if (event.type === 'message_item' && event.phase === 'completed') lastMessage = event.text ?? '';
      });
      const start = Date.now();
      const result = await handle.prompt(thread ? nextPrompt : firstPrompt,
        { idleTimeoutMs: 60_000, maxDurationMs: 90_000 }).finally(off);
      const records = bridge.peekRecords(endpoint.token);
      const stop = result.ok ? (result.value as { stopReason?: string }).stopReason : result.error.code;
      const answer = (lastMessage || stream).trim();
      const matched = answer === (thread ? confirmation : receipt);
      const inputMatched = thread ? saved.has(receipt) : (records[1]?.args as { code?: string })?.code === code;
      const calls = records.map(r => [r.toolName, r.ok]);
      console.info('native probe', { model, ms: Date.now() - start, stop, restored: !!thread,
        discoveries: endpoint.health.discoveries, calls, inputMatched, matched });
      expect(stop).toBe('end_turn');
      expect(calls).toEqual(thread ? [['luna_save', true]] : [['luna_check', true], ['luna_verify', true]]);
      expect(inputMatched).toBe(true);
      expect(matched).toBe(true);
      return handle.sessionId;
    } finally {
      active = undefined;
      try {
        if (handle) expect((await handle.close()).ok).toBe(true);
      } finally {
        await bridge.revokeAndDrain(endpoint.token);
      }
    }
  }

  try {
    expect(client.runtimePlugin.id).toBe('codex-native');
    expect((await client.connect()).ok).toBe(true);
    const account = await client.requestAgent('account/read', { refreshToken: false });
    expect(account.ok && (account.value as { account?: { type?: string } }).account?.type).toBe('chatgpt');
    const thread = await run();
    expect(!!thread).toBe(true);
    if (resume) await run(thread);
  } finally {
    try {
      await client.disconnect('native probe complete');
      expect(client.isConnected).toBe(false);
      for (const deleted of deletes.values()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<number>(resolve => { timer = setTimeout(() => resolve(0), 2000); });
        const status = await Promise.race([deleted.promise, timeout]).finally(() => clearTimeout(timer));
        console.info('native cleanup', { connected: client.isConnected, deleteStatus: status });
        expect(status).toBe(200);
      }
    } finally {
      await server.stop();
      await rm(cwd, { recursive: true, force: true });
    }
  }
}, resume ? 250_000 : 130_000);
