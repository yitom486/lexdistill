import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * 应用数据目录解析（基础设施，无领域依赖）。
 * LEXDISTILL_RUNTIME_DIR / STUDY_STUDIO_RUNTIME_DIR 覆盖；缺省用户主目录 ~/.lexdistill。
 */
function defaultAppDataDir(): string {
  const newDir = path.join(homedir(), '.lexdistill');
  const legacyDir = path.join(homedir(), '.study-studio');
  if (!fs.existsSync(newDir) && fs.existsSync(legacyDir)) {
    return legacyDir;
  }
  return newDir;
}

/** 用户可写数据目录（媒体、Agent 临时任务），独立于安装包中的只读 PDF 组件。 */
export function defaultRuntimeDir(): string {
  const override = process.env.LEXDISTILL_RUNTIME_DIR || process.env.STUDY_STUDIO_RUNTIME_DIR;
  if (override && override.trim()) return override.trim();
  return path.join(defaultAppDataDir(), 'runtime');
}
