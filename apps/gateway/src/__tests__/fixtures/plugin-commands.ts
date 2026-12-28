// The official plugin resolvers use the process environment. This test child
// sees only its temporary command directory, fixture credentials and proxy.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { saveAcpProxySettings } from '@yitom/acp-client/internal';
import { ok } from '@lexdistill/shared';
import { AcpAdapterPool } from '../../infrastructure/acp/acp-adapter-pool.js';
import { SessionToolBridge } from '../../runtime/mcp/session-tool-bridge.js';
import { runtimeHost, usesNative } from '../../infrastructure/turnforge/plugins.js';
const { HOME, PATH, FIXTURE, HOST, NODE_ENV } = process.env;
assert(NODE_ENV === 'test' && HOME && PATH === HOME && FIXTURE && HOST && process.cwd() === HOME);
const source = { executable: HOST, cwd: HOME, env: process.env };
const saved = await saveAcpProxySettings(
  { enabled: true, host: '127.0.0.1', port: 8111 },
  join(HOME, 'profile'),
);
assert(saved.ok);
const { env } = await runtimeHost(source, 'codex-native');
assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:8111');
assert.match(env.NO_PROXY ?? '', /127\.0\.0\.1/);
assert.equal(env.http_proxy, undefined);
await assert.rejects(runtimeHost(source, 'deepseek'), /登录|配置/);
process.env.DEEPSEEK_API_KEY = 'fixture-only';
process.env.DSH_PACKAGE = '@example/alternative@1.2.3';
assert.equal(usesNative('deepseek'), false);
assert.equal(usesNative('future-plugin'), false);
process.env.DSH_PACKAGE = '@deepseek-ai/dsh@1.2.3';
const pool = new AcpAdapterPool({
  workspaceRoot: HOME,
  bridge: new SessionToolBridge({
    execute: async () => ok(null),
    resolveBaseUrl: () => 'http://127.0.0.1:9',
  }),
  createClient: async () => {
    throw new Error('Unexpected SDK fallback');
  },
});
pool.attachNativeHost(HOST);
try {
  for (const [id, exe, args] of [
    ['cursor-cli', 'agent', 'acp'],
    ['antigravity', 'agy', 'acp'],
    ['deepseek', 'bunx', '-y @deepseek-ai/dsh@1.2.3 --profile acp'],
  ] as const) {
    writeFileSync(
      join(HOME, exe),
      '#!/bin/sh\nprintf "%s\\n" "$*" "$HTTPS_PROXY" > "$HOME/args"\nexec "$FIXTURE" "$HOME" basic\n',
      { mode: 0o700 },
    );
    const adapter = pool.get(id);
    const result = await adapter.createSession({ userId: 'tester', sessionId: 'test' });
    if (!result.ok) throw result.error;
    assert.equal(readFileSync(join(HOME, 'args'), 'utf8'), args + '\nhttp://127.0.0.1:8111\n');
    const stream = await Array.fromAsync(result.value.send({ message: 'ok' }));
    assert.deepEqual(stream.at(-1), { type: 'COMPLETED', finalOutput: '你好ok' });
    assert((await result.value.close()).ok);
  }
} finally {
  await pool.closeAll();
}
