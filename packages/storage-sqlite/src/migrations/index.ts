import { coachProgressReceiptsMigration } from './v017-coach-progress-receipts.js';
import { alphabetPracticeReceiptsMigration } from './v016-alphabet-practice-receipts.js';
import { coachPracticeMigration } from './v015-coach-practice.js';
import { coachClozeMigration } from './v014-coach-cloze.js';
import { printedKeyMigration } from './v013-textbook-printed-key.js';
import { assessmentPdfRangesMigration } from './v012-assessment-pdf-ranges.js';
import { readingMaterialsMigration } from './v011-reading-materials.js';
import { writingGradeContextMigration } from './v010-writing-grade-context.js';
import { assessmentReviewMigration } from './v009-assessment-review.js';
import { assessmentMigration } from './v008-assessment.js';
import { writingReceiptsMigration } from './v007-writing-receipts.js';
import { examAttemptsMigration } from './v006-exam-attempts.js';
import { readingAttemptsMigration } from './v005-reading-attempts.js';
import type { SchemaMigration } from './types.js';
import { chapterRequestsMigration } from './v002-chapter-requests.js';
import { languageGoalsMigration } from './v003-language-goals.js';
import { dailyWarmupMigration } from './v004-daily-warmup.js';

export type { SchemaMigration };

/**
 * Schema migration catalog (`SCHEMA_MIGRATIONS`).
 *
 * `version = 1` (`v1-clean-baseline`) represents the collapsed clean v1 baseline
 * created directly by `initSchema()` in `ddl.ts`. Forward-only schema upgrades
 * added after v1 start cleanly at `v002` (`version = 2`).
 */
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [chapterRequestsMigration, languageGoalsMigration, dailyWarmupMigration, readingAttemptsMigration, examAttemptsMigration, writingReceiptsMigration, assessmentMigration, assessmentReviewMigration, writingGradeContextMigration, readingMaterialsMigration, assessmentPdfRangesMigration, printedKeyMigration, coachClozeMigration, coachPracticeMigration, alphabetPracticeReceiptsMigration, coachProgressReceiptsMigration];
