import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, renameSync, rmSync } from 'node:fs';
import type { Database } from 'bun:sqlite';
import { validateTemporarySnapshot } from './adapters/maintenance/db-backup.js';
import { initSchema } from './ddl.js';

// Ordered migration names from the published v0.2.1 tag (4cdc4de). Its 48 versions
// predate the renumbered catalog. Keep the original ledger and all learning tables.
const publishedHistory = 'c791c2d2db863cbe7ae675d10365bf3e14ebb6ed2321e46271b3518ef3b40760';

function needsUpgrade(db: Database): boolean {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()) {
    return false;
  }
  const history = db.query<{ version: number; name: string }, []>(
    'SELECT version, name FROM schema_migrations ORDER BY version'
  ).all();
  if (history[0]?.version === 1 && history[0].name === 'v1-clean-baseline') return false;
  const digest = createHash('sha256').update(history.map(row => row.name).join('\n')).digest('hex');
  if (history.length !== 48 || history.some((row, i) => row.version !== i + 1) || digest !== publishedHistory) {
    throw new Error('无法识别学习库的迁移历史，已停止升级并保留原库。');
  }
  return true;
}

function snapshot(file: string) {
  const backup = file + '.pre-v48-upgrade-' + randomUUID() + '.bak';
  const tmp = backup + '.tmp';
  try {
    copyFileSync(file, tmp, constants.COPYFILE_EXCL);
    validateTemporarySnapshot(tmp);
    renameSync(tmp, backup);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function initializeLearningSchema(db: Database): void {
  if (!needsUpgrade(db)) {
    db.run('PRAGMA journal_mode = WAL');
    return initSchema(db);
  }
  const main = db.query<{ name: string; file: string }, []>('PRAGMA database_list').all()
    .find(row => row.name === 'main');
  if (!main?.file) throw new Error('旧版学习库需要本地文件以保留升级备份。');

  // A checkpoint alone does not exclude a writer between checkpoint and copy.
  const revision = () => db.query<{ data_version: number }, []>('PRAGMA data_version').get()?.data_version;
  const before = revision();
  const checkpoint = db.query<{ busy: number }, []>('PRAGMA wal_checkpoint(TRUNCATE)').get();
  if (checkpoint?.busy !== 0) throw new Error('学习库正忙，请退出其他实例后重新升级。');
  db.transaction(() => {
    if (before === undefined || before !== revision() || !needsUpgrade(db)) {
      throw new Error('学习库已被其他进程修改，请重试升级。');
    }
    snapshot(main.file);
    db.run('ALTER TABLE schema_migrations RENAME TO schema_migrations_v48');
    initSchema(db);
    validateIntegrity(db);
  }).immediate();
  db.run('PRAGMA journal_mode = WAL');
}

function validateIntegrity(db: Database) {
  const result = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all();
  if (result.length !== 1 || result[0]?.integrity_check !== 'ok') {
    throw new Error('升级后学习库完整性检查未通过，已回滚。');
  }
}
