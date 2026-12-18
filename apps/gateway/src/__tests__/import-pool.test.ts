import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pdfImportAdapter } from '../infrastructure/acp/import-pool.js';
import { runIsolatedText } from '../modules/learning-progress/application/isolated-text.js';

function setup(mode: string) {
  const dir = mkdtempSync(join(tmpdir(), 'lex-pool-test-'));
  const log = join(dir, 'rpc');
  const controller = new AbortController();
  const adapter = pdfImportAdapter({
    program: process.execPath,
    args: [join(import.meta.dir, 'fixtures/import-engine.cjs'), mode, log],
  });
  const input = {
    select: () => adapter,
    message: 'two',
    systemPrompt: 'one',
    userId: 'private-user',
    model: 'model-test',
    effort: 'low',
    signal: controller.signal,
    attachments: [{ png: new Uint8Array([1, 2, 3]), label: 'private.pdf' }],
  };
  const calls = () =>
    !existsSync(log)
      ? []
      : readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line));
  return {
    controller,
    input,
    calls,
    dispose: () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }),
  };
}

it('sends only the selected images through an ephemeral, read-only native lease and releases the directory', async () => {
  const f = setup('ok');
  try {
    expect(await runIsolatedText(f.input)).toBe('fixture');
    const calls = f.calls();
    expect(calls.find(c => c.method === 'client/connect').params).toMatchObject({ runtime: 'codex-native' });
    expect(calls.find(c => c.method === 'session/open').params).toMatchObject({
      codeMode: 'off',
      mcpServers: [],
      nativeOptions: { model: 'model-test', ephemeral: true, sandbox: 'read-only' },
    });
    expect(calls.filter(c => c.method === 'session/set_config').map(c => c.params.value)).toEqual([
      'model-test',
      'low',
    ]);
    expect(calls.find(c => c.method === 'session/prompt').params.blocks).toEqual([
      { type: 'text', text: 'one\n\ntwo' },
      { type: 'image', mimeType: 'image/png', data: 'AQID' },
    ]);
    expect(JSON.stringify(calls)).not.toMatch(/private-user|private.pdf/);
    expect(calls.filter(c => c.method === 'session/delete')).toHaveLength(1);
    expect(existsSync(calls[0].cwd)).toBe(false);
  } finally {
    f.dispose();
  }
});

it('accepts cancellation only on the original prompt and rejects late success', async () => {
  for (const mode of ['wait', 'late']) {
    const f = setup(mode);
    try {
      const result = runIsolatedText(f.input);
      for (let i = 0; i < 500 && !f.calls().some(c => c.method === 'session/prompt'); i++)
        await Bun.sleep(10);
      f.controller.abort();
      await expect(result).rejects.toMatchObject({
        code: mode === 'wait' ? 'E_TEXT_CANCELLED' : 'E_TEXT_STOP_UNCONFIRMED',
      });
      expect(f.calls().filter(c => c.method === 'session/cancel')).toHaveLength(1);
      expect(existsSync(f.calls()[0].cwd)).toBe(false);
    } finally {
      f.dispose();
    }
  }
}, 20000);

it('rejects model substitution, tools, truncated text and unconfirmed release', async () => {
  for (const [mode, code] of Object.entries({
    mismatch: 'E_IMPORT_ENGINE',
    tool: 'E_TEXT_TOOLS',
    'tool-fast': 'E_TEXT_TOOLS',
    limit: 'E_TEXT_INCOMPLETE',
    release: 'E_TEXT_CLEANUP',
  })) {
    const f = setup(mode);
    try {
      await expect(runIsolatedText(f.input)).rejects.toMatchObject({ code });
      expect(f.calls().filter(c => c.method === 'session/prompt')).toHaveLength(mode === 'mismatch' ? 0 : 1);
      expect(existsSync(f.calls()[0].cwd)).toBe(false);
    } finally {
      f.dispose();
    }
  }
}, 20000);
it('interrupts the original prompt on timeout and cleans up the process workspace', async () => {
  const f = setup('wait');
  try {
    await expect(runIsolatedText({ ...f.input, timeoutMs: 2000 })).rejects.toMatchObject({
      code: 'E_TEXT_TIMEOUT',
    });
    expect(f.calls().filter(c => c.method === 'session/cancel')).toHaveLength(1);
    expect(existsSync(f.calls()[0].cwd)).toBe(false);
  } finally {
    f.dispose();
  }
}, 20000);

it('isolates an engine crash without replaying the failed prompt', async () => {
  const a = setup('crash');
  const b = setup('ok');
  try {
    const [first, second] = await Promise.allSettled([runIsolatedText(a.input), runIsolatedText(b.input)]);
    expect(first).toMatchObject({ status: 'rejected', reason: { code: 'E_TEXT_STOP_UNCONFIRMED' } });
    expect(second).toEqual({ status: 'fulfilled', value: 'fixture' });
    expect(a.calls()[0].cwd).not.toBe(b.calls()[0].cwd);
    for (const f of [a, b]) {
      expect(f.calls().filter(c => c.method === 'session/prompt')).toHaveLength(1);
      expect(existsSync(f.calls()[0].cwd)).toBe(false);
    }
  } finally {
    a.dispose();
    b.dispose();
  }
}, 20000);
