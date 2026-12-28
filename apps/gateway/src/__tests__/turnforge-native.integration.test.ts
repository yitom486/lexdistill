import { describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgentSession } from '@lexdistill/agent-runtime';
import { ok } from '@lexdistill/shared';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { DEFAULT_RUNTIME_ID } from '../runtime/router/runtime-catalog.js';

const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
const peer = process.env.LEXDISTILL_CODEX_TEST_SERVER;
const profile = { userId: 'test-only', sessionId: 'tab', ephemeral: false };
async function isolated(mode: string, test: (pool: AcpAdapterPool, log: () => string) => Promise<void>) {
  if (!host || !peer) throw new Error('Missing native test fixtures');
  const cwd = mkdtempSync(join(tmpdir(), 'lexdistill-native-'));
  const pool = new AcpAdapterPool({
    bridge: new SessionToolBridge({
      execute: async () => ok(null),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    }),
    workspaceRoot: cwd,
    createClient: async () => {
      throw new Error('SDK fallback');
    },
  });
  try {
    copyFileSync(peer, join(cwd, process.platform === 'win32' ? 'codex.exe' : 'codex'));
    writeFileSync(join(cwd, 'mode'), mode);
    // The real Gateway caches the adapter before binding the private review pipe.
    pool.get(DEFAULT_RUNTIME_ID);
    pool.attachNativeHost(host, {
      PATH: cwd,
      HOME: cwd,
      ACP_DATA_DIR: cwd,
      CODEX_HOME: cwd,
      USERPROFILE: cwd,
    });
    await test(pool, () => readFileSync(join(cwd, 'log'), 'utf8'));
  } finally {
    try {
      await pool.closeAll();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
}

describe.skipIf(!host && !peer)('TurnForge native desktop process', () => {
  it(
    'delivers ordered text once, resumes strictly and waits for actual cancellation',
    () =>
      isolated('steer-media', async (pool, log) => {
        const adapter = pool.get(DEFAULT_RUNTIME_ID);
        const opened = await adapter.createSession({ ...profile, model: 'fixture-model' });
        if (!opened.ok) throw opened.error;
        const session = opened.value;
        expect(session.threadId).toBe('saved');
        const events = await Array.fromAsync(session.send({ message: 'stream' }));
        expect(events).toEqual([
          ...Array.from('abcdef', (delta) => ({ type: 'TEXT_DELTA' as const, delta })),
          { type: 'COMPLETED', finalOutput: 'abcdef' },
        ]);
        expect((await session.close()).ok).toBeTrue();
        const resumed = await adapter.createSession({
          ...profile,
          resumeThreadId: 'saved',
          restorePolicy: 'restore-only',
        });
        if (!resumed.ok) throw resumed.error;
        const current = resumed.value;
        if (!(current instanceof AcpAgentSession)) throw new Error('missing native session');
        const turn = current.send({ message: 'hold' })[Symbol.asyncIterator]();
        expect((await turn.next()).value).toEqual({ type: 'TEXT_DELTA', delta: 'ready' });
        expect((await current.interrupt()).ok).toBeTrue();
        expect((await turn.next()).done).toBeTrue();
        expect((await current.close()).ok).toBeTrue();
        expect(log().match(/thread\/start/g)).toHaveLength(1);
        expect(log()).toContain('thread/resume');
        expect(log()).toContain('turn/interrupt');
      }),
    20000,
  );
  it('never creates a replacement thread after a failed restore', () =>
    isolated('steer-media', async (pool, log) => {
      const opened = await pool
        .get(DEFAULT_RUNTIME_ID)
        .createSession({ ...profile, resumeThreadId: 'missing' });
      expect(opened.ok).toBeFalse();
      expect(JSON.stringify(opened)).not.toContain('sensitive');
      expect(log()).toContain('thread/resume');
      expect(log()).not.toContain('thread/start');
    }));
  it('coalesces model discovery without opening a thread', () =>
    isolated('controls', async (pool, log) => {
      const options = () => pool.getRuntimeOptions(DEFAULT_RUNTIME_ID, { model: 'big' });
      for (const result of await Promise.all([options(), options()])) {
        expect(result).toMatchObject({ efforts: ['high'], audioPromptSupport: 'supported' });
      }
      expect(log().match(/model\/list/g)).toHaveLength(1);
      expect(log()).not.toContain('thread/start');
    }));
});
