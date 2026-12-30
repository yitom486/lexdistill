import type { DailyTaskProgress } from '@lexdistill/protocol';
import { AudioLines, ChevronRight, Flame, LayoutTemplate, PanelsTopLeft } from 'lucide-react';
import { Landscape } from '../today-plan/Landscape.js';
import { Button } from '../ui/button.js';
import { Progress } from '../ui/progress.js';
import type { StudyPanel } from './StudyNavigation.js';

export function ReviewBanner({ goal, counts }: { goal: string; counts: string }) {
  return (
    <div className="relative isolate flex min-h-34 flex-col justify-center gap-1 overflow-hidden rounded-2xl bg-[var(--land-sky)] px-6">
      <Landscape />
      <div className="absolute inset-0 bg-linear-to-r from-[var(--land-sky)] from-25% to-transparent to-70%" />
      <div className="relative space-y-1.5">
        <p className="text-sm font-semibold text-selection-ink">{goal}</p>
        <h1 className="text-2xl font-bold tracking-tight">本地复习</h1>
        <p role="status" className="text-sm text-ink-soft tabular-nums">{counts}</p>
      </div>
    </div>
  );
}

export function StudyOverview({ daily, panel, select, templates }: {
  daily: DailyTaskProgress;
  panel: StudyPanel;
  select: (panel: StudyPanel) => void;
  templates: () => void;
}) {
  const goals = [
    ['今日复习', daily.cardsReviewedCount, daily.dailyGoalCards, 'bg-action'],
    ['今日答题', daily.quizzesCount, daily.dailyGoalQuizzes, 'bg-ember'],
  ] as const;
  const tools = [
    ['speech', '本机语音', AudioLines],
    ['templates', '卡片模板', LayoutTemplate],
    ['anki', 'Anki 设置', PanelsTopLeft],
  ] as const;
  return (
    <>
      <section aria-label="今日学习进度" className="space-y-5 rounded-2xl border border-line-hairline bg-surface p-5">
        <div>
          <h2 className="font-semibold">今日进度</h2>
          <p className="mt-1 text-xs text-ink-muted tabular-nums">{daily.activityDate} UTC</p>
        </div>
        {goals.map(([label, count, target, color]) => (
          <div key={label} className="space-y-2">
            <p className="flex justify-between text-sm text-ink-muted">
              {label} <span className="font-semibold text-ink tabular-nums">{count} / {target}</span>
            </p>
            {target > 0 && <Progress aria-label={label} className="h-2 bg-surface-dim"
              value={Math.min(count, target)} max={target} indicatorClassName={color} />}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 border-t border-line-hairline pt-4 text-sm font-medium">
          <Flame className="size-4 text-ember" />连续打卡 {daily.streakDays} 天
          {daily.isGoalCompleted && <span className="text-xs text-accent-ink">今日已打卡</span>}
        </div>
      </section>
      <section className="rounded-2xl border border-line-hairline bg-surface p-3">
        <h2 className="p-2 pb-3 font-semibold">复习工具</h2>
        {tools.map(([id, label, Icon]) => (
          <Button key={id} variant="ghost" className="h-11 w-full justify-start gap-3 px-2 text-sm font-medium aria-[current=page]:bg-selection"
            aria-current={id === panel ? 'page' : undefined} onClick={() => id === 'templates' ? templates() : select(id)}>
            <Icon className="size-4 text-accent-ink" />{label}<ChevronRight className="ml-auto size-4 text-ink-muted" />
          </Button>
        ))}
      </section>
    </>
  );
}
