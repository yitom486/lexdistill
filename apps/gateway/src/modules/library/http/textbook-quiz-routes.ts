import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { BusinessError, isOk } from '@lexdistill/shared';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import type { RouteDeps } from '../../../composition/gateway-deps.js';

type Dependencies = RouteDeps<'quizQuestions' | 'collectPracticeQuestions'>;

/**
 * 教材本课真出题：POST /api/textbook-quiz/:userId { documentId, lessonId, count? }。
 * 只消费本课 AST 已有语料（自带习题 → 生词选中释义 → 对话选译文），不调 LLM、不臆造；
 * 题目同步收进练习队列（转卡防线不变），同时返回给前端即时开练。
 * 无语料（未抽生词/课文不足）如实报错并指路「AI 抽生词」，不断链伪造。
 */
export function createTextbookQuizRoutes(deps: Dependencies) {
  return new Hono().post(
    '/api/textbook-quiz/:userId',
    validator('json', (value) => value as Record<string, unknown>),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const body = c.req.valid('json');
        const documentId = typeof body.documentId === 'string' ? body.documentId : '';
        const lessonId = typeof body.lessonId === 'string' ? body.lessonId : '';
        const count =
          typeof body.count === 'number' && Number.isFinite(body.count)
            ? Math.min(20, Math.max(1, Math.floor(body.count)))
            : 5;
        if (!documentId || !lessonId) {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '请指定教材与课次', 'VALIDATION')
          );
        }
        const built = await deps.repo.quizQuestions({ userId, documentId, chapterId: lessonId }, count);
        if (!built.ok) return formatBusinessErrorResponse(c, built.error);
        const { questions, bookTitle, lessonTitle } = built.value;
        const collected = await deps.repo.collectPracticeQuestions({
          userId,
          title: `《${bookTitle}》${lessonTitle}专属测评`,
          intent: 'GENERATE_QUIZ',
          questions,
          sourceRef: `${documentId}/${lessonId}`,
        });
        if (!isOk(collected)) return formatBusinessErrorResponse(c, collected.error);
        return c.json({
          questions,
          collectionId: collected.value.collection.id,
          bookTitle,
          lessonTitle,
        });
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'textbookLessonQuiz');
      }
    }
  );
}
