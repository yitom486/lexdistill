import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Linux acceptance peer. No real CLI on PATH and no real HOME or account.
export function nativeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'lexdistill-cli-'));
  const file = join(dir, 'codex');
  const source = resolve(import.meta.dir, '../../../scripts/fixtures/native-agent.mjs');
  symlinkSync(process.execPath, join(dir, 'bun'));
  writeFileSync(file, '#!/usr/bin/env bun\nimport ' + JSON.stringify(source) + ';\n');
  chmodSync(file, 0o700);
  const plugin = resolve(import.meta.dir, '../../../scripts/fixtures/native-acp.mjs');
  writeFileSync(join(dir, 'opencode'), '#!/usr/bin/env bun\nimport ' + JSON.stringify(plugin) + ';\n', {
    mode: 0o700,
  });
  return {
    dir,
    env: { PATH: dir, HOME: dir, ACP_DATA_DIR: dir, CODEX_HOME: dir, USERPROFILE: dir },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
