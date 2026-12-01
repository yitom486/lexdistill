import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePdfRuntime } from '../src/infrastructure/pdf-runtime/pdf-runtime-provision.js';

const forTest = process.argv.includes('--test');
const target = forTest
  ? resolve(process.env.LEXDISTILL_TEST_RUNTIME_DIR || process.env.STUDY_STUDIO_TEST_RUNTIME_DIR || fileURLToPath(new URL('../src/.test-runtime/', import.meta.url)))
  : fileURLToPath(new URL('../../desktop/src-tauri/resources/pdf-runtime/', import.meta.url));

try {
  await preparePdfRuntime({ runtimeDir: target });
} catch (e) {
  // 已就绪时 preparePdfRuntime 只做加载校验，不触网；走到这里说明缓存缺失或不完整。
  const detail = e instanceof Error ? e.message : String(e);
  console.error(
    `[pdf-build] PDF 组件未就绪：${detail}\n` +
      `[pdf-build] 目标目录：${target}\n` +
      '[pdf-build] 该步骤首次执行需要联网下载固定版本构件（约 90 MB），之后复用本地缓存。' +
      '离线环境下无法初始化；请在有网环境先执行一次，或把已就绪的目录整体复制过来。'
  );
  process.exit(1);
}
console.log(`[pdf-build] PDF 组件已准备并加载验证：${target}`);
