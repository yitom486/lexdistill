import { z } from 'zod';
import { BusinessError, err, ok } from '@lexdistill/shared';
import { scheduleFsrsReview } from '@lexdistill/learning';
import type { ToolExecutionContext } from '@lexdistill/tool-core';
import type { ReviewRepository } from '../../infrastructure/repositories/review.js';

const rating = z.enum(['AGAIN', 'HARD', 'GOOD', 'EASY']);
const busy = new WeakMap<ReviewRepository, Set<string>>();

// The HTTP route and MCP use the same scheduler, ownership check and atomic commit.
export async function reviewCard(repo: ReviewRepository, userId: string, cardId: string, value: unknown, expectedDueAt?: string) {
  const parsed = rating.safeParse(value);
  if (!parsed.success) return err(new BusinessError('E_INVALID_INPUT', '请提供有效的复习评分。', 'VALIDATION'));
  const active = busy.get(repo) ?? new Set<string>();
  busy.set(repo, active);
  const key = JSON.stringify([userId, cardId]);
  const stale = () => err(new BusinessError('E_STALE_REVIEW', '卡片已评分或正在处理，请刷新到期卡片。', 'LEARNER_STATE'));
  if (active.has(key)) return stale();
  active.add(key);
  try {
    const card = await repo.getFlashcard(userId, cardId);
    if (!card.ok) return card;
    if (expectedDueAt !== undefined && expectedDueAt !== card.value.fsrs.dueAt) return stale();
    if (repo.nativeReview) {
      if (!expectedDueAt) return stale();
      const saved = await repo.nativeReview({
        userId, cardId, rating: parsed.data, expectedDueAt, expectedReps: card.value.fsrs.reps,
      });
      return saved.ok ? ok({ success: true, cardId, nextFsrs: saved.value }) : saved;
    }
    const scheduled = scheduleFsrsReview({ state: card.value.fsrs, rating: parsed.data, now: new Date() });
    if (!scheduled.ok) return scheduled;
    const nextFsrs = scheduled.value.state;
    const committed = await repo.commitReviewOutcome({
      userId, card: { ...card.value, fsrs: nextFsrs }, rating: parsed.data, scheduled: scheduled.value,
    });
    if (!committed.ok) return committed;
    return ok({ success: true, cardId, nextFsrs });
  } finally {
    active.delete(key);
  }
}

export class FlashcardReviewTool {
  readonly name = 'flashcards.review';
  readonly location = 'SERVER';
  readonly permission = 'WRITE';
  readonly description = '记录用户实际给出的复习评分。expectedDueAt 必须原样取自 flashcards.due 的 dueAt。';
  readonly schema = z.object({ cardId: z.string().min(1), rating, expectedDueAt: z.string().min(1) }).strict();

  constructor(private readonly repo: ReviewRepository) {}

  execute(input: z.infer<typeof this.schema>, context: ToolExecutionContext) {
    return reviewCard(this.repo, context.userId, input.cardId, input.rating, input.expectedDueAt);
  }
}
