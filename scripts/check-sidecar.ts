import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';

// Run with the build tree's dependencies moved away. A copied executable can
// otherwise still resolve an absolute path on the machine that built it.
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const address = probe.address();
probe.close();
await once(probe, 'close');
if (!address || typeof address === 'string') throw new Error('Cannot reserve a test port');

const home = mkdtempSync(join(tmpdir(), 'lexdistill-standalone-'));
const root = resolve('apps/desktop/src-tauri');
try {
  const child = Bun.spawn([join(root, 'binaries/lexdistill-gateway-x86_64-unknown-linux-gnu')], {
    cwd: home,
    env: {
      HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', GATEWAY_PORT: String(address.port),
      LEXDISTILL_DB: join(home, 'student.db'), ACP_DATA_DIR: join(home, 'acp'),
      LEXDISTILL_PDF_RUNTIME_DIR: join(root, 'resources/pdf-runtime'),
    },
    stdin: 'pipe', stdout: 'inherit', stderr: 'inherit',
  });
  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (child.exitCode !== null || Date.now() >= deadline) throw new Error('Standalone Gateway did not start');
      const result = await fetch('http://127.0.0.1:' + address.port + '/health', {
        signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      if (result?.ok) {
        const health = await result.json() as { status: string; port: number };
        if (health.status !== 'ok' || health.port !== address.port) throw new Error('Unexpected Gateway health');
        break;
      }
      await Bun.sleep(150);
    }
    child.stdin.write('shutdown\n');
    await child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    try {
      if (await child.exited !== 0) throw new Error('Standalone Gateway failed to shut down');
    } finally { clearTimeout(timer); }
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
