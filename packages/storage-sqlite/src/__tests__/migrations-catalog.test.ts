import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SCHEMA_MIGRATIONS as inline, initSchema, runMigrations } from '../ddl.js';
import { SCHEMA_MIGRATIONS as catalog } from '../migrations/index.js';

/**
 * Verifies single-source catalog parity (`ddl.ts` <-> `migrations/index.ts`)
 * and clean `v1-clean-baseline` initialization invariants.
 */
describe('schema migrations catalog (ddl.ts ↔ migrations/)', () => {
  it('ddl 与 migrations/ 调度与目录 catalog 为同一份清单', () => {
    expect(inline).toBe(catalog);
    expect(catalog.map((m) => m.version)).toEqual(inline.map((m) => m.version));
    expect(catalog.length).toBeGreaterThanOrEqual(0);
  });

  it('forward migrations start cleanly from version 2 when present', () => {
    const dir = join(import.meta.dir, '../migrations');
    const files = readdirSync(dir).filter((f) => /^v\d{3}-.+\.ts$/.test(f)).sort();
    expect(files).toHaveLength(catalog.length);
    for (let i = 0; i < catalog.length; i++) {
      const m = catalog[i]!;
      expect(m.version).toBe(i + 2);
      const nnn = String(m.version).padStart(3, '0');
      expect(files[i]).toBe(`v${nnn}-${m.name}.ts`);
      expect(m.sql.trim().length).toBeGreaterThan(0);
    }
  });

  it('clean baseline creates v1-clean-baseline without retired legacy tables', () => {
    const sqlite = new Database(':memory:');
    try {
      initSchema(sqlite);
      initSchema(sqlite);
      expect(runMigrations(sqlite).applied).toEqual([]);
      expect(
        sqlite
          .query(
            "SELECT name FROM sqlite_master WHERE name IN ('document_structure','textbook_lessons','textbook_lines','textbook_vocab','textbook_grammar','textbook_exercises')"
          )
          .all()
      ).toEqual([]);
      expect(sqlite.query('SELECT version, name FROM schema_migrations ORDER BY version').all()).toEqual([
        { version: 1, name: 'v1-clean-baseline' },
      ]);
    } finally {
      sqlite.close();
    }
  });
});
