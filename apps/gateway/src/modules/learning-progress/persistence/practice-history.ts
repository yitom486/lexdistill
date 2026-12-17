import { evidenceHash } from './evidence-hash.js';
import { assessmentRecords } from '../assessment/assessment-events.js';
import { and, eq, sql } from 'drizzle-orm';
import { groupPracticeV1 } from '@lexdistill/learning-algorithms';
import {
  ExamReceiptSchema, PracticeEntrySchema, PracticeHistorySchema, ReadingReceiptSchema, ReadingReviewSchema,
  type PracticeEntry, type TargetLanguageCode,
} from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { documents, examAttempts, readablePassages, readingAttempts } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';

function invalid(): never {
  throw new BusinessError('E_EVIDENCE_INVALID', '部分练习回执无法核验，未生成统计。', 'DATABASE');
}

const prefix = (language: TargetLanguageCode) => language === 'ja' ? 'jp' : language;

function readingRecords(deps: RepoDeps, userId: string, lang: TargetLanguageCode): PracticeEntry[] {
  const rows = deps.db.select({ row: readingAttempts }).from(readingAttempts)
    .innerJoin(documents, eq(readingAttempts.setId, documents.id))
    .where(and(eq(readingAttempts.userId, userId), readablePassages(userId), sql`lower(${documents.language}) = ${lang}`)).all();
  const entries: PracticeEntry[] = [];
  for (const { row } of rows) {
    const receipt = ReadingReceiptSchema.parse(JSON.parse(row.receiptJson));
    if (receipt.setId !== row.setId || receipt.round !== row.round) invalid();
    const identity = [userId, lang, row.setId, row.round];
    entries.push({
      ref: evidenceHash('reading', ...identity), source: 'reading', day: receipt.day, round: row.round,
      skillId: prefix(lang) + '.reading.comprehension', total: receipt.answers.length, correct: receipt.score,
      grading: 'key', assistance: 'unknown', seen: row.round === 1 ? 'first-recorded' : 'repeat',
    });
    if (!row.reviewJson) continue;
    const review = ReadingReviewSchema.parse(JSON.parse(row.reviewJson));
    if (review.setId !== row.setId || review.round !== row.round || review.day !== receipt.day ||
        review.selected !== receipt.answers[review.index]) invalid();
    if (!review.result) continue;
    if (review.result.day <= review.day || review.result.correct !== (review.question.correctAnswer === review.result.answer)) invalid();
    // 旧复测可能复用同一段题干，不能根据每轮新 id 推断为新材料。
    entries.push({
      ref: evidenceHash('review', ...identity), source: 'review', day: review.result.day, round: row.round,
      skillId: prefix(lang) + '.reading.evidence', total: 1, correct: Number(review.result.correct),
      grading: 'key', assistance: 'unknown', seen: 'unknown',
    });
  }
  return entries;
}

function examRecords(deps: RepoDeps, userId: string, lang: TargetLanguageCode): PracticeEntry[] {
  if (lang === 'ko') return [];
  const goal = lang === 'en' ? 'IELTS' : 'JLPT_N2';
  const rows = deps.db.select().from(examAttempts)
    .where(and(eq(examAttempts.userId, userId), eq(examAttempts.goal, goal))).all();
  return rows.map(row => {
    const { item, result, round, answeredAt } = ExamReceiptSchema.parse(JSON.parse(row.receiptJson));
    if (row.itemId !== item.id || item.goal !== goal || row.round !== round) invalid();
    return {
      ref: evidenceHash('exam', userId, goal, item.id, round), source: 'exam', day: answeredAt.slice(0, 10), round,
      skillId: item.id === 'ielts-reading-park-v1' ? 'en.reading.contradiction_vs_missing' : `${prefix(lang)}.${item.skill}.${item.id}`,
      seen: round === 1 ? 'first-recorded' : 'repeat', assistance: 'unknown',
      grading: result.type === 'key' ? 'key' : 'self', correct: result.type === 'key' ? Number(result.correct) : null, total: 1,
    };
  });
}

interface QuizRow {
  id: string; question: string; skill: string; day: string; correct: number; answerType: string | null;
  submission: string | null; bankQuestion: string | null; bankCorrect: number | null; bankStatus: string | null; model: string | null;
}

