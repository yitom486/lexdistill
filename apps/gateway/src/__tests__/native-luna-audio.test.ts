import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findModelConfigOption, parseAcpConfigOptions } from '@yitom/acp-client';
import { createRuntimeClient } from '../infrastructure/acp/client.js';

it.skipIf(process.env['LEXDISTILL_LUNA_PROBE'] !== 'audio')('reads native audio support on Luna and after changing and restoring the model', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'lex-native-audio-'));
  const model = 'gpt-6-luna';
  const client = await createRuntimeClient('codex-native', cwd);
  try {
    const connected = await client.connect();
    if (!connected.ok) throw new Error(connected.error.code);
    const opened = await client.createSession({ nativeOptions: { ephemeral: true, model, sandbox: 'read-only' }, mcpServers: [] });
    if (!opened.ok) throw new Error(opened.error.code);
    const handle = opened.value;
    try {
      const option = findModelConfigOption(parseAcpConfigOptions(handle.configOptions));
      if (!option || option.currentValue !== model) throw new Error('Luna selection not confirmed');
      const other = option.options?.find(entry => entry.value !== model);
      const read = () => handle.capabilities.audioPromptSupport;
      const initial = read();
      const states = [initial];
      if (other) {
        for (const next of [other.value, model]) {
          const changed = await handle.setConfigOption(option.configId, next);
          if (!changed.ok) throw new Error(changed.error.code);
          const refreshed = (changed.value as { configOptions?: unknown }).configOptions;
          expect(findModelConfigOption(parseAcpConfigOptions(refreshed))?.currentValue === next).toBe(true);
          states.push(read());
        }
      }
      console.info('native audio declarations', { model, comparison: other?.value, states, prompts: 0 });
      expect(states.at(-1)).toBe(initial);
      expect(['supported', 'unsupported', 'unknown', 'transport-unavailable']).toContain(initial ?? '');
    } finally {
      const closed = await handle.close();
      if (!closed.ok) throw new Error(closed.error.code);
    }
  } finally {
    await client.disconnect('audio probe finished');
    await rm(cwd, { recursive: true, force: true });
  }
}, 60000);
