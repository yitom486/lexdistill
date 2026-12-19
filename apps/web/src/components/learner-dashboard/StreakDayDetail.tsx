import { Button } from '../ui/button.js';
import type { HistoryDay } from './activity-calendar.js';
import type { useManualActivity } from '../../queries/activity-history.js';

interface Props {
  day: HistoryDay;
  manual: ReturnType<typeof useManualActivity> | undefined;
  onOpenProfile: (() => void) | undefined;
  onClose: () => void;
}

export function StreakDayDetail({ day, manual, onOpenProfile, onClose }: Props) {
  return (
    <section className="space-y-3 rounded-xl bg-surface-dim p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div role="status" aria-label={day.id + '学习战报'} className="min-w-0 space-y-1">
          <p className="font-semibold text-ink">
            {day.today && '今天 · '}{day.id}
            {day.record?.isGoalCompleted && <span className="ml-3 text-selection-ink">达成目标</span>}
          </p>
          <p className="leading-6 text-ink-mute">{day.activities.join(' · ') || '当日暂未记录学习足迹'}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
      </div>
      {day.today && manual && <>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-ink-mute">手动补记已完成的练习</span>
          <Button variant="outline" size="sm" disabled={manual.pending} onClick={() => manual.record('quizzes', day.id, day.record?.quizzesCount ?? 0)}>答题+1</Button>
          <Button variant="outline" size="sm" disabled={manual.pending} onClick={() => manual.record('cards', day.id, day.record?.cardsReviewedCount ?? 0)}>卡片+1</Button>
          {onOpenProfile && <Button variant="ghost" size="sm" onClick={onOpenProfile}>目标设置</Button>}
        </div>
        {manual.pending && <p role="status">正在核对今日记录…</p>}
        {manual.error && <p role="alert">{manual.error}</p>}
      </>}
    </section>
  );
}
