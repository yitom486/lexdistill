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
        { version: 2, name: 'chapter-requests' },
        { version: 3, name: 'language-goals' },
        { version: 4, name: 'daily-warmup' },
        { version: 5, name: 'reading-attempts' },
        { version: 6, name: 'exam-attempts' },
        { version: 7, name: 'writing-receipts' },
        { version: 8, name: 'assessment' },
        { version: 9, name: 'assessment-review' },
        { version: 10, name: 'writing-grade-context' },
        { version: 11, name: 'reading-materials' },
        { version: 12, name: 'assessment-pdf-ranges' },
        { version: 13, name: 'textbook-printed-key' },
        { version: 14, name: 'coach-cloze' },
        { version: 15, name: 'coach-practice' },
        { version: 16, name: 'alphabet-practice-receipts' },
        { version: 17, name: 'coach-progress-receipts' },
      ]);
    } finally {
      fresh.close();
    }
  });

  it('createDrizzleDb leaves an unrecognized legacy database untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lexdistill-pre-v1-'));
    cleanupDirs.push(dir);
    const dbPath = join(dir, 'legacy.db');
    const legacy = new Database(dbPath, { create: true });
    legacy.run('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    legacy.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'legacy-baseline', '2026-01-01T00:00:00.000Z')");
    legacy.run('CREATE TABLE document_structure (document_id TEXT PRIMARY KEY)');
    legacy.close();

    expect(() => createDrizzleDb(dbPath)).toThrow('无法识别');
    const unchanged = new Database(dbPath, { readonly: true });
    cleanupDbs.push(unchanged);
    expect(unchanged.query('SELECT name FROM schema_migrations').get()).toEqual({ name: 'legacy-baseline' });
    expect(unchanged.query("SELECT name FROM sqlite_master WHERE name = 'document_structure'").get()).toBeTruthy();
    expect(readdirSync(dir)).toEqual(['legacy.db']);
  });

  for (const broken of [false, true]) {
    it(broken ? 'rolls back the entire published upgrade on a migration conflict'
      : 'upgrades the published v48 database in place with a recoverable snapshot', () => {
      const dir = mkdtempSync(join(tmpdir(), 'lexdistill-v48-'));
      cleanupDirs.push(dir);
      const file = join(dir, 'student.db');
      const old = new Database(file, { create: true });
      initSchema(old);
      old.run('PRAGMA journal_mode = WAL');
      old.run('PRAGMA wal_autocheckpoint = 0');
      for (const table of ['assessment_pdf_ranges','reading_materials','writing_grade_context','assessment_reviews','assessment_model_requests','assessment_paper_items','assessment_papers','assessment_origins','assessment_versions']) {
        old.run('DROP TABLE ' + table);
      }
      old.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      old.run('DROP TABLE coach_progress_receipts');
      old.run('DROP TABLE alphabet_practice_receipts');
      old.run('DROP TABLE coach_cloze');
      old.run('DROP TABLE writing_receipts');
      old.run('DROP TABLE exam_attempts');
      old.run('DROP TABLE reading_attempts');
      old.run('DROP TABLE textbook_chapter_requests');
      if (!broken) old.run('ALTER TABLE daily_study_plans DROP COLUMN warmup_json');
      for (const col of ['conversation_goal', 'exam_target_score', 'exam_date']) {
        old.run('ALTER TABLE learner_language_profiles DROP COLUMN ' + col);
      }
      old.run('DELETE FROM schema_migrations');
      const names = [
        "legacy-baseline",
        "encountered-terms",
        "card-drafts-reading-positions",
        "activity-alphabet-counts",
        "kana-learning-guides",
        "placement-exams",
        "flashcards-studied-at",
        "kana-practice-states",
        "card-drafts-kind",
        "term-examples",
        "curriculum-lessons",
        "unit-progress",
        "placement-blueprint",
        "textbook-shred",
        "document-structure",
        "textbook-exercises-grammar-examples",
        "lesson-sort-order",
        "seed-materialization-state",
        "toc-import-sessions",
        "toc-import-session-document",
        "toc-import-session-ast-fp",
        "review-schedule-events",
        "content-segments",
        "content-sources",
        "selection-contexts",
        "term-occurrence-segments",
        "encountered-term-counts",
        "ai-artifact-runs",
        "artifact-user",
        "knowledge-points",
        "textbook-slots-and-prune",
        "drop-toc-import-sessions",
        "textbook-lesson-pedagogy",
        "textbook-structured-content",
        "textbook-import-events",
        "textbook-vocab-ai-explanation",
        "textbook-learning-tables",
        "exercise-difficulty",
        "exercise-attempt-history",
        "vocabulary-flashcards",
        "textbook-vocabulary-learning-fields",
        "vocabulary-learning-content-fields",
        "daily-new-words-config",
        "question-generation-bank",
        "generation-audio-budget-and-legacy-types",
        "generation-task-blueprint-and-limits",
        "bank-answer-submissions",
        "bank-answer-context"
      ];
      names.forEach((name, index) => old.run("INSERT INTO schema_migrations VALUES (?, ?, 't')", [index + 1, name]));
      old.run(`INSERT INTO documents(id,user_id,title,language,source_kind,content,created_at,updated_at)
          VALUES('doc','owner','book','ja','user_import','original','t','t')`);
      old.run('CREATE TABLE legacy_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
      old.run("INSERT INTO legacy_notes VALUES ('n1', 'preserved-from-wal')");
      cleanupDbs.push(old);
      const content = (db: Database) => db.query("SELECT content FROM documents WHERE id='doc'").get();
      if (broken) {
        expect(() => createDrizzleDb(file)).toThrow();
        expect(old.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 48 });
        expect(old.query("SELECT name FROM sqlite_master WHERE name='textbook_chapter_requests'").get()).toBeNull();
      } else {
        const { sqlite } = createDrizzleDb(file);
        cleanupDbs.push(sqlite);
        expect(content(sqlite)).toEqual({ content: 'original' });
        expect(sqlite.query('SELECT COUNT(*) AS n FROM schema_migrations_v48').get()).toEqual({ n: 48 });
        expect(runMigrations(sqlite).applied).toEqual([]);
        const reopened = createDrizzleDb(file);
        cleanupDbs.push(reopened.sqlite);
        expect(content(reopened.sqlite)).toEqual({ content: 'original' });
      }
      expect(readdirSync(dir).filter(name => name.includes('.tmp'))).toEqual([]);
      const backups = readdirSync(dir).filter(name => name.endsWith('.bak'));
      expect(backups).toHaveLength(1);
      const backup = new Database(join(dir, backups[0]!), { readonly: true });
      cleanupDbs.push(backup);
      expect(backup.query("SELECT body FROM legacy_notes WHERE id='n1'").get()).toEqual({ body: 'preserved-from-wal' });
      expect(content(backup)).toEqual({ content: 'original' });
      expect(backup.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 48 });
    });
  }
});
