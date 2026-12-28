import { it, expect, describe } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok } from '@lexdistill/shared';
import { runIsolatedText } from '../infrastructure/acp/isolated-text.js';
import { pdfImportAdapter } from '../infrastructure/acp/import-pool.js';
import { AcpAdapterPool } from '../infrastructure/acp/acp-adapter-pool.js';
import { SessionToolBridge } from '../runtime/mcp/session-tool-bridge.js';
import { nativeFixture } from './fixtures/native-agent.js';

const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
async function setup() {
  if (!host) throw new Error('missing native test executable');
  const cli = nativeFixture();
  const pool = new AcpAdapterPool({
    workspaceRoot: cli.dir,
    bridge: new SessionToolBridge({
      execute: async () => ok(null),
      resolveBaseUrl: () => 'http://127.0.0.1:9',
    }),
  });
  pool.attachNativeHost(host, cli.env);
  const log = join(cli.dir, 'sdk');
  const adapter = pdfImportAdapter(
    { program: process.execPath, args: [join(import.meta.dir, 'fixtures/import-engine.cjs'), 'ok', log] },
    pool,
  );
  const controller = new AbortController();
  const input = {
    userId: 'private-user',
    model: 'test-lex',
    effort: 'low',
    select: () => adapter,
    message: '[[pages]]',
    systemPrompt: 'instructions',
    signal: controller.signal,
    attachments: [1, 2].map((n) => ({ png: new Uint8Array([n, n, n]), label: 'private-name.pdf' })),
  };
  const trace = () =>
    existsSync(join(cli.dir, 'trace')) ? readFileSync(join(cli.dir, 'trace'), 'utf8') : '';
  const wait = async (marker: string) => {
    const deadline = Date.now() + 5000;
    while (!trace().includes(marker) && !existsSync(log) && Date.now() < deadline) await Bun.sleep(15);
  };
  return {
    input,
    log,
    controller,
    pool,
    dir: cli.dir,
    trace,
    wait,
    async close() {
      try {
        await pool.closeAll();
      } finally {
        cli.close();
      }
    },
  };
}
describe.skipIf(!host)('Native isolated image requests', () => {
  it('uses one ephemeral empty workspace and never passes the path or learner ID', async () => {
    const t = await setup();
    try {
      const result = await runIsolatedText(t.input);
      expect(result).toBe('pages ok');
      expect(existsSync(t.log)).toBeFalse();
      const path = /^exam (.+)$/m.exec(t.trace())?.[1];
      expect(path).toContain('lex-exam-engine-');
      expect(existsSync(path!)).toBeFalse();
      expect(t.trace().match(/turn\/start/g)).toHaveLength(1);
      expect(t.trace()).not.toMatch(/private-|thread\/resume/);
    } finally {
      await t.close();
    }
  });
  it('preserves the existing large-page route and sends the full group exactly once', async () => {
    const t = await setup();
    try {
      const attachments = [1, 2].map((n) => ({
        png: new Uint8Array(4 * 1024 * 1024).fill(n),
        label: 'page',
      }));
      expect(await runIsolatedText({ ...t.input, attachments })).toBe('fixture');
      expect(t.trace()).toBe('');
      const rows = readFileSync(t.log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const prompts = rows.filter((row) => row.method === 'session/prompt');
      expect(prompts).toHaveLength(1);
      const pages = prompts[0].params.blocks
        .slice(1)
        .map((p: { data: string }) => Buffer.from(p.data, 'base64'));
      expect(pages.map((p: Buffer) => [p.length, p[0]])).toEqual([
        [4194304, 1],
        [4194304, 2],
      ]);
      expect(existsSync(rows[0].cwd)).toBeFalse();
    } finally {
      await t.close();
    }
  }, 20000);
  for (const mode of ['tool-fast', 'tool-drain', 'tool-wait', 'tool-race'] as const)
    it(
      'rejects tool activity and discards output: ' + mode,
      async () => {
        const t = await setup();
        try {
          await expect(
            runIsolatedText({ ...t.input, message: '[[' + mode + ']]', timeoutMs: 6000 }),
          ).rejects.toMatchObject({
            code: mode === 'tool-race' ? 'E_TEXT_STOP_UNCONFIRMED' : 'E_TEXT_TOOLS',
          });
          expect(t.trace().match(/turn\/start/g)).toHaveLength(1);
          expect(existsSync(t.log)).toBeFalse();
          if (mode === 'tool-fast' || mode === 'tool-drain') {
            expect(t.trace()).not.toContain('turn/interrupt');
          } else {
            expect(t.trace().match(/turn\/interrupt/g)).toHaveLength(1);
          }
        } finally {
          await t.close();
        }
      },
      15000,
    );
  for (const phase of ['opening', 'sending'] as const)
    it(
      'cancels and reaps a page group during ' + phase,
      async () => {
        const t = await setup();
        try {
          if (phase === 'opening') writeFileSync(join(t.dir, 'silent'), '');
          const running = runIsolatedText({ ...t.input, message: '[[hold]]' }).then(
            () => '',
            (e: unknown) => e,
          );
          const marker = phase === 'opening' ? 'silent ' : 'marker hold';
          await t.wait(marker);
          t.controller.abort();
          const error = await running;
          expect(t.trace()).toContain(marker);
          expect(error).toMatchObject({ code: 'E_TEXT_CANCELLED' });
          if (phase === 'opening') {
            const pid = Number(/silent (\d+)/.exec(t.trace())?.[1]);
            expect(pid).toBeGreaterThan(1);
            expect(() => process.kill(pid, 0)).toThrow();
            expect(t.trace()).not.toContain('turn/start');
          } else expect(t.trace()).toContain('turn/interrupt');
          expect(existsSync(t.log)).toBeFalse();
        } finally {
          await t.close();
        }
      },
      18000,
    );
  it('does not claim a cancellation if a late reply reports completion', async () => {
    const t = await setup();
    try {
      const result = runIsolatedText({ ...t.input, message: '[[race]]' }).catch((error: unknown) => error);
      await t.wait('marker race');
      t.controller.abort();
      expect(await result).toMatchObject({ code: 'E_TEXT_STOP_UNCONFIRMED' });
      expect(t.trace().match(/turn\/interrupt/g)).toHaveLength(1);
      expect(existsSync(t.log)).toBeFalse();
    } finally {
      await t.close();
    }
  }, 18000);
  it('does not claim or submit pages when image input is unsupported', async () => {
    const t = await setup();
    try {
      writeFileSync(join(t.dir, 'text-only'), '');
      let claimed = false;
      await expect(
        runIsolatedText({
          ...t.input,
          beforeSend: () => {
            claimed = true;
          },
        }),
      ).rejects.toMatchObject({ code: 'E_ACP_INPUT' });
      expect(claimed).toBeFalse();
      expect(t.trace()).not.toContain('turn/start');
      expect(existsSync(t.log)).toBeFalse();
    } finally {
      await t.close();
    }
  });
});
