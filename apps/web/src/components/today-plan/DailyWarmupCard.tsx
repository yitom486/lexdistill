import type { DailyStudyPlan } from '@lexdistill/learner-core';
import { isExamGoal } from '@lexdistill/protocol';
import { findStudyGoalOption } from '../../config/learner-profile-options.js';
import { useWarmupAction } from '../../queries/daily-warmup.js';
import { Button } from '../ui/button.js';

export function DailyWarmupCard({ plan }: { plan: DailyStudyPlan }) {
  const action = useWarmupAction(plan);
  const session = plan.warmup;
  if (!session) return null;
  const { current, paused, minutes, history, goal } = session;
  const label = findStudyGoalOption(goal, plan.language)?.label;
  const latest = history.at(-1);
  const busy = action.isPending;
  const reason = current?.kind === 'conversation' ? '按日常交流目标，选出场景中合适的回应。'
    : isExamGoal(goal) ? '按备考目标，练习从短文定位信息。' : '按兴趣目标，读懂一句生活用语。';

  return (
    <section aria-label="今日短练习" aria-busy={busy} className="surface-card space-y-3 rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">今日短练习 · {history.length}/{minutes / 2}</h2>
        <div role="group" aria-label="预计练习时长" className="flex gap-1">
          {([2, 4, 6] as const).map(value => (
            <Button key={value} size="sm" aria-pressed={minutes === value} variant={minutes === value ? 'amber' : 'ghost'}
              disabled={busy || paused || value < history.length * 2 || value === minutes}
              onClick={() => action.mutate({ type: 'duration', minutes: value })}>{value} 分钟</Button>
          ))}
        </div>
      </div>
      <p className="text-xs text-ink-muted">
        {label}{session.conversation && goal !== 'DAILY_CONVERSATION' ? ' ＋ 日常交流' : ''} · 本地原创练习，不计考试成绩
      </p>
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
          <p className="text-xs text-ink-muted">{reason} 选择后即提交。</p>
          <p className="text-sm font-medium leading-relaxed text-ink">{current.prompt}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {([0, 1] as const).map(choice => (
              <Button key={choice} className="h-auto min-h-10 whitespace-normal text-left" variant="outline" disabled={busy}
                onClick={() => action.mutate({ type: 'answer', itemId: current.id, choice })}>{current.choices[choice]}</Button>
            ))}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => action.mutate({ type: 'replace' })}>换一道题</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => action.mutate({ type: 'pause' })}>暂停练习</Button>
          </div>
        </>
      ) : <p className="text-sm text-ink">短练习已完成，答对 {history.filter(item => item.correct).length} 题。</p>}
      {action.isError && <p role="alert" className="text-sm text-ink-rose-700-rose-400">{action.error.message}</p>}
    </section>
  );
}
