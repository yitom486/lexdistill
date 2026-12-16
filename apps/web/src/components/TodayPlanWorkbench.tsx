import { motion } from 'framer-motion';
import { toast } from 'sonner';
import type { DailyPlanStep } from '@lexdistill/learner-core';
import { PlanStep } from './today-plan/PlanStep.js';
import { NumberTicker } from './magicui/index.js';
import { CourseRouteBanner } from './CourseRouteBanner.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { ExamPracticeCard } from './exam/ExamPracticeCard.js';
import { DailyWarmupCard } from './today-plan/DailyWarmupCard.js';
import { PlanSyncNote } from './today-plan/PlanSyncNote.js';
import { Button } from './ui/button.js';
import { Progress } from './ui/progress.js';
import { sound } from '../utils/audio.js';
import { useLearningShell } from '../hooks/useLearningShell.js';
import { useStudySessionStore } from '../stores/useStudySessionStore.js';
import { useCompletePlanStepMutation, useDailyPlanQuery } from '../queries/profile-plan-analysis.js';

export function TodayPlanWorkbench() {
  const shell = useLearningShell();
  const profile = useUserProfileStore(state => state.profile);
  const { data: plan, isLoading, isError, isFetching, refetch } = useDailyPlanQuery();
  const completeStep = useCompletePlanStepMutation();
  const startPlanStep = useStudySessionStore((s) => s.startPlanStep);

  const startStep = (step: DailyPlanStep) => {
    sound.playClick();
    startPlanStep(step);
  };

  const markDone = (step: DailyPlanStep) => {
    sound.playClick();
    completeStep.mutate(
      {
        stepId: step.id,
        ...(plan?.planDate ? { date: plan.planDate } : {}),
      },
      {
        onSuccess: () => toast.success(`已勾选「${step.title}」`),
        onError: (error) =>
          toast.error(error instanceof Error ? error.message : '暂时无法标记完成'),
      }
    );
  };

  const hasPlan = plan !== null && plan !== undefined;
  // 状态矩阵（只读 query 状态，不自建 loading 机，不改缓存/重试策略）：
  // 首读中 / 无数据失败 / 成功为空 / 后台刷新中 / 刷新失败但有缓存
  const firstLoading = isLoading && !hasPlan;
  const fatalError = isError && !hasPlan;
  const emptyPlan = (plan?.totalCount ?? -1) === 0 || (plan?.steps.length ?? -1) === 0;
  const stale = isError && hasPlan;
  const refreshing = isFetching && hasPlan && !isError;

  const completed = plan?.completedCount ?? 0;
  const total = plan?.totalCount ?? 0;
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
  const nextStep = plan?.steps.find((step) => !step.done);

  const otherSteps = plan?.steps.filter(step => step !== nextStep) ?? [];
  const actions = { onStart: startStep, onMark: markDone, pending: completeStep.isPending };

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-5xl space-y-5">
      <header className="surface-card space-y-5 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="text-xl font-semibold text-ink">今日学习</h1>
            <span className="text-sm text-ink-ghost">{shell.trackName} {plan?.planDate}</span>
          </div>
          {hasPlan && !emptyPlan ? (
            <div className="flex min-w-44 flex-col gap-2 text-xs text-ink-mute">
              <div className="flex justify-between gap-4">
                <span><NumberTicker value={completed} /> / {total} 步已达成</span>
                <span>{percent}%</span>
              </div>
              <Progress aria-label="今日学习计划完成进度" value={percent} />
            </div>
          ) : (
            <span className="text-sm text-ink-ghost">{emptyPlan ? '今日暂无安排' : '计划暂未读取'}</span>
          )}
        </div>
        <PlanSyncNote refreshing={refreshing} stale={stale} onRetry={() => void refetch()} />
        {nextStep && <PlanStep primary step={nextStep} {...actions} />}
        {total > 0 && completed === total && !nextStep && <p role="status">今天的计划已完成。</p>}
        {firstLoading && <p role="status">正在生成今日计划…</p>}
        {fatalError && (
          <div role="alert" className="text-sm text-ink-rose-800-rose-200">
            暂时无法读取今日计划。
            <Button variant="outline" size="sm" className="ml-2" onClick={() => void refetch()}>重试</Button>
          </div>
        )}
      </header>
      {plan?.warmup && <DailyWarmupCard key={plan.id} plan={plan} />}
      {otherSteps.length > 0 && (
        <section className="surface-card rounded-2xl px-5 pt-4 sm:px-6">
          <h2 className="mb-3 font-semibold text-ink">{nextStep ? '其他任务' : '今日任务'}</h2>
          <ol>
            {otherSteps.map(step => <li key={step.id}><PlanStep step={step} {...actions} /></li>)}
          </ol>
        </section>
      )}
      <CourseRouteBanner featuredUnitId={nextStep?.courseUnitId} className="surface-card rounded-2xl p-5 sm:p-6" />
      <ExamPracticeCard userId={profile.userId} goal={profile.studyGoal} />
    </motion.div>
  );
}
