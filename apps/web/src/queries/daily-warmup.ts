import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DailyWarmupSchema, type WarmupCommand } from '@lexdistill/protocol';
import type { DailyStudyPlan } from '@lexdistill/learner-core';
import { usesLocalReview } from '../platform/local-review.js';
import { localWarmup } from '../platform/planning.js';
import { QUERY_KEYS } from './query-keys.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { readGatewayUserMessage } from '../lib/gateway-error.js';

export function useWarmupAction(plan: DailyStudyPlan) {
  const client = useQueryClient();
  const local = usesLocalReview(plan.userId);
  const queryKey = [...QUERY_KEYS.DAILY_PLAN, plan.userId, 'today', plan.language];
  return useMutation({
    ...(local ? { networkMode: 'always' as const } : {}),
    retry: false,
    mutationFn: async (action: WarmupCommand['action']) => {
      if (!plan.warmup) throw new Error('请刷新今日计划。');
      const body: WarmupCommand = { planId: plan.id, date: plan.planDate, language: plan.language,
        revision: plan.warmup.revision, action };
      if (local) return localWarmup(body, plan.warmup);
      const response = await fetch(`${GATEWAY_BASE_URL}/api/learning/plan/${encodeURIComponent(plan.userId)}/warmup`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(readGatewayUserMessage(payload, '保存失败，请刷新后重试。'));
      const result = DailyWarmupSchema.safeParse(payload);
      if (!result.success || result.data.revision !== body.revision + 1) throw new Error('练习回执不完整，请刷新核对。');
      return result.data;
    },
    onSuccess: async warmup => {
      await client.cancelQueries({ queryKey });
      client.setQueryData<DailyStudyPlan>(queryKey, current =>
        current?.id === plan.id && current.planDate === plan.planDate && (current.warmup?.revision ?? -1) < warmup.revision ? { ...current, warmup } : current);
    },
    onError: () => client.invalidateQueries({ queryKey }),
  });
}
