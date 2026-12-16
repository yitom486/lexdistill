import { existsSync, renameSync, unlinkSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { logger } from '@lexdistill/shared';
import * as schema from './schema.js';
import { initSchema } from './ddl.js';
import { seedInitialData } from './seed-bootstrap.js';

export type DrizzleDb = BunSQLiteDatabase<typeof schema>;

export interface DrizzleInstance {
  db: DrizzleDb;
  sqlite: Database;
}

/**
 * Backup and reset legacy pre-v1 on-disk databases that lack `v1-clean-baseline`.
 */
function backupPreBaselineDbIfNeeded(dbPath: string): void {
  if (!existsSync(dbPath)) return;

  let shouldReset = false;
  let walCheckpointed = false;
  const probe = new Database(dbPath);
  try {
    const migrationsTable = probe
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
      )
      .get();
    if (migrationsTable) {
      const cleanBaseline = probe
        .query<{ version: number }, []>(
          "SELECT version FROM schema_migrations WHERE version = 1 AND name = 'v1-clean-baseline'"
        )
        .get();
      shouldReset = !cleanBaseline;
    }
    if (shouldReset) {
      try {
        // 先把 WAL 合并回主库，避免删除 -wal 时丢失未落盘写入。
        const row = probe
          .query<{ busy: number; log: number; checkpointed: number }, []>(
            'PRAGMA wal_checkpoint(TRUNCATE);'
          )
          .get();
        walCheckpointed = !row || (row.busy === 0 && row.log === row.checkpointed);
      } catch {
        walCheckpointed = false;
      }
    }
  } finally {
    probe.close();
  }

  if (!shouldReset) return;

  const backupPath = `${dbPath}.pre-v1-${Date.now()}.bak`;
  renameSync(dbPath, backupPath);
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (!existsSync(sidecar)) continue;
    if (walCheckpointed) {
      unlinkSync(sidecar);
    } else {
      // checkpoint 未完全落盘时保留伴生 WAL/SHM，绝不静默丢数据。
      renameSync(sidecar, `${backupPath}${suffix}`);
    }
  }
  logger.warn('Backed up pre-v1 SQLite database and initialized clean v1 baseline', {
    dbPath,
    backupPath,
    walCheckpointed,
  });
}

/**
 * 初始化 SQLite 结构并挂载 Drizzle ORM 客户端。
 */
export function createDrizzleDb(dbOrPath: Database | string = ':memory:'): DrizzleInstance {
  if (typeof dbOrPath === 'string' && dbOrPath !== ':memory:') {
    backupPreBaselineDbIfNeeded(dbOrPath);
  }

  const sqlite = typeof dbOrPath === 'string' ? new Database(dbOrPath, { create: true }) : dbOrPath;

  // 提升 SQLite 性能与数据完整性
  try {
    sqlite.run('PRAGMA journal_mode = WAL;');
    sqlite.run('PRAGMA foreign_keys = ON;');
  } catch {
    // 内存数据库可能不支持 WAL，静默忽略
  }

  initSchema(sqlite);
  seedInitialData(sqlite);

  const db = drizzle(sqlite, { schema });
  return { db, sqlite };
}
