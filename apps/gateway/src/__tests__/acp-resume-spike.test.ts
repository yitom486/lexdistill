import { expect, it } from 'bun:test';
import { tmpdir } from 'node:os';
import { ToolRegistry } from '@lexdistill/tool-core';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { DictionaryLookupInputSchema, DictionaryLookupTool } from '../modules/dictionary/tools/dictionary-lookup-tool.js';
import { FlashcardsDueInputSchema, FlashcardsDueTool } from '../modules/flashcards/tools/flashcards-due-tool.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';

const lookup = { language: 'ja', query: '学校' } as const;
const due = { userId: 'spike', language: 'ja' } as const;

it('keeps the manual ACP resume inputs aligned with the application tools', () => {
  expect(DictionaryLookupInputSchema.parse(lookup)).toEqual(lookup);
  expect(FlashcardsDueInputSchema.parse(due)).toEqual(due);
});

// Explicitly authorized live runs only. Both prompts use the production gateway pool and session bridge.
it.skipIf(process.env['LINGUA_ACP_SPIKE'] !== '1')('ACP resumes the same thread with fresh, usable application tools', async () => {
  const repo = new DrizzleLearnerRepository(':memory:');
  const registry = new ToolRegistry();
  const dictionary = new DictionaryLookupTool(repo);
  const flashcards = new FlashcardsDueTool(repo);
  registry.register(dictionary);
  registry.register(flashcards);
  const tokens = new Set<string>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 120,
    fetch(request): Promise<Response> | Response {
      const token = /^\/mcp\/session\/([^/]+)$/.exec(new URL(request.url).pathname)?.[1];
      if (!token) return new Response(null, { status: 404 });
      if (bridge.getHealth(token)) tokens.add(token);
      return bridge.handleRequest(token, request);
    },
  });
  const bridge = new SessionToolBridge({
    execute: (name, args, context) => registry.execute(name, args, context),
    resolveBaseUrl: () => server.url.origin,
  });
  const pool = new AcpAdapterPool({ bridge, workspaceRoot: tmpdir() });
  const adapter = pool.get('codex-native');

  async function round(sessionId: string, name: string, args: object, thread?: string) {
    const opened = await adapter.createSession({
      sessionId, userId: 'spike', tools: registry.list(), model: 'gpt-6-luna', effort: 'low',
      ...(thread ? { resumeThreadId: thread, restorePolicy: 'restore-only' } : {}),
    });
    if (!opened.ok) throw opened.error;
    const session = opened.value;
    const active = [...tokens].filter(token => bridge.getHealth(token));
    try {
      expect(active).toHaveLength(1);
      if (thread) expect(session.threadId).toBe(thread);
      const message = `Only use lexdistill-session MCP. Find ${name} if deferred. Call ${name} once with ${JSON.stringify(args)}. ` +
        'Wait for its result and reply DONE. Do not use any other tools, files, shell or web.';
      let output = '';
      let completed = false;
      for await (const event of session.send({ message })) {
        if (event.type === 'ERROR') throw event.error;
        if (event.type === 'TEXT_DELTA') output += event.delta;
        if (event.type === 'COMPLETED') completed = true;
      }
      expect(completed).toBe(true);
      expect(output.trim().length).toBeGreaterThan(0);
      expect(bridge.takeRecords(active[0]!).map(record => ({
        toolName: record.toolName, args: record.args, ok: record.ok,
      }))).toEqual([{ toolName: name, args, ok: true }]);
      if (!session.threadId) throw new Error('Missing native thread ID');
      return session.threadId;
    } finally {
      expect((await session.close()).ok).toBe(true);
      expect(bridge.getHealth(active[0]!)).toBeUndefined();
    }
  }

  try {
    const thread = await round('spike-1', dictionary.name, lookup);
    await round('spike-2', flashcards.name, due, thread);
    expect(tokens.size).toBe(2);
  } finally {
    try { await pool.closeAll(); }
    finally {
      server.stop(true);
      repo.getRawDb().close();
    }
  }
}, 240_000);
