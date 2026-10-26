import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { initSchema, runMigrations } from '../ddl.js';
import { createV1Schema } from './fixtures/legacy-v1-schema.js';
import * as schema from '../schema.js';

interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface IndexInfo {
  name: string;
  unique: number;
  origin: string;
  partial: number;
  columns: string[];
}

interface TableSnapshot {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
}

interface SchemaDiff {
  key: string;
  detail: string;
}

/**
 * 已知差异白名单（2026-10-26 实测）。
 *
 * 只登记“列顺序”差异：列名/类型/NOT NULL/默认值/索引均一致，但老库由
 * ALTER TABLE 追加列，物理列序与新库最终 DDL 不同。列序差异会影响
 * `INSERT INTO t VALUES (...)` 与 `SELECT *` 的消费方，不能当作不存在。
 *
 * 新增条目必须写清差异来源；3.2 收敛结构后应逐条删除并让测试恢复严格相等。
 */
const KNOWN_SCHEMA_DIFFS = new Set([
  // v040 在 flashcards 表尾追加 vocabulary_id / part_of_speech / examples_json；
  // 新库 DDL 把这三列放在 tags / fsrs 之前。
  'flashcards.column-order',
  // v043 在 learner_language_profiles 表尾追加 daily_goal_new_words / word_level_filter_json；
  // 新库 DDL 把它们放在 total_* 之前。
  'learner_language_profiles.column-order',
  // 同 v043：learner_profiles 的两列也是 ALTER 追加到表尾，新库 DDL 放在 total_* 之前。
  'learner_profiles.column-order',
]);

function readSchema(sqlite: Database): Map<string, TableSnapshot> {
  const tables = sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all();

  const snapshot = new Map<string, TableSnapshot>();
  for (const { name } of tables) {
    const columns = sqlite.query<ColumnInfo, []>(`PRAGMA table_info(${JSON.stringify(name)})`).all();
    const indexes = sqlite
      .query<{ name: string; unique: number; origin: string; partial: number }, []>(
        `PRAGMA index_list(${JSON.stringify(name)})`
      )
      .all()
      .map((index) => ({
        name: index.name,
        unique: index.unique,
        origin: index.origin,
        partial: index.partial,
        columns: sqlite
          .query<{ name: string }, []>(`PRAGMA index_info(${JSON.stringify(index.name)})`)
          .all()
          .map((column) => column.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    snapshot.set(name, { columns, indexes });
  }
  return snapshot;
}

function columnSignature(column: ColumnInfo): string {
  return JSON.stringify({
    name: column.name,
    type: column.type,
    notnull: column.notnull,
    dflt_value: column.dflt_value,
  });
}

function diffTable(table: string, fresh: TableSnapshot, upgraded: TableSnapshot): SchemaDiff[] {
  const diffs: SchemaDiff[] = [];
  const freshColumns = new Map(fresh.columns.map((column) => [column.name, column]));
  const upgradedColumns = new Map(upgraded.columns.map((column) => [column.name, column]));

  for (const name of new Set([...freshColumns.keys(), ...upgradedColumns.keys()])) {
    const a = freshColumns.get(name);
    const b = upgradedColumns.get(name);
    if (!a || !b) {
      diffs.push({
        key: `${table}.column.${name}`,
        detail: `column ${name}: fresh=${a ? columnSignature(a) : '<missing>'} upgraded=${b ? columnSignature(b) : '<missing>'}`,
      });
      continue;
    }
    if (columnSignature(a) !== columnSignature(b)) {
      diffs.push({
        key: `${table}.column.${name}`,
        detail: `column ${name}: fresh=${columnSignature(a)} upgraded=${columnSignature(b)}`,
      });
    }
  }

  const freshOrder = fresh.columns.map((column) => column.name);
  const upgradedOrder = upgraded.columns.map((column) => column.name);
  if (JSON.stringify(freshOrder) !== JSON.stringify(upgradedOrder)) {
    diffs.push({
      key: `${table}.column-order`,
      detail: `column order: fresh=${JSON.stringify(freshOrder)} upgraded=${JSON.stringify(upgradedOrder)}`,
    });
  }

  const freshIndexes = new Map(fresh.indexes.map((index) => [index.name, index]));
  const upgradedIndexes = new Map(upgraded.indexes.map((index) => [index.name, index]));
  for (const name of new Set([...freshIndexes.keys(), ...upgradedIndexes.keys()])) {
    const a = freshIndexes.get(name);
    const b = upgradedIndexes.get(name);
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      diffs.push({
        key: `${table}.index.${name}`,
        detail: `index ${name}: fresh=${JSON.stringify(a)} upgraded=${JSON.stringify(b)}`,
      });
    }
  }

  return diffs;
}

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
      // 非 Drizzle 表导出（类型、常量等）忽略。
    }
  }
  return tables;
}

