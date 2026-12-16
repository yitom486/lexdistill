import { Database } from 'bun:sqlite';
import { drizzle, type BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import * as schema from './schema.js';
import { initializeLearningSchema } from './upgrade-published.js';
import { seedInitialData } from './seed-bootstrap.js';

export type DrizzleDb = BunSQLiteDatabase<typeof schema>;

export interface DrizzleInstance {
  db: DrizzleDb;
  sqlite: Database;
}

/**
 * 初始化 SQLite 结构并挂载 Drizzle ORM 客户端。
 */
export function createDrizzleDb(dbOrPath: Database | string = ':memory:'): DrizzleInstance {
  const owned = typeof dbOrPath === 'string';
  const sqlite = owned ? new Database(dbOrPath, { create: true }) : dbOrPath;
  try {
    sqlite.run('PRAGMA foreign_keys = ON;');
    initializeLearningSchema(sqlite);
    seedInitialData(sqlite);
    return { db: drizzle(sqlite, { schema }), sqlite };
  } catch (error) {
    if (owned) sqlite.close();
    throw error;
  }
}
