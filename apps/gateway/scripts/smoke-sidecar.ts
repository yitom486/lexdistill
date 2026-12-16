/**
 * 编译后 Gateway sidecar 二进制冒烟验收：
 * 1. 以隔离临时目录拉起独立编译产物（不依赖开发源码或默认库）；
 * 2. 校验 /api/health、OTel X-Trace-Id、SQLite/Drizzle 档案查询与 ToolRegistry；
 * 3. 经 stdin 发送 `shutdown\n` 验证与 Tauri 桌面壳一致的优雅退出协议。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
};

const STARTUP_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

function resolveSidecarBinary(): string {
  const key = `${process.platform}-${process.arch}`;
  const triple = TRIPLES[key];
  if (!triple) {
    throw new Error(`unsupported platform for sidecar smoke test: ${key}`);
  }
  const ext = process.platform === 'win32' ? '.exe' : '';
  return Bun.fileURLToPath(
    new URL(`../../desktop/src-tauri/binaries/lexdistill-gateway-${triple}${ext}`, import.meta.url),
  );
}

function resolvePdfRuntimeDir(): string {
  return Bun.fileURLToPath(
    new URL('../../desktop/src-tauri/resources/pdf-runtime/', import.meta.url),
  );
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('无法分配临时本地端口')));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, childExited: () => number | null): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    const exitCode = childExited();
    if (exitCode !== null) {
      throw new Error(`sidecar 在健康检查通过前提前退出（exit=${exitCode}）`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const traceId = res.headers.get('x-trace-id');
        const body = (await res.json()) as Record<string, unknown>;
        if (body.status !== 'ok' || typeof body.bootId !== 'string' || !body.bootId) {
          throw new Error(`/api/health 响应格式异常：${JSON.stringify(body)}`);
        }
        if (!traceId) {
          throw new Error('/api/health 缺少 X-Trace-Id 响应头（OTel 遥测未生效）');
        }
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(150);
  }
  throw new Error(`等待 sidecar /api/health 超时（${STARTUP_TIMEOUT_MS}ms）：${lastError}`);
}

async function main(): Promise<void> {
  const binaryPath = resolveSidecarBinary();
  if (!existsSync(binaryPath)) {
    throw new Error(`sidecar 二进制不存在，请先执行 bun run build:sidecar：${binaryPath}`);
  }
  const pdfRuntimeDir = resolvePdfRuntimeDir();
  if (!existsSync(join(pdfRuntimeDir, 'manifest.json'))) {
    throw new Error(`随包 PDF 运行时目录不完整：${pdfRuntimeDir}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'lexdistill-sidecar-smoke-'));
  const dbPath = join(workDir, 'smoke.db');
  const runtimeDir = join(workDir, 'runtime');
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let exitCode: number | null = null;

  const child = spawn(binaryPath, [], {
    cwd: workDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: workDir,
      USERPROFILE: workDir,
      TMPDIR: workDir,
      TEMP: workDir,
      TMP: workDir,
      ACP_DATA_DIR: join(workDir, 'acp'),
      LEXDISTILL_ACP_LEDGER_PATH: join(workDir, 'ledger.json'),
      NODE_ENV: 'production',
      BUN_ENV: 'production',
      GATEWAY_PORT: String(port),
      LEXDISTILL_DB: dbPath,
      STUDY_STUDIO_DB: dbPath,
      LEXDISTILL_RUNTIME_DIR: runtimeDir,
      STUDY_STUDIO_RUNTIME_DIR: runtimeDir,
      LEXDISTILL_PDF_RUNTIME_DIR: pdfRuntimeDir,
      STUDY_STUDIO_PDF_RUNTIME_DIR: pdfRuntimeDir,
    },
  });

  const exitPromise = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      exitCode = code ?? (signal ? 1 : 0);
      resolve(exitCode);
    });
  });

  child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

  try {
    await waitForHealth(baseUrl, () => exitCode);

    const profileRes = await fetch(`${baseUrl}/api/profile/smoke_user_01`, { signal: AbortSignal.timeout(5000) });
    if (!profileRes.ok) {
      throw new Error(`/api/profile/smoke_user_01 返回 HTTP ${profileRes.status}`);
    }
    const profile = (await profileRes.json()) as Record<string, unknown>;
    if (!profile || typeof profile !== 'object') {
      throw new Error('/api/profile/smoke_user_01 返回空对象');
    }

    const toolsRes = await fetch(`${baseUrl}/api/agent/tools`, { signal: AbortSignal.timeout(5000) });
    if (!toolsRes.ok) {
      throw new Error(`/api/agent/tools 返回 HTTP ${toolsRes.status}`);
    }
    const toolsPayload = (await toolsRes.json()) as { tools?: unknown[] } | unknown[];
    const toolsList = Array.isArray(toolsPayload) ? toolsPayload : toolsPayload?.tools;
    if (!Array.isArray(toolsList) || toolsList.length === 0) {
      throw new Error('/api/agent/tools 未返回已注册工具列表');
    }

    // 与 apps/desktop/src-tauri/src/lib.rs 相同的 stdin 优雅关闭契约
    child.stdin?.write('shutdown\n');
    child.stdin?.end();

    const shutdownResult = await Promise.race([
      exitPromise,
      Bun.sleep(SHUTDOWN_TIMEOUT_MS).then(() => 'timeout' as const),
    ]);
    if (shutdownResult === 'timeout') {
      throw new Error(`sidecar 未在 ${SHUTDOWN_TIMEOUT_MS}ms 内响应 stdin shutdown 命令退出`);
    }
    if (shutdownResult !== 0) {
      throw new Error(`sidecar 优雅退出返回非零退出码：${shutdownResult}`);
    }

    console.log(
      `[smoke-sidecar] OK (${binaryPath}, port=${port}, tools=${toolsList.length}, graceful-exit=0)`,
    );
  } catch (error) {
    if (exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exitPromise.catch(() => undefined), Bun.sleep(1_000)]);
    }
    const stdout = stdoutChunks.join('').trim();
    const stderr = stderrChunks.join('').trim();
    if (stdout) console.error('[smoke-sidecar] stdout:\n' + stdout);
    if (stderr) console.error('[smoke-sidecar] stderr:\n' + stderr);
    throw error;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
