import { it, expect, describe } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveAcpProvider } from '@yitom/acp-client/internal';
import { nativeFixture } from './fixtures/native-agent.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { TextbookMcpRegistry } from '../modules/library/mcp/textbook-mcp-server.js';
import { createTextbookMcpRoutes } from '../modules/library/mcp/textbook-mcp-routes.js';
import { executeTextbookPipeline } from '../modules/library/application/textbook-pipeline.js';
import {
  bootAgentpoolChapters,
  closeAgentpoolChapters,
} from '../modules/library/application/agentpool-textbook-runner.js';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { ok } from '@lexdistill/shared';
import { fitsNativeChapter } from '../infrastructure/turnforge/chapter.js';

const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
const settings = {
  userId: 'owner',
  documentId: 'synthetic',
  runtimeId: 'codex-native',
  model: 'test-lex',
  effort: 'low',
};
async function fixture(runtimeId: string = settings.runtimeId) {
  if (!host) throw new Error('Native desktop executable required');
  const cli = nativeFixture();
  const repo = new DrizzleLearnerRepository(':memory:');
  const registry = new TextbookMcpRegistry({ repo });
  const routes = createTextbookMcpRoutes(registry);
  const seen = new Set<string>();
  const http = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      seen.add(req.url);
      return routes.fetch(req);
    },
  });
  const gatewayBaseUrl = http.url.origin;
  const pool = new AcpAdapterPool({
    bridge: new SessionToolBridge({ execute: async () => ok(null), resolveBaseUrl: () => gatewayBaseUrl }),
    workspaceRoot: cli.dir,
    createClient: async () => {
      throw new Error('Unexpected SDK call');
    },
  });
  pool.attachNativeHost(host, { ...cli.env, ACP_DATA_DIR: cli.dir });
  const openChapterDriver = pool.openChapterDriver.bind(pool);
  const input = {
    ...settings,
    runtimeId,
    gatewayBaseUrl,
    registry,
    workingDirectory: cli.dir,
    openChapterDriver,
  };
  return {
    input,
    pool,
    repo,
    registry,
    seen,
    routes,
    trace: () => readFileSync(join(cli.dir, 'trace'), 'utf8'),
    async close() {
      try {
        await pool.closeAll();
      } finally {
        await http.stop(true);
        repo.getRawDb().close();
        cli.close();
      }
    },
  };
}

