import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { createDrizzleDb } from '../connection.js';
import { initSchema, runMigrations } from '../ddl.js';
import * as schema from '../schema.js';

const cleanupDirs: string[] = [];
const cleanupDbs: Database[] = [];

async function rmRetry(dir: string): Promise<void> {
  let last: unknown = null;
  for (let i = 0; i < 12; i++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      last = error;
      await new Promise((r) => setTimeout(r, Math.min(20 * 2 ** i, 500)));
    }
  }
  throw last;
}

afterEach(async () => {
  for (const db of cleanupDbs.splice(0)) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  for (const dir of cleanupDirs.splice(0)) {
    await rmRetry(dir);
  }
});

function drizzleTables(): Map<string, string[]> {
  const tables = new Map<string, string[]>();
  for (const value of Object.values(schema)) {
    if (!value || typeof value !== 'object') continue;
    try {
      const config = getTableConfig(value as never);
      if (config?.name && Array.isArray(config.columns)) {
        tables.set(
          config.name,
          config.columns.map((column) => column.name)
        );
      }
    } catch {
      // Non-table exports are ignored.
    }
  }
  return tables;
}

describe('storage-sqlite v1-clean-baseline consistency', () => {
  it('schema.ts every Drizzle table matches ddl.ts columns and column order 1-to-1', () => {
    const fresh = new Database(':memory:');
    try {
      initSchema(fresh);
      const tables = drizzleTables();

      const schemaSource = readFileSync(new URL('../schema.ts', import.meta.url), 'utf8');
      const declaredTables = schemaSource.match(/sqliteTable\(/g)?.length ?? 0;
      expect(tables.size).toBe(declaredTables);

      const diffs: string[] = [];
      for (const [table, expectedOrder] of [...tables].sort(([a], [b]) => a.localeCompare(b))) {
        const pragma = fresh.query<{ name: string }, []>(`PRAGMA table_info('${table}')`).all();
        if (pragma.length === 0) {
          diffs.push(`${table}: missing in fresh DB`);
          continue;
        }
        const actualOrder = pragma.map((column) => column.name);
        if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) {
          diffs.push(
            `${table}: drizzle=${JSON.stringify(expectedOrder)} db=${JSON.stringify(actualOrder)}`
          );
        }
      }
      expect(diffs).toEqual([]);
    } finally {
      fresh.close();
    }
  });

  it('drops retired document_structure and keeps initSchema + runMigrations idempotent', () => {
    const fresh = new Database(':memory:');
    try {
      initSchema(fresh);
      expect(
        fresh.query("SELECT name FROM sqlite_master WHERE name = 'document_structure'").get()
      ).toBeNull();
      expect(runMigrations(fresh).applied).toEqual([]);
      expect(fresh.query('SELECT version, name FROM schema_migrations').all()).toEqual([
        { version: 1, name: 'v1-clean-baseline' },
      ]);
    } finally {
      fresh.close();
    }
  });

  it('createDrizzleDb backs up pre-v1 on-disk database and resets to clean v1 baseline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lexdistill-pre-v1-'));
    cleanupDirs.push(dir);
    const dbPath = join(dir, 'legacy.db');
    const legacy = new Database(dbPath, { create: true });
    legacy.run('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    legacy.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'legacy-baseline', '2026-01-01T00:00:00.000Z')");
    legacy.run('CREATE TABLE document_structure (document_id TEXT PRIMARY KEY)');
    legacy.close();

    const { sqlite } = createDrizzleDb(dbPath);
    cleanupDbs.push(sqlite);
    expect(
      sqlite.query('SELECT version, name FROM schema_migrations').all()
    ).toEqual([{ version: 1, name: 'v1-clean-baseline' }]);
    expect(
      sqlite.query("SELECT name FROM sqlite_master WHERE name = 'document_structure'").get()
    ).toBeNull();

    const files = readdirSync(dir);
    expect(files.some((f) => f.startsWith('legacy.db.pre-v1-') && f.endsWith('.bak'))).toBe(true);
  });

  it('checkpoints WAL before backing up pre-v1 database so uncheckpointed writes are preserved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lexdistill-pre-v1-wal-'));
    cleanupDirs.push(dir);
    const dbPath = join(dir, 'legacy-wal.db');
    const legacy = new Database(dbPath, { create: true });
    legacy.run('PRAGMA journal_mode = WAL;');
    legacy.run('PRAGMA wal_autocheckpoint = 0;');
    legacy.run('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    legacy.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'legacy-baseline', '2026-01-01T00:00:00.000Z')");
    legacy.run('CREATE TABLE legacy_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    legacy.run("INSERT INTO legacy_notes (id, body) VALUES ('n1', 'preserved-from-wal')");
    legacy.close();

    const { sqlite } = createDrizzleDb(dbPath);
    cleanupDbs.push(sqlite);

    const backupFile = readdirSync(dir).find(
      (f) => f.startsWith('legacy-wal.db.pre-v1-') && f.endsWith('.bak')
    );
    expect(backupFile).toBeDefined();

    const restored = new Database(join(dir, backupFile!), { readonly: true });
    cleanupDbs.push(restored);
    const row = restored
      .query<{ id: string; body: string }, []>("SELECT id, body FROM legacy_notes WHERE id = 'n1'")
      .get();
    expect(row).toEqual({ id: 'n1', body: 'preserved-from-wal' });
  });
});
