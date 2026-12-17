import { Database } from 'bun:sqlite';
import { lstat, realpath, rename, stat, unlink } from 'node:fs/promises';
import { constants, copyFileSync, rmSync, statSync, type Stats } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import {
  ok,
  err,
  type Result,
  BusinessError,
  translateToBusinessError,
  generateId,
} from '@lexdistill/shared';

/**
 * 整库只读快照导出（P5-1）。
 * - 一致性：WAL 库先 `wal_checkpoint(TRUNCATE)`（busy 即 retryable err），
 *   在短写锁内确认没有新增 WAL 并复制主库，防止并发检查点写入；
 *   不执行迁移或 VACUUM；
 * - 路径先验：非法路径在任何 IO 前拒绝（取消保存零副作用）；
 * - 临时文件＋原子替换：同目录 tmp 写→校验→rename，失败清 tmp，目标无半成品；
 * - 校验：只读打开＋`integrity_check`＋migrations 表可读，三者缺一即失败。
 */

export interface ExportDatabaseSnapshotInput {
  /** 源库文件路径（':memory:'／空拒绝）。 */
  sourcePath: string;
  /** 目标文件路径（父目录须存在；已存在则原子覆盖，覆盖确认由调用方 UI 负责）。 */
  targetPath: string;
}

export interface DatabaseSnapshotInfo {
  sourcePath: string;
  targetPath: string;
  bytes: number;
  tables: number;
}

function isValidFilePath(p: string): boolean {
  const v = p.trim();
  if (!v || v === ':memory:') return false;
  if (v.includes('\0')) return false;
  return true;
}

const journals = ['-wal', '-shm', '-journal'];

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

// 保存对话框只授权替换目标本身，不能替换源库的别名、日志或拼接另一份库的旧 WAL。
async function safeDestination(source: string, target: string, sourceStat: Stats) {
  const dest = await entry(target);
  if (dest && (!dest.isFile() || (dest.dev === sourceStat.dev && dest.ino === sourceStat.ino))) return false;
  const sourceName = await realpath(source);
  const targetName = join(await realpath(dirname(target)), basename(target));
  for (const suffix of journals) {
    if (targetName.toLowerCase() === (sourceName + suffix).toLowerCase() || await entry(target + suffix)) return false;
  }
  return true;
}

export async function exportDatabaseSnapshot(
  deps: { sqlite: Database },
  input: ExportDatabaseSnapshotInput
): Promise<Result<DatabaseSnapshotInfo, BusinessError>> {
  const { sourcePath, targetPath } = input;
  // 零副作用前置校验：非法路径直接拒绝，不建 tmp、不碰目标。
  if (!isValidFilePath(sourcePath) || !isValidFilePath(targetPath)) {
    return err(new BusinessError('E_INVALID_INPUT', '备份源或目标路径非法', 'VALIDATION'));
  }
  let sourceStat: Stats;
  try {
    sourceStat = await stat(sourcePath);
  } catch {
    return err(new BusinessError('E_NOT_FOUND', '源数据库文件不存在', 'DATABASE'));
  }
  if (!sourceStat.isFile()) {
    return err(new BusinessError('E_INVALID_INPUT', '源数据库不是常规文件', 'VALIDATION'));
  }
  try {
    if (!(await safeDestination(sourcePath, targetPath, sourceStat))) {
      return err(new BusinessError('E_INVALID_INPUT', '请选择新的备份文件，避开原库和已有数据库日志。', 'VALIDATION'));
    }
  } catch {
    return err(new BusinessError('E_INVALID_INPUT', '无法检查备份目录。', 'VALIDATION'));
  }

  // WAL 检查点：忙即 retryable 失败，不拷贝半截状态。
  try {
    const ck = deps.sqlite
      .query('PRAGMA wal_checkpoint(TRUNCATE)')
      .get() as { busy: number; log: number; checkpointed: number } | null;
    if (ck && ck.busy !== 0) {
      return err(
        new BusinessError('E_DB_BUSY', '备份时数据库忙，请稍后重试。', 'DATABASE', true)
      );
    }
  } catch (error) {
    return err(
      translateToBusinessError(error, { category: 'DATABASE', action: 'exportSnapshotCheckpoint' })
    );
  }

  // 同目录 tmp（同文件系统，rename 原子）。
  const tmpPath = join(dirname(targetPath), `.${basename(targetPath)}.${generateId('snap')}.tmp`);
  let created = false;
  try {
    // 锁只覆盖复制，校验与替换不占用写锁。检查点和取锁之间有写入时请用户重试。
    const copied = deps.sqlite.transaction(() => {
      if (statSync(sourcePath + '-wal', { throwIfNoEntry: false })?.size) return false;
      copyFileSync(sourcePath, tmpPath, constants.COPYFILE_EXCL);
      created = true;
      return true;
    }).immediate();
    if (!copied) return err(new BusinessError('E_DB_BUSY', '备份时数据库忙，请稍后重试。', 'DATABASE', true));
    const tables = validateTemporarySnapshot(tmpPath);
    const { size: bytes } = await stat(tmpPath);
    if (!(await safeDestination(sourcePath, targetPath, sourceStat))) {
      return err(new BusinessError('E_INVALID_INPUT', '备份目标已变化，请选择新文件。', 'VALIDATION'));
    }
    await rename(tmpPath, targetPath);
    created = false;
    return ok({ sourcePath, targetPath, bytes, tables });
  } catch (error) {
    return err(translateToBusinessError(error, { category: 'DATABASE', action: 'exportSnapshot' }));
  } finally {
    if (created) await unlink(tmpPath).catch(() => {});
  }
}

// Only for a private, checkpointed copy. Never remove WAL files from a live source or destination.
export function validateTemporarySnapshot(path: string): number {
  if (!path.endsWith('.tmp')) throw new Error('只允许校验临时快照');
  const db = new Database(path, { readonly: true, create: false });
  try {
    const rows = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all();
    if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok') {
      throw new BusinessError('E_DB_CORRUPT', '备份校验失败：完整性检查未通过。', 'DATABASE');
    }
    db.query('SELECT COUNT(*) AS n FROM schema_migrations').get();
    return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get()!.n;
  } finally {
    db.close();
    // SQLite may create both when opening a WAL-mode copy, even in read-only mode.
    for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true });
  }
}
