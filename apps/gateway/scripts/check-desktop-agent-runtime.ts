import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { desktopFixture } from './desktop-fixture-api.js';

// Run only inside the spawned source sidecar. The installed SDK receives an
// isolated, newly created data directory. No provider is contacted.
export async function checkAgentSdk(base: string) {
  const file = process.env.LEXDISTILL_DB;
  assert(file && process.env.LEXDISTILL_REVIEW_PIPE === undefined);
  assert.equal(process.env.ACP_DATA_DIR, join(dirname(file), 'acp'));
  assert.equal(process.env.HOME, dirname(file));
  assert.equal(process.env.NODE_ENV, 'test');
  const { gatewayServer } = await import('../src/index.js');
  const api = desktopFixture(base);
  const path = 'agent/provider';
  const empty = { provider: { configured: false, hasApiKey: false } };
  assert.deepEqual(await api(path), empty);
  const name = 'test-standin',
    model = 'test-only',
    wireApi = 'responses';
  const input = {
    name,
    model,
    baseUrl: 'https://example.invalid/v1',
    wireApi,
    apiKey: 'fake-not-an-access-key',
  };
  const view = await api(path, input);
  assert.deepEqual(view, {
    provider: { name, model, baseUrl: input.baseUrl, wireApi, hasApiKey: true, configured: true },
  });
  assert.deepEqual(await api(path), view);
  for (const patch of [
    { apiKey: '' },
    { wireApi: 'chat' },
    { model: 'x\ny' },
    { baseUrl: 'https://user:bad@example.invalid' },
    { baseUrl: 'https://example.invalid?api_key=bad' },
  ]) {
    await api(path, { ...input, ...patch }, 400);
    assert.deepEqual(await api(path), view);
  }
  const list = async () =>
    z
      .object({ runtimes: z.object({ id: z.string(), configured: z.boolean().nullable() }).array() })
      .parse(await api('agent/runtimes')).runtimes;
  const ready = await list();
  assert.equal(ready.find((row) => row.id === 'custom')?.configured, true);
  assert.equal(new Set(ready.map((r) => r.id)).size, ready.length);
  await api(path, undefined, 200, 'DELETE');
  assert.deepEqual(await api(path), empty);
  assert.equal((await list()).find((row) => row.id === 'custom')?.configured, false);
  const pool = gatewayServer.acpAdapterPool;
  const options = pool.getRuntimeOptions,
    quota = pool.getRuntimeQuota;
  try {
    pool.getRuntimeOptions = async () => ({
      models: [
        { value: 'base', label: 'Base' },
        { value: 'base', label: 'alias' },
      ],
      efforts: ['high', 'high', 'low'],
      audioPromptSupport: 'supported',
    });
    pool.getRuntimeQuota = async () => ({
      runtimeId: 'codex-acp',
      status: 'ok',
      updatedAt: 123,
      rawText: 'excluded',
      account: { email: 'private@example.invalid' },
      primaryWindow: { label: 'monthly', percentLeft: 0 },
    });
    const url = 'agent/runtimes/codex-native/';
    const choices = await api(url + 'options?model=base');
    assert.deepEqual(choices, {
      models: [{ value: 'base', label: 'Base' }],
      efforts: ['high', 'low'],
      audioPromptSupport: 'supported',
    });
    assert.deepEqual(await api(url + 'quota'), {
      runtimeId: 'codex-native',
      quota: {
        runtimeId: 'codex-native',
        status: 'ok',
        updatedAt: 123,
        primaryWindow: { label: 'monthly', percentLeft: 0 },
      },
    });
    pool.getRuntimeQuota = async () => ({ runtimeId: 'other', updatedAt: 123 });
    await api(url + 'quota', undefined, 400);
    pool.getRuntimeOptions = async () => ({ models: [], efforts: [], error: 'private diagnostic' });
    const error = z.object({ error: z.string().min(1) }).parse(await api(url + 'options'));
    assert(!error.error.includes('private'));
  } finally {
    pool.getRuntimeOptions = options;
    pool.getRuntimeQuota = quota;
  }
}
