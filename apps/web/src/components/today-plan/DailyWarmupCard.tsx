import type { DailyStudyPlan } from '@lexdistill/learner-core';
import { isExamGoal, type LearnerProfile } from '@lexdistill/protocol';
import { findStudyGoalOption } from '../../config/learner-profile-options.js';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { useWarmupAction } from '../../queries/daily-warmup.js';
import { Zap, Pause, Shuffle } from 'lucide-react';
import { Button } from '../ui/button.js';

export function DailyWarmupCard({ plan, localProfile }: { plan: DailyStudyPlan; localProfile?: LearnerProfile }) {
  const action = useWarmupAction(plan);
  const profile = useUserProfileStore(s => localProfile ?? (s.profileLoaded ? s.profile : null));
  const session = plan.warmup;
  if (!session) return null;
  const { current, paused, minutes, history, goal } = session;
  const label = findStudyGoalOption(goal, plan.language)?.label;
  const retained = profile?.userId === plan.userId && profile.targetLanguage === plan.language &&
    (history.length > 0 || paused || session.resumed) && (profile.studyGoal !== goal ||
      session.conversation !== (profile.studyGoal === 'DAILY_CONVERSATION' || !!profile.conversationGoal));
  const latest = history.at(-1);
  const busy = action.isPending;
  const reason = current?.kind === 'conversation' ? '按日常交流目标，选出场景中合适的回应。'
    : isExamGoal(goal) ? '按备考目标，练习从短文定位信息。' : '按兴趣目标，读懂一句生活用语。';

  return (
    <section aria-label="今日短练习" aria-busy={busy} className="min-w-0 space-y-5 rounded-2xl border border-line-hairline bg-surface p-5 @min-[48rem]/work:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-ink"><Zap className="size-[18px] text-ember" />今日短练习 · <span className="font-mono text-xs font-medium text-ink-ghost">{history.length}/{minutes / 2}</span></h2>
        <div role="group" aria-label="预计练习时长" className="flex gap-0.5 rounded-lg bg-surface-dim p-1">
          {([2, 4, 6] as const).map(value => (
            <Button key={value} size="sm" aria-pressed={minutes === value} variant="ghost" className="h-7 px-2.5 aria-pressed:bg-surface aria-pressed:text-selection-ink aria-pressed:shadow-sm aria-pressed:opacity-100"
              disabled={busy || paused || value < history.length * 2 || value === minutes}
              onClick={() => action.mutate({ type: 'duration', minutes: value })}>{value} 分钟</Button>
          ))}
        </div>
      </div>
      <p className="text-xs leading-relaxed text-ink-ghost">
        {label}{session.conversation && goal !== 'DAILY_CONVERSATION' ? ' ＋ 日常交流' : ''} · 本地原创练习，不计考试成绩
      </p>
      {retained && <p className="text-sm text-ink-soft">本次短练习已开始，保留原目标和进度。明天按新目标安排。</p>}
      {latest && (
        <div role="status" className="rounded-lg bg-surface p-3 text-sm text-ink">
          <strong>{latest.correct ? '回答正确' : '再看一下'}</strong> · {latest.feedback}
          {!latest.correct && <p>参考答案　{latest.choices[latest.choice === 0 ? 1 : 0]}</p>}
        </div>
      )}
      {paused ? (
        <Button disabled={busy} onClick={() => action.mutate({ type: 'resume' })}>继续练习</Button>
      ) : current ? (
        <>
          <p className="text-xs leading-relaxed text-ink-ghost">{reason} 选择后即提交。</p>
          <p className="text-lg font-medium leading-relaxed text-ink">{current.prompt}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {([0, 1] as const).map(choice => (
              <Button key={choice} className="h-auto min-h-12 whitespace-normal rounded-xl text-left text-sm" variant="outline" disabled={busy}
                onClick={() => action.mutate({ type: 'answer', itemId: current.id, choice })}>{current.choices[choice]}</Button>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-t border-line-hairline pt-3">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => action.mutate({ type: 'replace' })}><Shuffle className="size-3.5" />换一道题</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => action.mutate({ type: 'pause' })}><Pause className="size-3.5" />暂停练习</Button>
          </div>
        </>
      ) : <p className="text-sm text-ink">短练习已完成，答对 {history.filter(item => item.correct).length} 题。</p>}
      {action.isError && <p role="alert" className="text-sm text-ink-rose-700-rose-400">{action.error.message}</p>}
    </section>
  );
}
