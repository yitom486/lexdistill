import type { GeneratedQuestion } from '@lexdistill/protocol';
import { parseTextbookAST, type TextbookLesson } from '@lexdistill/document-model';
import { BusinessError, err, normalizeTrackLanguage, ok, type Result } from '@lexdistill/shared';
import type { ContentRepository } from '../ports.js';
import { buildTextbookLessonQuestions as buildTextbookLessonQuestionsCore } from '@lexdistill/learning';

/** 文档访问判定（自有文档或公共课程资产可出题；别人的私档不行）。 */
export function canQuizDocument(
  doc: { userId: string; sourceKind: string } | null | undefined,
  userId: string
): boolean {
  if (!doc) return false;
  return doc.userId === userId || doc.sourceKind === 'curriculum_textbook';
}

/**
 * M7-19 教材出题兼容委托：实现已迁入练习核心包（经 learning 统一入口转出），
 * 访问判定与调用形状不变；路由/测试 import 路径不动，错误链路不变。
 */
export function buildTextbookLessonQuestions(
  lesson: TextbookLesson,
  count: number,
  language: 'ja' | 'en' | 'ko'
): Result<GeneratedQuestion[], BusinessError> {
  return buildTextbookLessonQuestionsCore(lesson, count, language);
}

/** Standalone Gateway uses the same content contract as the desktop host. */
export async function quizQuestions(
  repo: Pick<ContentRepository, 'getDocumentById'>,
  { userId, documentId, chapterId }: Parameters<ContentRepository['quizQuestions']>[0],
  count: number
): ReturnType<ContentRepository['quizQuestions']> {
  const got = await repo.getDocumentById(documentId);
  if (!got.ok) return got;
  const doc = got.value;
  if (!doc || !canQuizDocument(doc, userId)) {
    return err(new BusinessError('E_NOT_FOUND', '未找到指定的教材或文档', 'LEARNER_STATE'));
  }
  if (!doc.astJson) {
    return err(new BusinessError('E_INVALID_INPUT', '该文档没有结构化课文，无法出题', 'VALIDATION'));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(doc.astJson);
  } catch {
    return err(new BusinessError('E_INVALID_INPUT', '该文档课文结构已损坏，无法出题', 'VALIDATION'));
  }
  const parsed = parseTextbookAST(raw);
  if (!parsed.ok) return parsed;
  const lesson = parsed.value.lessons.find(row => row.id === chapterId);
  if (!lesson) return err(new BusinessError('E_NOT_FOUND', '该教材没有这一课', 'LEARNER_STATE'));
  const built = buildTextbookLessonQuestions(lesson, count, normalizeTrackLanguage(doc.language));
  return built.ok ? ok({ bookTitle: parsed.value.title, lessonTitle: lesson.title, questions: built.value }) : built;
}
