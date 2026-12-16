import { Flame } from 'lucide-react';
import { Button } from '../ui/button.js';
import { Progress } from '../ui/progress.js';
import { sound } from '../../utils/audio.js';

interface LearnerMonogramProps {
  collapsed: boolean;
  displayName: string;
  levelBadge: string;
  streakDays: number;
  todayGoalLabel: string;
  todayGoalPercent: number;
  onOpenProfile: () => void;
  onGoToday: () => void;
}

export function LearnerMonogram({
  collapsed,
  displayName,
  levelBadge,
  streakDays,
  todayGoalLabel,
  todayGoalPercent,
  onOpenProfile,
  onGoToday,
}: LearnerMonogramProps) {
  const monogram = displayName.trim().charAt(0).toUpperCase() || '学';

  return (
    <div className="border-t border-line-hairline p-3">
      <Button variant="ghost" className="h-auto w-full justify-start gap-3 px-1.5 py-1.5"
        aria-label="配置学员画像与每日打卡目标" title={displayName}
        onClick={() => { sound.playClick(); onOpenProfile(); }}>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-selection text-sm text-selection-ink">
          {monogram}
        </span>
        {!collapsed && (
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-sm text-ink">{displayName}</span>
            <span className="mt-0.5 flex items-center gap-1 text-xs font-normal text-ink-ghost">
              <span className="truncate">{levelBadge}</span>
              <Flame aria-hidden className="ml-auto size-3.5 shrink-0 text-ember" />{streakDays} 天
            </span>
          </span>
        )}
      </Button>
      {!collapsed && (
        <Button title="前往今日学习" aria-label={`前往今日学习，${todayGoalLabel}${todayGoalPercent}%`}
          variant="ghost" className="h-auto w-full flex-col items-stretch gap-1.5 p-1.5 font-normal"
          onClick={() => { sound.playClick(); onGoToday(); }}>
          <span className="flex justify-between text-xs text-ink-ghost">{todayGoalLabel}<span>{todayGoalPercent}%</span></span>
          <Progress aria-label={todayGoalLabel} value={todayGoalPercent} className="h-1 bg-line" indicatorClassName="bg-action" />
        </Button>
      )}
    </div>
  );
}
