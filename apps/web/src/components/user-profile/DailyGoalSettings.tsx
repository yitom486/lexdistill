import { Flame, BookOpen, Sliders } from 'lucide-react';
import { Badge } from '../ui/badge.js';
import { Slider } from '../ui/slider.js';
import type { JlptLevel } from '@lexdistill/protocol';

interface DailyGoalSettingsProps {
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
  dailyGoalQuizzes,
  setDailyGoalQuizzes,
  dailyGoalCards,
  setDailyGoalCards,
  dailyGoalNewWords,
  setDailyGoalNewWords,
  wordLevels,
  setWordLevels,
}: DailyGoalSettingsProps) {
  return (
          <div className="p-4 rounded-2xl border border-line-amber-900o10-amber-500o20 bg-wash-amber-50o50-amber-950o15 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Flame className="w-4 h-4 text-tone-amber-500" />
                <span className="text-xs font-bold text-ink">
                  每日打卡要求与连胜门槛
                </span>
              </div>
              <Badge variant="amber" className="text-[10px]">
                双标达成即打卡
              </Badge>
            </div>

            {/* 客观题目数滑块 */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs">
                <span className="text-ink-faint flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-tone-amber-500" />
                  每日自适应测试做题数
                </span>
                <span className="font-mono font-bold text-accent-ink bg-surface px-2 py-0.5 rounded border border-tone-amber-500o20 text-xs">
                  {dailyGoalQuizzes} 道
                </span>
              </div>
              <Slider
                value={[dailyGoalQuizzes]}
                min={1}
                max={20}
                step={1}
                onValueChange={(val) => {
                  const num = Array.isArray(val) ? val[0] : typeof val === 'number' ? val : undefined;
                  if (typeof num === 'number') {
                    setDailyGoalQuizzes(num);
                  }
                }}
              />
            </div>

            {/* 记忆卡片复习数滑块 */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs">
                <span className="text-ink-faint flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-tone-amber-500" />
                  每日 FSRS 闪卡复习量
                </span>
                <span className="font-mono font-bold text-accent-ink bg-surface px-2 py-0.5 rounded border border-tone-amber-500o20 text-xs">
                  {dailyGoalCards} 张
                </span>
              </div>
              <Slider
                value={[dailyGoalCards]}
                min={5}
                max={50}
                step={5}
                onValueChange={(val) => {
                  const num = Array.isArray(val) ? val[0] : typeof val === 'number' ? val : undefined;
                  if (typeof num === 'number') {
                    setDailyGoalCards(num);
                  }
                }}
              />
            </div>

            {/* 每日新词数滑块 */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs">
                <span className="text-ink-faint flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-tone-amber-500" />
                  每日新词抽取量（0 = 只复习不推新词）
                </span>
                <span className="font-mono font-bold text-accent-ink bg-surface px-2 py-0.5 rounded border border-tone-amber-500o20 text-xs">
                  {dailyGoalNewWords} 词
                </span>
              </div>
              <Slider
                value={[dailyGoalNewWords]}
                min={0}
                max={30}
                step={1}
                onValueChange={(val) => {
                  const num = Array.isArray(val) ? val[0] : typeof val === 'number' ? val : undefined;
                  if (typeof num === 'number') {
                    setDailyGoalNewWords(num);
                  }
                }}
              />
            </div>

            {/* 词类型多选：空 = 按词汇门自动定级 */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs">
                <span className="text-ink-faint flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-tone-amber-500" />
                  生词等级范围（不选 = 按掌握率自动解锁）
                </span>
                {wordLevels !== null && (
                  <button type="button" onClick={() => setWordLevels(null)} className="text-[11px] text-accent-ink hover:underline">
                    恢复自动
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="生词等级范围">
                {(['N5', 'N4', 'N3', 'N2', 'N1'] as const).map(level => {
                  const selected = wordLevels?.includes(level) ?? false;
                  return (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        const current = wordLevels ?? [];
                        const next = current.includes(level) ? current.filter(item => item !== level) : [...current, level];
                        setWordLevels(next.length > 0 ? next : null);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${selected ? 'border-tone-amber-500 bg-tone-amber-500o20 text-ink' : 'border-line text-ink-ghost hover:text-ink'}`}
                    >
                      {level}
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="text-[11px] text-ink-ghost leading-relaxed">
              💡 达成上述两个指标即可点亮今日连胜；若状态极佳完成度超过 150%，将激活金色
              <strong className="text-accent-ink mx-1">「超额连刷」</strong>
              高光足迹！
            </p>
          </div>
  );
}
