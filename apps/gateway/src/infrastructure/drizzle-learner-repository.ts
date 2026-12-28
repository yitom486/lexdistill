import { createTextbookRepository } from './repositories/textbook.js';
import { createVocabularyRepository } from './repositories/vocabulary.js';
import { createReviewRepository, type NativeReview } from './repositories/review.js';
import { createDictionaryRepository } from './repositories/dictionary.js';
import { desktopOwner } from './desktop-owner.js';
import type { NativeDictionary } from './desktop-dictionary.js';
import { cardRoutes, type NativeCards } from './desktop-cards.js';
import { createFlashcardsRepository } from './repositories/flashcards.js';
import type { DesktopStudy } from './desktop-study-plan.js';
import { createProgressRepository } from './repositories/progress.js';
import { createCurriculumRepository } from './repositories/curriculum.js';
import { createLibraryRepository, type NativeChapter, type NativeCheckpoints, type NativeLesson, type NativeTextbooks } from './repositories/library.js';
import { createPlacementRepository } from './repositories/placement.js';
import { createPracticeRepository } from './repositories/practice.js';
import { createPlansRepository } from './repositories/plans.js';
import { createGenerationRepository } from './repositories/generation.js';
import { Database } from 'bun:sqlite';
import { WritingReceipts } from '../modules/practice/persistence/writing-receipts.js';
import type { TextbookPracticeRepository, LearnerRepository } from '@lexdistill/learner-core';
import {
  type Result,
  BusinessError,
  type TrackLanguage,
  normalizeTrackLanguage,
  inferLanguageFromSkillId,
  getTodayString,
  getYesterdayString,
  safeJsonParse,
  defaultLanguageProfileSeed,
} from '@lexdistill/shared';
import {
  createDrizzleDb,
  exportDatabaseSnapshot as exportDatabaseSnapshotDomain,
  type DatabaseSnapshotInfo,
} from '@lexdistill/storage-sqlite';
import type {
  LocalDictionaryEntry,
  DictionaryEntryCollection,
} from '../modules/dictionary/persistence/dictionary.js';
import type { ContentRepository } from '../modules/library/ports.js';
import type { LexiconRepository } from '../modules/dictionary/ports.js';
import type { LearningRepository } from '../modules/practice/ports.js';
import type { FlashcardsRepository } from '../modules/flashcards/ports.js';
import { runWithTransaction, runWithSavepointSandbox } from './persistence/savepoints.js';
import { insertMistake } from '../modules/learning-progress/persistence/mistakes.js';
import type { RepoDeps } from './persistence/repo-context.js';

export type { TrackLanguage, LocalDictionaryEntry, DictionaryEntryCollection, RepoDeps };
export {
  normalizeTrackLanguage,
  inferLanguageFromSkillId,
  getTodayString,
  getYesterdayString,
  safeJsonParse,
  defaultLanguageProfileSeed,
};

function repositories(deps: RepoDeps, content: () => ContentRepository, cards: () => NativeCards | undefined, dictionary: () => NativeDictionary | undefined, study: () => DesktopStudy | undefined) {
  const grading = (userId: string) => userId === desktopOwner ? study()?.grading : undefined;
  const legacy = {
    ...createTextbookRepository(deps, userId => userId === desktopOwner ? study()?.printed : undefined),
    ...createVocabularyRepository(deps, dictionary),
    ...createReviewRepository(deps),
    ...createDictionaryRepository(deps, dictionary),
    ...createFlashcardsRepository(deps),
    ...createProgressRepository(deps, () => study()?.previewEvidence),
    ...createCurriculumRepository(deps, () => study()?.curriculum),
    ...createLibraryRepository(deps, content),
    ...createPlacementRepository(deps),
    ...createPracticeRepository(deps, grading),
    ...createPlansRepository(deps),
    ...createGenerationRepository(deps),
    writingReceipts: new WritingReceipts(deps.sqlite, (mistake, language) =>
      insertMistake(deps, mistake, language), grading
    ),
  };
  return { ...legacy, ...cardRoutes(legacy, cards) };
}

export interface DrizzleLearnerRepository extends ReturnType<typeof repositories> {}

/** Owns one connection. Domain factories own their queries and commands. */
export class DrizzleLearnerRepository
  implements
    LearnerRepository,
    ContentRepository,
    LexiconRepository,
    LearningRepository,
    FlashcardsRepository,
    TextbookPracticeRepository
{
  nativeCards?: NativeCards;
  nativeDictionary?: NativeDictionary;
  nativeStudy?: DesktopStudy;
  nativeReview?: NativeReview;
  nativeChapter?: NativeChapter;
  nativeLesson?: NativeLesson;
  nativeTextbooks?: NativeTextbooks;
  nativeCheckpoints?: NativeCheckpoints;
  private readonly sqlite: Database;
  private readonly dbPath: string;
  private readonly deps: RepoDeps;

  constructor(dbOrPath: Database | string = ':memory:') {
    const { db, sqlite } = createDrizzleDb(dbOrPath);
    this.sqlite = sqlite;
    this.dbPath = typeof dbOrPath === 'string' ? dbOrPath : ':memory:';
    this.deps = { db, sqlite, repo: this };
    Object.assign(
      this,
      repositories(this.deps, () => this, () => this.nativeCards, () => this.nativeDictionary, () => this.nativeStudy)
    );
  }

  public studyBridge(userId: string) {
    return userId === desktopOwner ? this.nativeStudy : undefined;
  }

  public getRawDb(): Database {
    return this.sqlite;
  }

  public async exportDatabaseSnapshot(
    targetPath: string
  ): Promise<Result<DatabaseSnapshotInfo, BusinessError>> {
    return exportDatabaseSnapshotDomain(this.deps, {
      sourcePath: this.dbPath,
      targetPath,
    });
  }

  public async withTransaction<T>(fn: (repo: DrizzleLearnerRepository) => Promise<T>): Promise<T> {
    return runWithTransaction(this.sqlite, () => fn(this));
  }

  public async withSavepointSandbox<T>(fn: (repo: DrizzleLearnerRepository) => Promise<T>): Promise<T> {
    return runWithSavepointSandbox(this.sqlite, () => fn(this));
  }
}