describe('storage-sqlite schema consistency', () => {
  it('新库与 v1 基线升级库的表、列、索引一致', () => {
    const fresh = new Database(':memory:');
    const upgraded = new Database(':memory:');
    try {
      initSchema(fresh);
      createV1Schema(upgraded);
      runMigrations(upgraded);

      const freshSchema = readSchema(fresh);
      const upgradedSchema = readSchema(upgraded);

      const onlyFresh = [...freshSchema.keys()].filter((table) => !upgradedSchema.has(table));
      const onlyUpgraded = [...upgradedSchema.keys()].filter((table) => !freshSchema.has(table));
      expect({ onlyFresh, onlyUpgraded }).toEqual({ onlyFresh: [], onlyUpgraded: [] });

      const diffs: SchemaDiff[] = [];
      for (const [table, snapshot] of freshSchema) {
        diffs.push(...diffTable(table, snapshot, upgradedSchema.get(table)!));
      }

      const unknown = diffs.filter((diff) => !KNOWN_SCHEMA_DIFFS.has(diff.key));
      const stale = [...KNOWN_SCHEMA_DIFFS].filter(
        (key) => !diffs.some((diff) => diff.key === key)
      );
      expect({ unknown, stale }).toEqual({ unknown: [], stale: [] });
    } finally {
      fresh.close();
      upgraded.close();
    }
  });

  it('schema.ts 的每张 Drizzle 表列集合与新库一致', () => {
    // schema.ts 只覆盖 45 张 Drizzle 表；FTS 影子表、bank_* 题库表等 38 张
    // 由 DDL/迁移单独维护，不在本断言范围内（3.2 收敛事实源时再评估覆盖缺口）。
    const fresh = new Database(':memory:');
    try {
      initSchema(fresh);
      const freshSchema = readSchema(fresh);
      const tables = drizzleTables();

      // 防止 getTableConfig 探测漏表：schema.ts 中每个 sqliteTable( 都必须被识别。
      const schemaSource = readFileSync(new URL('../schema.ts', import.meta.url), 'utf8');
      const declaredTables = schemaSource.match(/sqliteTable\(/g)?.length ?? 0;
      expect(tables.size).toBe(declaredTables);

      const diffs: string[] = [];
      for (const [table, expectedColumns] of [...tables].sort(([a], [b]) => a.localeCompare(b))) {
        const actual = freshSchema.get(table);
        if (!actual) {
          diffs.push(`${table}: missing in fresh DB`);
          continue;
        }
        const actualColumns = actual.columns.map((column) => column.name).sort();
        const expected = [...expectedColumns].sort();
        if (JSON.stringify(actualColumns) !== JSON.stringify(expected)) {
          diffs.push(
            `${table}: drizzle=${JSON.stringify(expected)} db=${JSON.stringify(actualColumns)}`
          );
        }
      }
      expect(diffs).toEqual([]);
    } finally {
      fresh.close();
    }
  });
});
