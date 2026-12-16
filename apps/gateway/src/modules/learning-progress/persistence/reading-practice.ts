import { planReadingReview } from '../domain/reading-review.js';
import { and, desc, eq } from 'drizzle-orm';
import {
  ReadingReviewSchema, type ReadingReview, type SubmitReadingReview,
  ReadingQuestionSchema, ReadingReceiptSchema, SubmitReadingPracticeSchema,
  type ReadingReceipt, type SubmitReadingPractice,
} from '@lexdistill/protocol';
import {
  BusinessError, err, getTodayString, normalizeTrackLanguage, nowIso, ok, translateToBusinessError, type Result,
} from '@lexdistill/shared';
import { readablePassages, documents, readingAttempts, skillMetrics } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { writeActivity } from './activity-plan.js';
import { writeSkillMetric } from './profile.js';

const invalid = () => new BusinessError('E_READING_STALE', '篇目、答案或轮次不匹配，请重新读取。', 'VALIDATION');

export async function recordReadingPractice(
  deps: RepoDeps, userId: string, input: SubmitReadingPractice
): Promise<Result<ReadingReceipt, BusinessError>> {
  try {
    if (!SubmitReadingPracticeSchema.safeParse(input).success) throw invalid();
    const where = and(readablePassages(userId), eq(documents.id, input.setId));
    const set = deps.db.select({ id: documents.id, ast: documents.astJson, language: documents.language })
      .from(documents).where(where).get();
    if (!set?.ast || !['ja', 'ko', 'en'].includes(set.language.toLowerCase())) throw invalid();
    const questions = ReadingQuestionSchema.array().parse(JSON.parse(set.ast).questions);
    if (input.answers.length !== questions.length) throw invalid();
    let score = 0;
    for (const [index, question] of questions.entries()) {
      const keys = new Set(question.options.map(option => option.key));
      const answer = input.answers[index]!;
      if (keys.size !== question.options.length || !keys.has(answer) || !keys.has(question.correctAnswer)) throw invalid();
      if (question.correctAnswer === answer) score++;
    }
    const language = normalizeTrackLanguage(set.language.toLowerCase());
    const active = await deps.repo.getLearnerProfile(userId);
    if (!active.ok) return active;
    const profile = await deps.repo.getLearnerProfile(userId, language);
    if (!profile.ok) return profile;
    return ok(deps.sqlite.transaction(() => {
      const doc = deps.db.select({ ast: documents.astJson, language: documents.language })
        .from(documents).where(where).get();
      if (doc?.ast !== set.ast || doc.language !== set.language) throw invalid();
      const latest = deps.db.select().from(readingAttempts).where(and(
        eq(readingAttempts.userId, userId), eq(readingAttempts.setId, set.id)
      )).orderBy(desc(readingAttempts.round)).get();
      if (latest?.round === input.round) {
        const stored = ReadingReceiptSchema.parse(JSON.parse(latest.receiptJson));
        if (JSON.stringify(stored.answers) !== JSON.stringify(input.answers)) throw invalid();
        return stored;
      }
      if (input.round !== (latest?.round ?? 0) + 1) throw invalid();
      const skillId =
        language === 'ja'
          ? 'jp.reading.comprehension'
          : language === 'ko'
            ? 'ko.reading.comprehension'
            : 'en.reading.comprehension';
      const skillName =
        language === 'ja'
          ? '日语长文阅读与理解'
          : language === 'ko'
            ? '韩语阅读理解（扩展预留）'
            : '英语篇章精读与理解';

      const existingRows = deps.db
        .select()
        .from(skillMetrics)
        .where(and(eq(skillMetrics.userId, userId), eq(skillMetrics.skillId, skillId)))
        .limit(1).all();

      let totalAttempts = input.answers.length;
      let correctAttempts = score;
      const isGoodScore = score >= Math.ceil(input.answers.length * 0.6);
      let consecutiveErrors = isGoodScore ? 0 : 1;

      if (existingRows.length > 0) {
        const row = existingRows[0]!;
        totalAttempts = row.totalAttempts + input.answers.length;
        correctAttempts = row.correctAttempts + score;
        consecutiveErrors = isGoodScore ? 0 : row.consecutiveErrors + 1;
      }

      const proficiency = Math.min(
        1.0,
        Math.max(0.05, Number((correctAttempts / totalAttempts).toFixed(2)))
      );

      const status =
        consecutiveErrors >= 2
          ? 'WEAKNESS'
          : proficiency >= 0.85 && totalAttempts >= 6
          ? 'STRENGTH'
          : 'NORMAL';

      writeSkillMetric(deps, userId, {
        id: skillId,
        dimension: 'READING',
        name: skillName,
        proficiency,
        totalAttempts,
        correctAttempts,
        consecutiveErrors,
        status,
        lastPracticedAt: nowIso(),
      });
      const day = getTodayString();
      const receipt = ReadingReceiptSchema.parse({ ...input, day, score, proficiency });
      const review = language === 'ja' ? planReadingReview(input, questions, day) : undefined;
      deps.db.insert(readingAttempts).values({
        userId, setId: set.id, round: input.round, receiptJson: JSON.stringify(receipt),
        reviewJson: review ? JSON.stringify(review) : null,
      }).run();
      writeActivity(deps, userId, { quizzes: input.answers.length, reading: 1 }, profile.value,
        normalizeTrackLanguage(active.value.targetLanguage), language, day);
      return receipt;
    }).immediate());
  } catch (error) {
    return err(translateToBusinessError(error, 'recordReadingPractice'));
  }
}

export function recordReadingReview(
  deps: RepoDeps, userId: string, input: SubmitReadingReview
): Result<ReadingReview, BusinessError> {
  try {
    const where = and(eq(readingAttempts.userId, userId), eq(readingAttempts.setId, input.setId),
      eq(readingAttempts.round, input.round));
    return ok(deps.sqlite.transaction(() => {
      const row = deps.db.select().from(readingAttempts).where(where).get();
      if (!row?.reviewJson) throw invalid();
      const review = ReadingReviewSchema.parse(JSON.parse(row.reviewJson));
      const day = getTodayString();
      if (review.day >= day || !review.question.options.some(o => o.key === input.answer)) throw invalid();
      if (review.result) {
        if (review.result.answer !== input.answer) throw invalid();
        return review;
      }
      const result = { day, answer: input.answer, correct: input.answer === review.question.correctAnswer };
      const updated = { ...review, result };
      deps.db.update(readingAttempts).set({ reviewJson: JSON.stringify(updated) }).where(where).run();
      return updated;
    }).immediate());
  } catch (error) {
    return err(translateToBusinessError(error, 'recordReadingReview'));
  }
}
