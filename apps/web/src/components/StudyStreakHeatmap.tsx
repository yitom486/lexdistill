import { useState } from 'react';
import type { LearnerProfile } from '@lexdistill/protocol';
import { CalendarDays } from 'lucide-react';
import { Button } from './ui/button.js';
import { cn } from '../lib/utils.js';
import { useUserProfileStore } from '../stores/useUserProfileStore.js';
import { useActivityHistoryQuery, useManualActivity } from '../queries/activity-history.js';
import { StreakDayDetail } from './learner-dashboard/StreakDayDetail.js';
import { activityCalendar, HISTORY_DAYS } from './learner-dashboard/activity-calendar.js';

const tones = [
  'bg-surface-dim text-ink-ghost',
  'bg-selection text-selection-ink',
  'bg-action/25 text-ink',
  'bg-action/40 text-ink-deep',
  'bg-action text-on-action',
];

export function StudyStreakHeatmap() {
  const { userId, targetLanguage } = useUserProfileStore(s => s.profile);
  return <History key={JSON.stringify([userId, targetLanguage])} />;
}

function History() {
  const profile = useUserProfileStore(s => s.profile);
  const manual = useManualActivity(profile.userId, profile.targetLanguage);
  return <ActivityHistory profile={profile} manual={manual} />;
}

export function ActivityHistory({ profile, manual }: {
  profile: LearnerProfile;
  manual?: ReturnType<typeof useManualActivity>;
}) {
  const { userId, targetLanguage, streakDays } = profile;
  const setOpenProfile = useUserProfileStore(s => s.setProfileModalOpen);
  const history = useActivityHistoryQuery(HISTORY_DAYS, userId, targetLanguage);
  const [selectedId, select] = useState<string | null>(null);

  if (!history.data) {
    return history.isError ? (
      <div role="alert" className="flex items-center gap-3 rounded-xl border border-line p-4 text-sm">
        学习足迹读取失败，日历暂无数据。
        <Button size="sm" variant="outline" onClick={() => void history.refetch()}>重试</Button>
      </div>
    ) : <p role="status" className="text-sm text-ink-mute">正在读取学习足迹…</p>;
  }
  const { days, activeDays, goals } = activityCalendar(history.data);
  const selected = days.find(day => day.id === selectedId);
  const today = days.at(-1)?.record;
  return (
    <section aria-label="学习历史" className="space-y-4 rounded-2xl border border-line-hairline bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-ink">
          <CalendarDays className="size-5 text-action" aria-hidden />学习历史
        </h2>
        <span className="text-xs text-ink-mute">最近 28 天 · 按 UTC 学习日统计</span>
      </div>
      {history.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        足迹可能不是最新。<Button variant="outline" size="sm" onClick={() => void history.refetch()}>刷新记录</Button>
      </div>}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm tabular-nums text-ink">
        <span>学习 {activeDays} 天</span><span>达标 {goals} 天</span>
        <span>连续达标 {today?.streakDays ?? streakDays} 天</span>
        {today && <span className="text-ink-mute">今日答题 {today.quizzesCount} / {today.dailyGoalQuizzes} · 闪卡 {today.cardsReviewedCount} / {today.dailyGoalCards}</span>}
      </div>
      <div className="grid grid-cols-7 gap-1.5 text-center text-xs">
        {['一','二','三','四','五','六','日'].map(name => <span key={name} className="text-ink-ghost">{name}</span>)}
        {days.map((day, index) => {
          const pressed = selectedId === day.id;
          const level = day.activities.length ? Math.max(1, day.record?.intensityLevel ?? 0) : 0;
          return (
            <Button key={day.id} variant="ghost" size="sm" type="button"
              style={index === 0 ? { gridColumnStart: day.weekday + 1 } : undefined}
              aria-label={day.id + (day.today ? ' 今天' : '') + '：' + (day.activities.join('，') || '无记录')}
              aria-pressed={pressed} aria-current={day.today ? 'date' : undefined}
              onClick={() => select(pressed ? null : day.id)}
              className={cn('w-full min-w-0 rounded-lg px-0 font-mono hover:bg-selection hover:text-selection-ink',
                tones[level], day.today && 'border border-action', pressed && 'ring-2 ring-focus-ring')}>
              {day.today ? '今' : day.number}
            </Button>
          );
        })}
      </div>
      <p className="text-xs text-ink-mute">选择日期查看明细。颜色深浅反映答题和闪卡投入，单独的阅读、听力或订正也会标记。</p>
      {selected && <StreakDayDetail day={selected} manual={manual}
        onOpenProfile={() => setOpenProfile(true)} onClose={() => select(null)} />}
    </section>
  );
}
