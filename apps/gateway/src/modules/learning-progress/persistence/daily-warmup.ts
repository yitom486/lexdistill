import { and, eq } from 'drizzle-orm';
import { type DailyWarmup, type LearnerProfile, type WarmupCommand } from '@lexdistill/protocol';
import { BusinessError, err, ok, translateToBusinessError, type Result } from '@lexdistill/shared';
import { dailyStudyPlans as plans } from '@lexdistill/storage-sqlite';
import type { RepoDeps } from '../../../infrastructure/persistence/repo-context.js';
import { applyWarmup, prepareWarmup, readWarmup, viewWarmup } from '../domain/daily-warmup.js';

function scope(userId: string, planId: string, language: string, date: string) {
  return and(eq(plans.id, planId), eq(plans.userId, userId), eq(plans.language, language), eq(plans.planDate, date));
}
const missing = () => new BusinessError('E_NOT_FOUND', '没有找到该语种的今日计划。', 'LEARNER_STATE');

export function getDailyWarmup(deps: RepoDeps, planId: string, profile: LearnerProfile, date: string, preview = false): DailyWarmup {
  const where = scope(profile.userId, planId, profile.targetLanguage, date);
  if (preview) {
    const row = deps.db.select({ raw: plans.warmupJson }).from(plans).where(where).get();
    return viewWarmup(prepareWarmup(row?.raw ?? null, profile, date));
  }
  return deps.db.transaction(tx => {
    const row = tx.select({ raw: plans.warmupJson }).from(plans).where(where).get();
    if (!row) throw missing();
    const state = prepareWarmup(row.raw, profile, date);
    const raw = JSON.stringify(state);
    if (row.raw !== raw) tx.update(plans).set({ warmupJson: raw }).where(where).run();
    return viewWarmup(state);
  });
}

export function updateDailyWarmup(deps: RepoDeps, userId: string, command: WarmupCommand): Result<DailyWarmup, BusinessError> {
  try {
    const where = scope(userId, command.planId, command.language, command.date);
    return ok(deps.db.transaction(tx => {
      const row = tx.select({ raw: plans.warmupJson }).from(plans).where(where).get();
      if (!row?.raw) throw missing();
      const state = applyWarmup(readWarmup(row.raw, command.language), command);
      tx.update(plans).set({ warmupJson: JSON.stringify(state) }).where(where).run();
      return viewWarmup(state);
    }, { behavior: 'immediate' }));
  } catch (cause) {
    return err(translateToBusinessError(cause, 'updateDailyWarmup'));
  }
}
