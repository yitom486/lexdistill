import { Database } from 'bun:sqlite';
import { isAbsolute } from 'node:path';
import { exportDatabaseSnapshot } from '@lexdistill/storage-sqlite';

/** 仅供桌面壳一次性调用。通过退出码回传结果，不在网络接口接受文件路径。 */
export async function backupExistingDatabase(args: string[]): Promise<number> {
  const [sourcePath, targetPath] = args;
  if (args.length !== 2 || !sourcePath || !targetPath ||
      !isAbsolute(sourcePath) || !isAbsolute(targetPath)) return 2;
  try {
    const sqlite = new Database(sourcePath, { readwrite: true, create: false });
    try {
      sqlite.run('PRAGMA busy_timeout = 1500');
      const result = await exportDatabaseSnapshot({ sqlite }, { sourcePath, targetPath });
      if (result.ok) return 0;
      if (result.error.code === 'E_INVALID_INPUT') return 2;
      if (result.error.code === 'E_DB_BUSY') return 3;
      return 1;
    } finally {
      sqlite.close();
    }
  } catch {
    return 1;
  }
}