describe.skipIf(!host)('Desktop textbook native workers', () => {
  it('does not finish a lease until its opening process has exited', async () => {
    const t = await fixture();
    writeFileSync(join(t.input.workingDirectory, 'silent'), '');
    const boot = await bootAgentpoolChapters(t.input, 1);
    const { driver } = boot;
    try {
      const lease = await driver.acquire();
      const opening = driver.prepare!(lease, '[[private]]', undefined, new AbortController().signal).then(
        () => true,
        () => false,
      );
      const deadline = Date.now() + 5000;
      const log = join(t.input.workingDirectory, 'trace');
      while (Date.now() < deadline && (!existsSync(log) || !t.trace().includes('silent ')))
        await Bun.sleep(10);
      const pid = Number(/silent (\d+)/.exec(t.trace())?.[1]);
      expect(pid).toBeGreaterThan(1);
      await driver.finish(lease);
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await opening).toBeFalse();
      expect(t.trace()).not.toContain('turn/start');
    } finally {
      await closeAgentpoolChapters(t.input, boot);
      await t.close();
    }
  }, 15000);

  it('requires an interrupted terminal even if the chapter finishes during cancellation', async () => {
    const t = await fixture();
    const boot = await bootAgentpoolChapters(t.input, 1);
    const { driver } = boot;
    try {
      const lease = await driver.acquire();
      await driver.prepare!(lease, '[[race]]', undefined, new AbortController().signal);
      const running = driver.ask(lease, '[[race]]');
      const deadline = Date.now() + 5000;
      while (!driver.drainEvents(lease).length && Date.now() < deadline) await Bun.sleep(10);
      driver.cancel(lease);
      await expect(running).rejects.toMatchObject({ code: 'E_ACP_CANCEL_UNCONFIRMED' });
      expect(t.trace().match(/turn\/interrupt/g)).toHaveLength(1);
    } finally {
      await closeAgentpoolChapters(t.input, boot);
      await t.close();
    }
  }, 15000);

  it('checks HTTP MCP support before sending a chapter to an ACP plugin', async () => {
    const t = await fixture('opencode');
    writeFileSync(join(t.input.workingDirectory, 'no-http'), '');
    const boot = await bootAgentpoolChapters(t.input, 1);
    try {
      const lease = await boot.driver.acquire();
      await expect(
        boot.driver.prepare?.(lease, '[[private]]', undefined, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'E_ACP_MCP_UNSUPPORTED' });
      expect(t.trace()).toContain('initialize');
      expect(t.trace()).not.toContain('session/prompt');
    } finally {
      await closeAgentpoolChapters(t.input, boot);
      await t.close();
    }
  }, 20000);

  for (const runtimeId of ['codex-native', 'opencode']) {
    it(
      runtimeId + ' commits chapters via scoped MCP tools and does not resend them on replay',
      async () => {
        const t = await fixture(runtimeId);
        try {
          // Two independent ACP processes can both call their first session "session-1".
          if (runtimeId === 'opencode') writeFileSync(join(t.input.workingDirectory, 'local-ids'), '');
          const ids = ['alpha', 'beta', 'gamma'];
          const input = {
            ...t.input,
            mcpRegistry: t.registry,
            title: '入门',
            language: 'ja',
            poolSize: 2,
            modelRetries: 0,
            tocEntries: ids.map((id, i) => ({ id, title: id, startPage: i + 1, level: 'lesson' as const })),
            lessonJobs: ids.map((lessonId) => ({
              lessonId,
              text: '[[' + lessonId + ']] 学校（がっこう）。语法是へ表示方向。练习方向助词？',
            })),
          };
          const first = await executeTextbookPipeline(t.repo, input);
          if (!first.ok) throw first.error;
          expect(first.value.errors).toEqual([]);
          expect(first.value.allLessonsReady).toBeTrue();
          expect(t.seen.size).toBe(3);
          for (const url of t.seen) expect((await t.routes.request(url)).status).toBe(404);
          const rows = t.repo
            .getRawDb()
            .query('select state, attempts from textbook_chapter_requests order by chapter_id')
            .all();
          expect(rows).toEqual(ids.map(() => ({ state: 'committed', attempts: 1 })));
          const replay = await executeTextbookPipeline(t.repo, input);
          expect(replay.ok && replay.value.allLessonsReady).toBeTrue();
          expect(
            t.trace().match(runtimeId === 'opencode' ? /session\/prompt/g : /turn\/start/g),
          ).toHaveLength(3);
          if (runtimeId === 'opencode') expect(t.trace().match(/session\/delete/g)).toHaveLength(3);
          expect(t.trace().match(/called write_grammar/g)).toHaveLength(3);
          expect(t.trace().match(/called write_vocabulary/g)).toHaveLength(3);
          expect(t.trace().match(/called write_exercises/g)).toHaveLength(3);
        } finally {
          await t.close();
        }
      },
      25000,
    );

    it(
      runtimeId + ' cancels only the addressed worker, denies unknown tools and rotates endpoints',
      async () => {
        const t = await fixture(runtimeId);
        const boot = await bootAgentpoolChapters(t.input, 2);
        const { driver } = boot;
        try {
          const a = await driver.acquire(),
            b = await driver.acquire();
          const signal = new AbortController().signal;
          await Promise.all([
            driver.prepare?.(a, '[[hold]]', undefined, signal),
            driver.prepare?.(b, '[[unknown]]', undefined, signal),
          ]);
          const waiting = driver.ask(a, '[[hold]]');
          expect((await driver.ask(b, '[[unknown]]')).text).toBe('已拒绝');
          const until = Date.now() + 4000;
          while (!driver.drainEvents(a).length && Date.now() < until) await Bun.sleep(10);
          driver.cancel(a);
          expect((await waiting).stopReason).toBe('cancelled');
          const previous = t.registry.workerPath(boot.taskToken, b.agentIndex);
          await driver.renew(b);
          expect((await t.routes.request(previous!)).status).toBe(404);
          await driver.prepare?.(b, '[[chat]]', undefined, signal);
          expect((await driver.ask(b, '[[chat]]')).text).toBe('回复 chat');
          expect(t.seen.size).toBe(3);
          expect(
            t.trace().match(runtimeId === 'opencode' ? /session\/cancel/g : /turn\/interrupt/g),
          ).toHaveLength(1);
        } finally {
          const result = await closeAgentpoolChapters(t.input, boot);
          await t.close();
          expect(result.driverCloseFailed).toBeFalse();
        }
      },
      20000,
    );
  }
  for (const [marker, code] of [
    ['limited', 'E_ACP_RATE_LIMIT'],
    ['failed', 'E_ACP_PROVIDER_FAILED'],
  ] as const)
    it(
      'does not retry after the native provider replies ' + marker,
      async () => {
        const t = await fixture();
        try {
          const ids = [marker, 'beta', 'gamma'];
          const first = await executeTextbookPipeline(t.repo, {
            ...t.input,
            mcpRegistry: t.registry,
            title: '入门',
            language: 'ja',
            poolSize: 1,
            modelRetries: 2,
            tocEntries: ids.map((id, i) => ({ id, title: id, startPage: i + 1, level: 'lesson' as const })),
            lessonJobs: ids.map((lessonId) => ({ lessonId, text: '[[' + lessonId + ']] 测试教材' })),
          });
          if (!first.ok) throw first.error;
          expect(first.value.errors).toHaveLength(3);
          expect(JSON.stringify(first.value.errors)).not.toContain('private');
          expect(first.value.errors[0]?.error).toContain(
            code === 'E_ACP_RATE_LIMIT' ? '限流' : '模型报告失败',
          );
          expect(
            t.repo
              .getRawDb()
              .query('select state, attempts from textbook_chapter_requests order by attempts desc')
              .all(),
          ).toEqual([
            { state: 'pending', attempts: 1 },
            { state: 'prepared', attempts: 0 },
            { state: 'prepared', attempts: 0 },
          ]);
          expect(t.trace().match(/turn\/start/g)).toHaveLength(1);
        } finally {
          await t.close();
        }
      },
      15000,
    );

  it('keeps the custom provider fixed until a chapter driver closes', async () => {
    const t = await fixture();
    try {
      const save = () =>
        t.pool.changeProvider(() =>
          saveAcpProvider(
            {
              name: 'synthetic',
              baseUrl: 'https://example.invalid/v1',
              apiKey: 'fixture-only-one',
              model: 'test-lex',
              wireApi: 'responses',
            },
            t.input.workingDirectory,
          ),
        );
      expect((await save()).ok).toBeTrue();
      const boot = await bootAgentpoolChapters({ ...t.input, runtimeId: 'custom' }, 1);
      try {
        await expect(save()).rejects.toMatchObject({ code: 'E_PROVIDER_BUSY' });
        const lease = await boot.driver.acquire();
        await boot.driver.prepare?.(lease, '[[chat]]', undefined, new AbortController().signal);
        expect((await boot.driver.ask(lease, '[[chat]]')).text).toBe('回复 chat');
        expect(t.trace()).toContain('custom-one');
      } finally {
        await closeAgentpoolChapters(t.input, boot);
      }
      expect((await save()).ok).toBeTrue();
    } finally {
      await t.close();
    }
  }, 15000);

  it('budgets encoded images before any paid turn and refuses silent truncation', () => {
    const page = (size: number) => ({ png: new Uint8Array(size), label: 'p1' });
    expect(fitsNativeChapter('ok', [page(2 ** 20)])).toBeTrue();
    expect(fitsNativeChapter('ok', [page(6 * 2 ** 20)])).toBeFalse();
    expect(fitsNativeChapter('ok', [page(4 * 2 ** 20), page(4 * 2 ** 20)])).toBeFalse();
    expect(fitsNativeChapter('学'.repeat(3 * 2 ** 20))).toBeFalse();
  });
});
