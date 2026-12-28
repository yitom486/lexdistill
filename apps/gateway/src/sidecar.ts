/**
 * Gateway sidecar / 独立二进制入口（P4-B）。
 * 由 `bun scripts/build-sidecar.ts` 编译为 Tauri sidecar；桌面壳经
 * STUDY_STUDIO_DB / GATEWAY_PORT 环境变量指定库路径与端口。
 * 不改动 index.ts（导入即建仓储/路由对象，但不监听；监听只在此入口显式启动，
 * 避免单测与 Hono RPC 导入时误起端口）。
 */
// 备份进程只打开已有文件，绝不能导入会自动建库、迁移、预置内容的生产单例。
if (process.argv[2] === '--backup-database') {
  const { backupExistingDatabase } = await import('./bootstrap/backup-database.js');
  process.exit(await backupExistingDatabase(process.argv.slice(3)));
}

import { desktopReviewPipe } from './bootstrap/desktop-review.js';
import {
  attachShutdownSignals,
  attachShutdownStdin,
  createShutdownController,
} from './bootstrap/shutdown-control.js';

// Engine children must not open a database, listen on a port or consume gateway shutdown messages.
if (process.argv[2] === '--acp-engine') {
  require('@yitom/acp-client/sidecar');
} else {
  const host = process.env.LEXDISTILL_AGENT_HOST;
  delete process.env.LEXDISTILL_AGENT_HOST;
  const key = process.env.LEXDISTILL_REVIEW_PIPE;
  delete process.env.LEXDISTILL_REVIEW_PIPE;
  const pipe = key === undefined ? undefined : desktopReviewPipe(key, line => process.stdout.write(line));
  const { startGatewayServer, stopGatewayServer, gatewayServer, drizzleRepo } = await import('./index.js');
  if (pipe) {
    if (host !== undefined) gatewayServer.acpAdapterPool.attachNativeHost(host);
    gatewayServer.nativeAgent = pipe.agent(gatewayServer.acpLedger);
    gatewayServer.nativeDirectory = pipe.study.directory;
    drizzleRepo.nativeStudy = pipe.study;
    gatewayServer.pipelineJobs.native = pipe.study.importJobs;
    drizzleRepo.nativeCards = pipe.cards;
    drizzleRepo.nativeDictionary = pipe.dictionary;
    drizzleRepo.nativeReview = pipe.grade;
    drizzleRepo.nativeChapter = pipe.chapter;
    drizzleRepo.nativeLesson = pipe.lesson;
    drizzleRepo.nativeTextbooks = pipe.textbooks;
    drizzleRepo.nativeCheckpoints = pipe.checkpoints;
    process.stdin.once('end', pipe.close);
  }
  const listener = startGatewayServer();
  const shutdown = createShutdownController({
    stop: close => stopGatewayServer(listener, close),
    exit: (code) => process.exit(code),
    reportError: (error) => {
      console.error(`[gateway] 网关退出失败：${error instanceof Error ? error.message : String(error)}`);
    },
  });

  attachShutdownStdin(process.stdin, () => {
    console.log('[gateway] 收到 sidecar shutdown 命令，正在关闭监听并退出…');
    shutdown.request('stdin');
  }, pipe?.receive);
  attachShutdownSignals(process, (signal) => {
    console.log(`[gateway] 收到 ${signal}，正在关闭监听并退出…`);
    shutdown.request(signal);
  });
}
