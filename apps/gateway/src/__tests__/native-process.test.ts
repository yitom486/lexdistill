import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeProcess } from '../infrastructure/turnforge/process.js';

async function peer(reply: string | undefined, run: (worker: NativeProcess) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'lexdistill-transport-'));
  const executable = join(dir, 'fixture');
  let worker: NativeProcess | undefined;
  try {
    if (reply !== undefined) {
      symlinkSync(process.execPath, join(dir, 'bun'));
      writeFileSync(
        executable,
        '#!/usr/bin/env bun\nimport {createInterface} from "node:readline";\nfor await (const line of createInterface({input:process.stdin})) {const frame=JSON.parse(line);' +
          reply +
          '}\n',
        { mode: 0o700 },
      );
    }
    worker = new NativeProcess({ executable, cwd: dir, env: { PATH: dir, HOME: dir } });
    await run(worker);
  } finally {
    await worker?.finish();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('Native Agent private transport', () => {
  it('reports missing executables without waiting for the opening deadline', () =>
    peer(undefined, async (worker) => {
      expect(await worker.request({ op: 'open' }).result).toMatchObject({ ok: false });
      expect(await worker.finish()).toBeFalse();
    }));
  it('retires all pending requests on a deadline and bounds requests in flight', () =>
    peer('', async (worker) => {
      const jobs = Array.from({ length: 8 }, () => worker.request({ op: 'open' }, 100).result);
      expect(await worker.request({ op: 'open' }).result).toMatchObject({
        ok: false,
        error: { code: 'E_ACP_BUSY' },
      });
      for (const result of await Promise.all(jobs))
        expect(result).toMatchObject({ ok: false, error: { code: 'E_ACP_TIMEOUT' } });
      expect(worker.live).toBeFalse();
      expect(await worker.finish()).toBeTrue();
    }));
  for (const [index, line] of [
    'malformed private diagnostic',
    JSON.stringify({ id: 53, ok: true, value: null }),
    JSON.stringify({ id: 1, ok: true }),
    JSON.stringify({ event: 'text', turn: 2, text: 'stale turn' }),
    JSON.stringify({ id: 1, ok: false, code: 'E_ACP_INPUT', reason: 'private diagnostic' }),
  ].entries()) {
    it('rejects malformed, unscoped or unsolicited frames #' + (index + 1), () =>
      peer('console.log(' + JSON.stringify(line) + ')', async (worker) => {
        const result = await worker.request({ op: 'open' }).result;
        expect(result).toMatchObject({ ok: false, error: { code: 'E_ACP_CLOSED' } });
        expect(JSON.stringify(result)).not.toContain('private');
        expect(worker.live).toBeFalse();
      }),
    );
  }
  it('rejects oversized input locally without corrupting the following request', () =>
    peer('console.log(JSON.stringify({id:frame.id,ok:true,value:frame.op}))', async (worker) => {
      expect(await worker.request({ op: 'bad', text: '学'.repeat(3 * 1024 * 1024) }).result).toMatchObject({
        ok: false,
        error: { code: 'E_ACP_INPUT' },
      });
      expect(await worker.request({ op: 'quota' }).result).toEqual({ ok: true, value: 'quota' });
      expect(await worker.finish()).toBeTrue();
    }));
});
