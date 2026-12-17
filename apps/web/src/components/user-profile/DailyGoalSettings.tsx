import { Flame } from 'lucide-react';
import { JLPT_ORDER, type TargetLanguage } from '@lexdistill/learner-core';
import type { JlptLevel } from '@lexdistill/protocol';
import { Badge } from '../ui/badge.js';
import { Button } from '../ui/button.js';
import { Slider } from '../ui/slider.js';

interface DailyGoalSettingsProps {
  language: TargetLanguage;
  dailyGoalQuizzes: number;
  setDailyGoalQuizzes: (value: number) => void;
  dailyGoalCards: number;
  setDailyGoalCards: (value: number) => void;
  dailyGoalNewWords: number;
  setDailyGoalNewWords: (value: number) => void;
  wordLevels: JlptLevel[] | null;
  setWordLevels: (value: JlptLevel[] | null) => void;
}

export function DailyGoalSettings({
  language,
  dailyGoalQuizzes,
  setDailyGoalQuizzes,
  dailyGoalCards,
  setDailyGoalCards,
  dailyGoalNewWords,
  setDailyGoalNewWords,
  wordLevels,
  setWordLevels,
}: DailyGoalSettingsProps) {
  const goals = [
    { label: '每日答题目标', value: dailyGoalQuizzes, unit: '道', min: 1, max: 100, set: setDailyGoalQuizzes },
    { label: '每日闪卡复习量', value: dailyGoalCards, unit: '张', min: 1, max: 200, set: setDailyGoalCards },
    { label: '每日新词目标', value: dailyGoalNewWords, unit: '词', min: 0, max: 50, set: setDailyGoalNewWords },
  ];
  return (
    <div className="space-y-4 rounded-2xl border border-line-amber-900o10-amber-500o20 bg-wash-amber-50o50-amber-950o15 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-bold text-ink">
          <Flame className="size-4 text-tone-amber-500" />每日目标
        </span>
        <Badge variant="amber" className="text-[10px]">答题和复习都达标后打卡</Badge>
      </div>
      {goals.map(({ label, value, unit, min, max, set }) => (
        <div className="space-y-1.5" key={label}>
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-faint">{label}</span>
            <span className="rounded border border-tone-amber-500o20 bg-surface px-2 py-0.5 font-mono font-bold text-accent-ink">
              {value === 0 ? '只复习' : `${value} ${unit}`}
            </span>
          </div>
          <Slider aria-label={label} value={[value]} min={min} max={max} step={1}
            onValueChange={next => {
              const n = Array.isArray(next) ? next[0] : next;
              if (typeof n === 'number') set(n);
            }}
          />
        </div>
      ))}
      <p className="text-xs leading-relaxed text-ink-ghost">
        每日新词目标是生词精学默认抽取的数量。设为 0 时默认只复习。课程单元按指定词表学习。
      </p>
      {language === 'ja' && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-ink-faint">日语生词等级（仅筛选已解锁的词）</span>
            <Button type="button" size="sm" variant="link" disabled={wordLevels === null} onClick={() => setWordLevels(null)}>
              恢复自动
            </Button>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="生词等级范围">
            {JLPT_ORDER.map(level => {
              const current = wordLevels ?? [];
              const selected = current.includes(level);
              return (
                <Button key={level} type="button" size="sm" variant={selected ? 'amber' : 'outline'}
                  aria-pressed={selected}
                  onClick={() => {
                    const next = selected ? current.filter(item => item !== level) : [...current, level];
                    setWordLevels(next.length ? next : null);
                  }}
                >
                  {level}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
