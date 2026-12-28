import { coachClozeMigration } from '../migrations/v014-coach-cloze.js';
﻿import { describe, expect, it } from 'bun:test';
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

  it('upgrades v16 without changing lesson evidence or allowing duplicate coach receipts', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('DROP TABLE IF EXISTS coach_progress_receipts');
      db.run('DELETE FROM schema_migrations WHERE version=17');
      db.run("INSERT INTO lesson_progress VALUES('u','lesson','before')");
      expect(runMigrations(db).applied).toEqual([17]);
      expect(runMigrations(db).applied).toEqual([]);
      const add = () => db.run("INSERT INTO coach_progress_receipts VALUES('u','req',hex(zeroblob(32)),'now')");
      add();
      expect(add).toThrow();
      expect(db.query('SELECT completed_at FROM lesson_progress').get()).toEqual({ completed_at: 'before' });
    } finally { db.close(); }
  });

  it('adds practice receipts to v15 once without resetting learning records', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE IF EXISTS alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version>=16');
      db.run("INSERT INTO lesson_progress VALUES('u','lesson','before')");
      expect(runMigrations(db).applied).toEqual([16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT * FROM alphabet_practice_receipts').all()).toEqual([]);
      expect(db.query('SELECT completed_at FROM lesson_progress').get()).toEqual({ completed_at: 'before' });
    } finally { db.close(); }
  });

  it('upgrades a populated v1 database once and preserves the document', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      for (const table of ['assessment_pdf_ranges','reading_materials','writing_grade_context','assessment_reviews','assessment_model_requests','assessment_paper_items','assessment_papers','assessment_origins','assessment_versions']) {
        db.run('DROP TABLE ' + table);
      }
      db.run('DROP TABLE writing_receipts');
      db.run('DROP TABLE exam_attempts');
      db.run('DROP TABLE reading_attempts');
      db.run('DROP TABLE textbook_chapter_requests');
      db.run('ALTER TABLE daily_study_plans DROP COLUMN warmup_json');
      for (const column of ['conversation_goal', 'exam_target_score', 'exam_date']) {
        db.run('ALTER TABLE learner_language_profiles DROP COLUMN ' + column);
      }
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 2');
      db.run(`INSERT INTO documents(id,user_id,title,language,source_kind,content,created_at,updated_at)
              VALUES('doc','owner','book','ja','user_import','original','t','t')`);
      expect(runMigrations(db).applied).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT content FROM documents').get()).toEqual({ content: 'original' });
      expect(db.query('SELECT * FROM textbook_chapter_requests').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('leaves v7 learning assets intact when the assessment migration fails midway', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run("INSERT INTO reading_attempts VALUES ('learner','old',1,'original',NULL)");
      for (const table of ['assessment_pdf_ranges','reading_materials','writing_grade_context','assessment_reviews','assessment_model_requests','assessment_paper_items', 'assessment_papers', 'assessment_origins', 'assessment_versions']) {
        db.run('DROP TABLE ' + table);
      }
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 8');
      db.run('CREATE TABLE assessment_origins (legacy TEXT)');
      expect(() => runMigrations(db)).toThrow();
      expect(db.query("SELECT name FROM sqlite_master WHERE name='assessment_versions'").get()).toBeNull();
      expect(db.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 7 });
      db.run('DROP TABLE assessment_origins');
      expect(runMigrations(db).applied).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
      expect(db.query('SELECT receipt_json FROM reading_attempts').get()).toEqual({ receipt_json: 'original' });
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { db.close(); }
  });

  it('rolls back receipts and reviews together on a v8 conflict, keeping the paper', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run("INSERT INTO assessment_papers (id,user_id,language,request_id,request_json,mode,opened_at,scorer) VALUES ('old','u','en','request','{}','practice','t','v1')");
      db.run('DROP TABLE assessment_pdf_ranges');
      db.run('DROP TABLE reading_materials');
      db.run('DROP TABLE writing_grade_context');
      db.run('DROP TABLE assessment_model_requests');
      db.run('DROP TABLE assessment_reviews');
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 9');
      db.run('CREATE TABLE assessment_reviews (legacy TEXT)');
      expect(() => runMigrations(db)).toThrow();
      expect(db.query("SELECT name FROM sqlite_master WHERE name='assessment_model_requests'").get()).toBeNull();
      expect(db.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 8 });
      db.run('DROP TABLE assessment_reviews');
      expect(runMigrations(db).applied).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT id FROM assessment_papers').get()).toEqual({ id: 'old' });
      const add = db.prepare(`INSERT INTO assessment_model_requests
        (user_id,language,request_id,action,request_hash,token,runtime_id,model_id,status,started_at)
        VALUES (?,'en',?,'questions','hash','token','local','test','running','time')`);
      add.run('alex','x');
      expect(() => add.run('alex','y')).toThrow();
      add.run('sam','x');
      db.run("UPDATE assessment_model_requests SET status='unconfirmed',finished_at='end' WHERE user_id='alex'");
      add.run('alex','y');
      expect(() => add.run('alex','x')).toThrow();
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { db.close(); }
  });


  it('migrates v11 without fabricating PDF history or losing previous receipts', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('PRAGMA foreign_keys=ON');
      db.run('DROP TABLE assessment_pdf_ranges');
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 12');
      db.run(`INSERT INTO assessment_model_requests
        (user_id,language,request_id,action,request_hash,token,runtime_id,model_id,status,started_at,finished_at)
        VALUES ('owner','en','r','questions','hash','token','local','test','completed','t','t')`);
      const before = db.query('SELECT * FROM assessment_model_requests').all();
      expect(runMigrations(db).applied).toEqual([12, 13, 14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT * FROM assessment_model_requests').all()).toEqual(before);
      expect(db.query('SELECT * FROM assessment_pdf_ranges').all()).toEqual([]);
      const insert = db.prepare("INSERT INTO assessment_pdf_ranges VALUES (?,'en','r',?,1,?)");
      expect(() => insert.run('another','a'.repeat(64),2)).toThrow();
      expect(() => insert.run('owner','a'.repeat(64),4)).toThrow();
      insert.run('owner','a'.repeat(64),3);
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('upgrades v10 atomically, leaves receipts untouched and never invents saved materials', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('DROP TABLE assessment_pdf_ranges');
      db.run('DROP TABLE reading_materials');
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 11');
      db.run("INSERT INTO writing_receipts VALUES ('student','old','hash','{}',1)");
      db.run('CREATE INDEX reading_material_exposure ON writing_receipts(user_id)');
      expect(() => runMigrations(db)).toThrow();
      expect(db.query("SELECT name FROM sqlite_master WHERE name='reading_materials'").get()).toBeNull();
      expect(db.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 10 });
      db.run('DROP INDEX reading_material_exposure');
      expect(runMigrations(db).applied).toEqual([11, 12, 13, 14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT user_id FROM writing_receipts').get()).toEqual({ user_id: 'student' });
      expect(db.query('SELECT * FROM reading_materials').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('upgrades v9 atomically without inventing evidence for old grades', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('PRAGMA foreign_keys=ON');
      db.run('DROP TABLE assessment_pdf_ranges');
      db.run('DROP TABLE reading_materials');
      db.run('DROP TABLE writing_grade_context');
      db.run('DROP TABLE coach_cloze');
      db.run('ALTER TABLE textbook_exercise_items DROP COLUMN printed_key_json');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 10');
      db.run("INSERT INTO writing_receipts VALUES ('learner','old','hash','{ \"score\": 92 }',1)");
      const original = db.query('SELECT * FROM writing_receipts').all();
      db.run('CREATE INDEX writing_grade_history ON writing_receipts(user_id)');
      expect(() => runMigrations(db)).toThrow();
      expect(db.query("SELECT name FROM sqlite_master WHERE name='writing_grade_context'").get()).toBeNull();
      expect(db.query('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 9 });
      expect(db.query('SELECT * FROM writing_receipts').all()).toEqual(original);
      db.run('DROP INDEX writing_grade_history');
      expect(runMigrations(db).applied).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      expect(db.query('SELECT * FROM writing_receipts').all()).toEqual(original);
      expect(db.query('SELECT * FROM writing_grade_context').all()).toEqual([]);
      const insert = db.prepare(`INSERT INTO writing_grade_context
        (user_id,request_id,language,skill_id,graded_at,model_id,rubric_version,integrity_hash)
        VALUES (?,'old',?,'grammar','2026-01-02T03:04:05.000Z','local','textbook-grade-v1',?)`);
      const hash = 'a'.repeat(64);
      expect(() => insert.run('other', 'en', hash)).toThrow();
      expect(() => insert.run('learner', 'xx', hash)).toThrow();
      expect(() => insert.run('learner', 'en', 'short')).toThrow();
      insert.run('learner', 'en', hash);
      expect(() => insert.run('learner', 'ja', hash)).toThrow();
      db.run('DELETE FROM writing_receipts');
      expect(db.query('SELECT * FROM writing_grade_context').all()).toEqual([]);
      expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally { db.close(); }
  });

  it('upgrades v13 once and enforces one open conversation exercise per owner and language', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('DROP TABLE coach_cloze');
      db.run('PRAGMA foreign_keys = ON');
      db.run('DROP TABLE coach_progress_receipts');
      db.run('DROP TABLE alphabet_practice_receipts');
      db.run('DELETE FROM schema_migrations WHERE version >= 14');
      expect(runMigrations(db).applied).toEqual([14, 15, 16, 17]);
      expect(runMigrations(db).applied).toEqual([]);
      db.run(`INSERT INTO documents(id,user_id,title,language,source_kind,content,created_at,updated_at)
              VALUES('book','u','book','en','user_import','until noon','t','t')`);
      const add = db.prepare(`INSERT INTO coach_cloze
        (user_id,language,thread_id,document_id,source_ref,quote,answer,target_key,material_key,issued_at,changed_material)
        VALUES('u','en',?,'book','book','until noon','until','until','m',1,0)`);
      add.run('t1');
      expect(() => add.run('t1')).toThrow();
      add.run('t2');
      db.run("DELETE FROM documents WHERE id='book'");
      expect(db.query('SELECT * FROM coach_cloze').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('preserves pending local exercises when adding news and choice support to v14', () => {
    const db = new Database(':memory:');
    try {
      initSchema(db);
      db.run('DROP TABLE coach_cloze');
      db.run('DELETE FROM schema_migrations WHERE version=15');
      db.exec(coachClozeMigration.sql);
      db.run(`INSERT INTO documents(id,user_id,title,language,source_kind,content,created_at,updated_at)
              VALUES('book','u','book','en','user_import','until noon','t','t')`);
      db.run(`INSERT INTO coach_cloze
        (user_id,language,thread_id,document_id,source_ref,quote,answer,target_key,material_key,issued_at,changed_material)
        VALUES('u','en','thread','book','book','until noon','until','until','m',1,0)`);
      expect(runMigrations(db).applied).toEqual([15]);
      expect(db.query('SELECT quote,choices_json,news_title FROM coach_cloze').get())
        .toEqual({ quote: 'until noon', choices_json: null, news_title: null });
      expect(runMigrations(db).applied).toEqual([]);
    } finally { db.close(); }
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
      sqlite.close();
    }
  });
});
