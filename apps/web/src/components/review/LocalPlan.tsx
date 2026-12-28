import { LEVEL_LABELS } from '@lexdistill/learner-core';
import type { LearnerProfile } from '@lexdistill/protocol';
import { DailyWarmupCard } from '../today-plan/DailyWarmupCard.js';
import { useCompletePlanStepMutation, useCourseRouteQuery, useDailyPlanQuery, useLevelInfoQuery } from '../../queries/profile-plan-analysis.js';
import { Button } from '../ui/button.js';
import { Badge } from '../ui/badge.js';

export function LocalPlan({ profile }: { profile: LearnerProfile }) {
  const { userId, targetLanguage: language } = profile;
  const plan = useDailyPlanQuery(userId, undefined, language);
  const complete = useCompletePlanStepMutation(userId, language);
  const route = useCourseRouteQuery(userId, language);
  const level = useLevelInfoQuery(userId, language);
  const queries = [plan, route, level];
  const busy = queries.some(q => q.isFetching);
  const error = queries.find(q => q.isError)?.error;
  const retry = () => {
    for (const query of queries) void query.refetch();
  };
  if (error || !plan.data || !route.data || !level.data) {
    if (!error && busy) return <p role="status">正在读取学习计划…</p>;
    return <div role="alert" className="flex items-center gap-2 text-sm">
      {error?.message ?? '暂时无法读取学习计划。'}
      <Button variant="outline" size="sm" onClick={retry} disabled={busy}>重新读取</Button>
    </div>;
  }
  const { id: planId, planDate: date } = plan.data;
  const { units, nextUpId } = route.data;
  const next = units.find(row => row.unit.id === nextUpId);
  const reviews = units.filter(row => row.needsReview);
  return <section aria-label="今日计划" className="space-y-4 rounded-2xl border border-line px-5 py-4 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="font-semibold">今日计划</h2>
      <Badge variant="secondary">{plan.data.completedCount} / {plan.data.totalCount} 项完成</Badge>
      <span className="text-ink-muted">{plan.data.planDate} UTC</span>
      <Button className="ml-auto" variant="outline" size="sm" disabled={busy} onClick={retry}>刷新计划</Button>
    </div>
    <ol className="divide-y divide-line">
      {plan.data.steps.map(step => <li key={step.id} className="flex justify-between gap-4 py-2">
        <div><p className="font-medium">{step.title}</p><p className="text-xs text-ink-muted">{step.summary}</p></div>
        <div className="flex shrink-0 flex-col items-end gap-1 tabular-nums">
          <span>{step.done ? '已完成' : step.progressText ?? `${step.currentCount} / ${step.targetCount ?? 1}`}</span>
          {!step.done && !step.courseUnitId && (
            <Button size="sm" variant="ghost" disabled={busy || complete.isPending}
              aria-label={`记录已完成活动 · ${step.title}`}
              onClick={() => complete.mutate({ planId, date, stepId: step.id })}>记录已完成活动</Button>
          )}
        </div>
      </li>)}
    </ol>
    {complete.isError && <p role="alert">{complete.error.message}</p>}
    <DailyWarmupCard key={planId} plan={plan.data} localProfile={profile} />
    <div className="space-y-1 border-t border-line pt-3">
      <h3 className="font-semibold">课程路线 · 已掌握 {units.filter(u => u.status === 'mastered').length} / {units.length} 单元</h3>
      {next && <p>下一单元 · {next.unit.title}（{next.progress}）</p>}
      {reviews.length > 0 && <p>建议复习 · {reviews.map(u => u.unit.title).join('、')}</p>}
      <p className="text-ink-muted">{LEVEL_LABELS[level.data.level]} · {level.data.hint}</p>
    </div>
  </section>;
}