function quizRecords({ sqlite }: RepoDeps, userId: string, language: TargetLanguageCode): PracticeEntry[] {
  // 同一提交的 bank_submissions 只为 quiz_attempts 补充判分来源，不增加一次作答。
  const rows = sqlite.query<QuizRow, [string, string]>(`
    SELECT a.id, a.question_id AS question, a.tested_skill_id AS skill, substr(a.created_at,1,10) AS day,
      a.is_correct AS correct, b.answer_type AS answerType, b.question_id AS bankQuestion,
      b.submission_id AS submission, b.is_correct AS bankCorrect, b.status AS bankStatus, b.model
    FROM quiz_attempts a LEFT JOIN bank_submissions b ON b.attempt_id=a.id AND b.user_id=a.user_id
    WHERE a.user_id=? AND a.language=? ORDER BY a.created_at ASC, a.rowid ASC
  `).all(userId, language);
  const encountered = new Set<string>();
  return rows.map(row => {
    const generated = row.bankStatus !== null;
    if (generated && (row.bankStatus !== 'GRADED' || row.bankQuestion !== row.question || row.correct !== row.bankCorrect)) invalid();
    if (row.correct !== 0 && row.correct !== 1) invalid();
    const key = JSON.stringify([generated, row.question]);
    const repeated = encountered.has(key);
    encountered.add(key);
    const objective = row.answerType === 'MULTIPLE_CHOICE' || row.answerType === 'FILL_BLANK' || row.answerType === 'REORDER';
    return {
      ref: row.submission ? evidenceHash('submission', userId, language, row.submission) : evidenceHash('quiz', userId, language, row.id),
      source: generated ? 'generated' : 'quiz', day: row.day,
      skillId: row.skill.startsWith(prefix(language) + '.') ? row.skill : prefix(language) + '.unmapped',
      seen: repeated ? 'repeat' : 'first-recorded', round: null, assistance: 'unknown',
      grading: objective ? 'key' : row.model ? 'model' : 'unknown', correct: row.correct, total: 1,
    };
  });
}

function writingRecords({ repo }: RepoDeps, userId: string, language: TargetLanguageCode) {
  return repo.writingReceipts.forHistory(userId, language).map(({ requestId, ...grade }) => ({
    ...grade, ref: evidenceHash('writing', userId, language, requestId), source: 'writing',
    round: null, seen: 'unknown', assistance: 'unknown', grading: 'model', correct: null, total: 1,
  }));
}

function pendingRecords({ sqlite }: RepoDeps, userId: string, language: TargetLanguageCode): PracticeEntry[] {
  const rows = sqlite.query<{ id: string; status: string; day: string; skill: string }, [string, string]>(`
    SELECT b.submission_id AS id, b.status, substr(b.created_at,1,10) AS day,
      json_extract(q.skill_ids_json, '$[0]') AS skill
    FROM bank_submissions b JOIN bank_questions q ON q.id=b.question_id AND q.user_id=b.user_id
    JOIN bank_papers p ON p.id=b.paper_id AND p.task_id=b.task_id AND p.user_id=b.user_id
    JOIN bank_paper_items i ON i.paper_id=p.id AND i.question_id=q.id
    WHERE b.user_id=? AND q.language=? AND b.status IN ('SUBMITTED','GRADING_FAILED')
  `).all(userId, language);
  return rows.map(row => ({
    ref: evidenceHash('submission', userId, language, row.id), source: 'generated', day: row.day, round: null,
    skillId: row.skill.startsWith(prefix(language) + '.') ? row.skill : prefix(language) + '.unmapped',
    seen: 'unknown', assistance: 'unknown', grading: row.status === 'SUBMITTED' ? 'ungraded' : 'grading-failed',
    correct: null, total: 1,
  }));
}

export function practiceHistory(deps: RepoDeps, userId: string, language: TargetLanguageCode, limit = 30, offset = 0) {
  try {
    return deps.sqlite.transaction(() => {
      const entries = [...readingRecords(deps, userId, language), ...examRecords(deps, userId, language),
        ...quizRecords(deps, userId, language), ...pendingRecords(deps, userId, language),
        ...writingRecords(deps, userId, language), ...assessmentRecords(deps, { userId, language })].map(row => PracticeEntrySchema.parse(row));
      entries.sort((a, b) => a.day === b.day ? (a.ref < b.ref ? -1 : a.ref === b.ref ? 0 : 1) : a.day > b.day ? -1 : 1);
      return PracticeHistorySchema.parse({
        userId, language, algorithmId: 'practice-history', algorithmVersion: '1.6.0',
        inputVersion: evidenceHash(userId, language, entries), observations: entries.length,
        groups: groupPracticeV1(entries), entries: entries.slice(offset, offset + limit),
      });
    })();
  } catch (cause) {
    if (cause instanceof BusinessError) throw cause;
    invalid();
  }
}
