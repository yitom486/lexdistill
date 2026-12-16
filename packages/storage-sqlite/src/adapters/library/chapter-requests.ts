import type { PendingChapter } from '@lexdistill/document-model';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { BusinessError, err, generateId, nowIso, ok, translateToBusinessError, type Result } from '@lexdistill/shared';
import type { DrizzleDb } from '../../connection.js';
import { chapterRequests as requests, documents, documentImports as imports } from '../../schema.js';
import { toImportTask, type ImportTask } from '../document/import-tasks.js';
import { seedTocInTx, type SavedTocSkeleton, type SeedTocSkeletonInput } from './toc-skeleton.js';
import { ChapterManifestSchema, getBoundChapter, type TextbookScope } from './textbook-content.js';

type Tx = Parameters<Parameters<DrizzleDb['transaction']>[0]>[0];
export interface TextbookImportPlan extends Omit<SeedTocSkeletonInput, 'forceOverwrite'> {
  filename: string;
  inputVersion: string;
  chapterIds: readonly string[];
}
export interface TextbookCheckpoint {
  task: ImportTask;
  outline: SavedTocSkeleton;
  committed: string[];
}
export interface ChapterAttempt extends TextbookScope {
  taskId: string;
  attemptId: string;
}
type Transition = { state: 'pending'; maxAttempts: number } | { state: 'settled' };

const stale = () => new BusinessError('E_CHAPTER_STALE', '章节请求已失效或已达到重试上限，未再次发送或写入。', 'AGENT_RUNTIME');
const failure = (cause: unknown) => err(cause instanceof BusinessError ? cause :
  translateToBusinessError(cause, { category: 'DATABASE', fallbackMessage: '教材请求记录保存失败，已停止本次处理。' }));

/** A document has one current import. Never replace an unresolved dispatch, even on forced imports. */
export async function openTextbookImport(
  deps: { db: DrizzleDb }, input: TextbookImportPlan,
): Promise<Result<TextbookCheckpoint, BusinessError>> {
  try {
    return ok(deps.db.transaction(tx => {
      const outline = seedTocInTx(tx, { ...input, forceOverwrite: false });
      const byDocument = eq(requests.documentId, input.documentId);
      const previous = tx.select().from(requests).where(byDocument).all();
      const first = previous[0];
      const active = first && tx.select().from(imports).where(and(
        eq(imports.id, first.taskId), eq(imports.userId, input.userId),
        eq(imports.documentId, input.documentId), eq(imports.status, 'processing'),
      )).get();
      if (active && first.inputVersion === input.inputVersion) {
        const ids = new Set(input.chapterIds);
        if (previous.length !== ids.size || previous.some(row =>
          row.taskId !== active.id || row.inputVersion !== input.inputVersion || !ids.has(row.chapterId)
        )) throw stale();
        return { task: toImportTask(active), outline,
          committed: previous.filter(row => row.state === 'committed' && row.attemptId).map(row => row.chapterId) };
      }
      const now = nowIso();
      if (active) tx.update(imports).set({ status: 'failed', error: '输入已变化，原任务已停止。', updatedAt: now })
        .where(eq(imports.id, active.id)).run();
      const task = tx.insert(imports).values({
        id: generateId('import'), userId: input.userId, documentId: input.documentId,
        filename: input.filename.slice(0, 256), sourceKind: 'pdf', status: 'processing', createdAt: now, updatedAt: now,
      }).returning().get();
      tx.delete(requests).where(byDocument).run();
      for (const chapterId of input.chapterIds) {
        tx.insert(requests).values({ documentId: input.documentId, chapterId, taskId: task.id,
          inputVersion: input.inputVersion, state: 'prepared', updatedAt: now }).run();
      }
      return { task: toImportTask(task), outline, committed: [] };
    }, { behavior: 'immediate' }));
  } catch (cause) { return failure(cause); }
}

function bound(attempt: ChapterAttempt) {
  return and(eq(requests.documentId, attempt.documentId), eq(requests.chapterId, attempt.chapterId),
    eq(requests.taskId, attempt.taskId));
}

export function finishChapterInTx(tx: Tx, attempt: ChapterAttempt, state: 'settled' | 'committed' | 'abandoned') {
  const row = tx.update(requests).set({ state, updatedAt: nowIso() }).where(and(
    bound(attempt), eq(requests.state, 'pending'), eq(requests.attemptId, attempt.attemptId),
  )).returning({ id: requests.taskId }).get();
  if (!row) throw stale();
}

export async function transitionChapterRequest(
  deps: { db: DrizzleDb }, attempt: ChapterAttempt, change: Transition,
): Promise<Result<void, BusinessError>> {
  try {
    deps.db.transaction(tx => {
      getBoundChapter(tx, attempt);
      if (change.state === 'settled') return finishChapterInTx(tx, attempt, change.state);
      const row = tx.update(requests).set({ state: 'pending', attemptId: attempt.attemptId,
        attempts: sql`${requests.attempts} + 1`, updatedAt: nowIso() }).where(and(
        bound(attempt), inArray(requests.state, ['prepared', 'settled']), lt(requests.attempts, change.maxAttempts),
        inArray(requests.taskId, tx.select({ id: imports.id }).from(imports).where(eq(imports.status, 'processing'))),
      )).returning({ id: requests.taskId }).get();
      if (!row) throw stale();
    });
    return ok(undefined);
  } catch (cause) { return failure(cause); }
}

export async function pendingChapterRequests(
  deps: { db: DrizzleDb }, userId: string, documentId: string,
): Promise<Result<PendingChapter[], BusinessError>> {
  try {
    return ok(deps.db.transaction(tx => {
      const doc = tx.select({ chapters: documents.chaptersJson }).from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId))).get();
      if (!doc) throw new BusinessError('E_NOT_FOUND', '未找到当前用户的教材', 'LEARNER_STATE');
      const chapters = ChapterManifestSchema.parse(JSON.parse(doc.chapters ?? '[]'));
      return tx.select().from(requests).where(and(eq(requests.documentId, documentId), eq(requests.state, 'pending')))
        .all().map(({ chapterId, attemptId, taskId, updatedAt }) => {
          const chapter = chapters.find(item => item.id === chapterId);
          if (!chapter || !attemptId) throw stale();
          return { chapterId, taskId, attemptId, updatedAt, title: chapter.title };
        });
    }));
  } catch (cause) { return failure(cause); }
}

/** Explicitly discard a single unknown result. This never dispatches or claims provider cancellation. */
export async function abandonChapterRequest(
  deps: { db: DrizzleDb }, attempt: ChapterAttempt,
): Promise<Result<void, BusinessError>> {
  try {
    deps.db.transaction(tx => {
      getBoundChapter(tx, attempt);
      finishChapterInTx(tx, attempt, 'abandoned');
      tx.update(imports).set({ status: 'failed', updatedAt: nowIso(), error: '已放弃未决结果，外部执行和计费状态未知。' })
        .where(and(eq(imports.id, attempt.taskId), eq(imports.userId, attempt.userId))).run();
    });
    return ok(undefined);
  } catch (cause) { return failure(cause); }
}
