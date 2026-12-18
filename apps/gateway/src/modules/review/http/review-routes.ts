import type { ReviewRepository } from '../../../infrastructure/repositories/review.js';
import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { isOk, BusinessError } from '@lexdistill/shared';
import { scheduleFsrsReview } from '@lexdistill/learning';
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
  // 3a. 卡片复习评分：Gateway 为唯一 FSRS 计算与持久化者，前端只传 rating
  .post(
    '/api/cards/:userId/:cardId/review',
    validator('json', (value) => value as { rating?: unknown }),
    async (c) => {
      try {
        const userId = c.req.param('userId');
        const cardId = c.req.param('cardId');
        const { rating } = c.req.valid('json');
        if (rating !== 'AGAIN' && rating !== 'HARD' && rating !== 'GOOD' && rating !== 'EASY') {
          return formatBusinessErrorResponse(
            c,
            new BusinessError('E_INVALID_INPUT', '请提供有效的复习评分。', 'VALIDATION'),
            'reviewCard'
          );
        }
        const cardRes = await deps.repo.getFlashcard(userId, cardId);
        if (!isOk(cardRes)) return formatBusinessErrorResponse(c, cardRes.error, 'reviewCard');
        const targetCard = cardRes.value;
        const now = new Date();
        const scheduledRes = scheduleFsrsReview({ state: targetCard.fsrs, rating, now });
        if (!isOk(scheduledRes)) {
          return formatBusinessErrorResponse(c, scheduledRes.error, 'reviewCard');
        }
        const nextFsrs = scheduledRes.value.state;
        const commitRes = await deps.repo.commitReviewOutcome({
          userId,
          card: { ...targetCard, fsrs: nextFsrs },
          rating,
          scheduled: scheduledRes.value,
        });
        if (!isOk(commitRes)) return formatBusinessErrorResponse(c, commitRes.error, 'reviewCard');
        return c.json({
          success: true,
          cardId,
          nextFsrs,
        });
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
