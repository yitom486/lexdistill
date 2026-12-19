import type { ReviewRepository } from '../../../infrastructure/repositories/review.js';
import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { isOk, BusinessError } from '@lexdistill/shared';
import { reviewCard } from '../public.js';
import { FlashcardSchema } from '@lexdistill/protocol';
import { formatBusinessErrorResponse } from '../../../errors/http-error-handler.js';
import type { GatewayDeps } from '../../../composition/gateway-deps.js';

// 创建和编辑卡片只能提交内容，复习状态由服务端独立维护。
const CardContentSchema = FlashcardSchema.omit({ fsrs: true });

export function createReviewRoutes(deps: GatewayDeps<ReviewRepository>) {
  return new Hono()
  // 3. FSRS 闪卡存取
  .get('/api/cards/:userId', async (c) => {
    const userId = c.req.param('userId');
    const lang = c.req.query('lang');
    const res = await deps.repo.getDueCards(userId, undefined, lang ? { language: lang } : undefined);
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error);
  })
  .post(
    '/api/cards/:userId',
    validator('json', (value) => value as Record<string, unknown> | Record<string, unknown>[]),
    async (c) => {
      try {
        const body = c.req.valid('json');
        const cardsToSave = Array.isArray(body) ? body : [body];
        for (const card of cardsToSave) {
          const parsed = CardContentSchema.safeParse(card);
          if (!parsed.success) {
            return formatBusinessErrorResponse(
              c,
              new BusinessError('E_INVALID_INPUT', '闪卡数据格式不正确，请检查后重试。', 'VALIDATION'),
              'saveCards'
            );
          }
          if (parsed.data.userId !== c.req.param('userId')) return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '卡片不属于当前用户', 'VALIDATION'));
          const saved = await deps.repo.saveCard(parsed.data);
          if (!saved.ok) return formatBusinessErrorResponse(c, saved.error, 'saveCards');
        }
        return c.json({ success: true, count: cardsToSave.length });
      } catch (e) {
        return formatBusinessErrorResponse(c, e, 'saveCards');
      }
    }
  )
  // 3a. 卡片复习评分：HTTP 和 MCP 共用评分入口，前端传原到期时间用于并发校验
  .post(
    '/api/cards/:userId/:cardId/review',
    validator('json', (value) => value as { rating?: unknown; expectedDueAt?: unknown }),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const cardId = c.req.param('cardId');
        const { rating, expectedDueAt } = c.req.valid('json');
        if (expectedDueAt !== undefined && (typeof expectedDueAt !== 'string' || !expectedDueAt)) {
          return formatBusinessErrorResponse(c, new BusinessError('E_INVALID_INPUT', '卡片到期时间无效。', 'VALIDATION'));
        }
        const result = await reviewCard(deps.repo, userId, cardId, rating, expectedDueAt);
        if (!result.ok) return formatBusinessErrorResponse(c, result.error, 'reviewCard');
        return c.json(result.value);
      } catch (e: unknown) {
        return formatBusinessErrorResponse(c, e, 'reviewCard');
      }
    }
  )
  // 3b. 标记讲透（M2 学习门；幂等，卡不存在报 NOT_FOUND）。
  .post('/api/cards/:userId/:cardId/studied', async (c) => {
    const res = await deps.repo.markCardStudied(c.req.param('userId'), c.req.param('cardId'));
    if (isOk(res)) return c.json(res.value);
    return formatBusinessErrorResponse(c, res.error, 'markCardStudied');
  })
;
}
