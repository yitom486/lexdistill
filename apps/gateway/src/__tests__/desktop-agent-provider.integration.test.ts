import { expect, it } from 'bun:test';
import { saveAcpProvider, clearAcpProvider } from '@yitom/acp-client/internal';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GatewayServer } from '../runtime/gateway-runtime.js';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';
import { memoryAcpLedgerBackend } from '../runtime/acp-history/acp-conversation-ledger.js';
import { nativeFixture } from './fixtures/native-agent.js';

const host = process.env.LEXDISTILL_TEST_NATIVE_HOST;
it.skipIf(!host)(
  'keeps the SDK credential store but runs custom Responses sessions with an isolated native CLI',
  async () => {
    const fixture = nativeFixture();
    const dir = fixture.dir;
    const repo = new DrizzleLearnerRepository(':memory:');
    const gateway = new GatewayServer(repo, undefined, memoryAcpLedgerBackend());
    const pool = gateway.acpAdapterPool;
    const input = { userId: 'test', sessionId: 'provider', ephemeral: true, model: 'test-lex' };
    const write = (apiKey: string) =>
      pool.changeProvider(() =>
        saveAcpProvider(
          {
            name: 'synthetic',
            baseUrl: 'https://example.invalid/v1',
            apiKey,
            model: 'test-lex',
            wireApi: 'responses',
          },
          dir,
        ),
      );
    try {
      pool.attachNativeHost(host!, { ...fixture.env, ACP_DATA_DIR: dir });
      const options = () => pool.getRuntimeOptions('custom', { model: 'test-lex' });
      expect((await options()).error).toContain('未配置');
      expect((await write('fixture-only-one')).ok).toBeTrue();
      expect((await options()).efforts).toEqual(['low', 'high']);
      const open = async (id: string) => {
        const result = await pool.get(id).createSession(input);
        if (!result.ok) throw result.error;
        const messages = await Array.fromAsync(result.value.send({ message: '[[chat]]' }));
        expect(messages.at(-1)).toEqual({ type: 'COMPLETED', finalOutput: '回复 chat' });
        return result.value;
      };
      const first = await open('custom');
      expect((await write('fixture-only-two')).ok).toBeTrue();
      expect((await first.close()).ok).toBeTrue();
      await open('custom');
      await open('codex-native');
      const trace = readFileSync(join(dir, 'trace'), 'utf8');
      expect(trace.match(/custom-one/g)).toHaveLength(2);
      expect(trace.match(/custom-two/g)).toHaveLength(1);
      expect(trace.match(/default-home/g)).toHaveLength(1);
      expect(trace).not.toContain('fixture-only');
      await pool.changeProvider(() => clearAcpProvider(dir));
      expect((await options()).error).toContain('未配置');
      expect((await pool.get('custom').createSession(input)).ok).toBeFalse();
    } finally {
      try {
        await pool.closeAll();
      } finally {
        await gateway.telemetry.shutdown();
        repo.getRawDb().close();
        fixture.close();
      }
    }
  },
  20000,
);
