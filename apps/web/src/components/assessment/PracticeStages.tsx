import { generateId } from '@lexdistill/shared';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { LEARNER_LEVELS } from '../../config/learner-profile-options.js';
import { formatCheckTime } from './reading-time.js';
import type { PracticeGroup, PracticeStage } from '@lexdistill/protocol';
import { usePracticeHistory, type AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { TransferEvidence } from './TransferEvidence.js';
import { useFocusPreview } from '../../queries/assessment-coach.js';
import { FocusPractice } from './FocusPractice.js';
import { NextPractice } from './NextPractice.js';
import { skillLabel } from './assessment-labels.js';
import { useAssessmentNavigation } from './useAssessmentNavigation.js';

const guidance: Record<PracticeStage['state'], [string,string]> = {
  unknown: ['暂无独立记录', '选新材料独立作答，交卷时如实标记是否使用帮助。'],
  collect: ['积累样本', '至少完成 3 道独立新题，再判断下一步。'],
  practice: ['需要巩固', '先核对错题的判断依据，再换同一考点的新材料。'],
  retest: ['等待复测', '最近一组达到练习目标。间隔至少 24 小时，再打开一组新材料。'],
  reproduced: ['跨天复现', '两组均达到练习目标。可以尝试更有挑战的材料。'],
};

export function PracticeStages({ scope, label }: { scope: AssessmentScope; label: (group: PracticeGroup) => string }) {
  const flow = useFocusPreview(scope);
  const query = usePracticeHistory(scope, 0);
  const nav = useAssessmentNavigation(scope);
  const level = useUserProfileStore(s => s.profileLoaded && s.profile.userId === scope.userId &&
    s.profile.targetLanguage === scope.language ? s.profile.learnerLevel : null);
  if (query.isError) return <p role="alert">读取分项记录失败。<Button variant="outline" onClick={() => void query.refetch()}>重试</Button></p>;
  if (query.isPending) return <p role="status">正在核对独立作答…</p>;
  const groups = query.data.groups.filter(g => !!g.stage);
  const target = flow.preview.data?.focus;
  const lostTarget = target && !groups.some(({ stage }) => stage?.example?.paperId === target.paperId &&
    stage.example.ordinal === target.ordinal);
  return <section className="space-y-4" aria-label="分项学习进度">
    {level && <p className="text-sm font-medium">学习档位 · {LEARNER_LEVELS.find(l => l.id === level)?.label}（自评设置或定级更新）</p>}
    <p className="text-sm leading-6 text-ink-muted">新材料只计自报独立的首答。每组至少 3 题，同卷一起算。前一组交卷至少 24 小时后再开下一组，每组答对三分之二及以上才算达标。</p>
    <p className="text-xs leading-5 text-ink-muted">导入、审核时可能已经见过原文。这里仅给练习建议，不改学习档位，也不换算考试等级。</p>
    {groups.some(g => g.stage?.example) && <p className="text-xs leading-5 text-ink-muted">
      定向练习可先在本机预览分项摘要，确认后才发送给 AI。每次选择一个分项。
    </p>}
    {groups.some(g => g.followUp?.missed) && <p className="text-xs leading-5 text-ink-muted">
      同一道首答错题只计一次，取最近一次合格的重做结果。需在上次交卷至少 24 小时后开卷并独立作答。提前重做或使用帮助会重新计时。
    </p>}
    {lostTarget && <p role="alert">当前分项已变化，请关闭旧预览后重新核对。
      <Button variant="ghost" disabled={flow.dismiss.isPending} onClick={() => flow.dismiss.mutate()}>关闭旧预览</Button>
    </p>}
    {flow.dismiss.isError && <p role="alert">未确认撤销，本机预览已关闭。未使用的授权将在 5 分钟内失效。</p>}
    {nav.open.isError && <p role="alert">{nav.open.error.message}</p>}
    {!groups.length && <p className="text-sm">还没有题库作答。完成阅读小测或题库练习后，这里会展示各考点的进度。</p>}
    {groups.some(g => g.task && g.task.kind !== 'bundled') &&
      <NextPractice key={JSON.stringify([scope.userId,scope.language])} scope={scope} />}
    <ul className="divide-y divide-line">
      {groups.map(g => {
        const stage = g.stage!;
        const { recent, earlier, example, latestAt } = stage;
        const follow = g.followUp;
        const transfer = g.transfer;
        const sameExample = transfer?.example?.paperId === example?.paperId &&
          transfer?.example?.ordinal === example?.ordinal;
        const next = follow?.next;
        const bundled = g.task?.kind === 'bundled';
        const [title, tip] = guidance[stage.state];
        return <li className="space-y-2 py-4" key={JSON.stringify([g.skillId, g.task])}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="break-all text-sm font-semibold">{skillLabel(g.skillId)}</h4>
            <span className="text-sm font-medium text-accent-ink">{title}</span>
          </div>
          <p className="text-xs text-ink-muted">{label(g)}{latestAt && ' · 最近独立作答 ' + latestAt.slice(0,10) + ' UTC'}</p>
          <p className="text-sm">独立新材料 {g.conditions!.soloNew.total} 题
            {recent.total > 0 && ' · 新材料最近答对 ' + recent.correct + '/' + recent.total}
            {earlier && ' · 早前答对 ' + earlier.correct + '/' + earlier.total}</p>
          {g.retention && g.conditions!.soloNew.correct > 0 && <p className="text-xs leading-5 text-ink-muted">
            首答正确 {g.conditions!.soloNew.correct} 道 · 间隔至少 24 小时后独立复测仍对 {g.retention.correct} 道
            {' · '}转错 {g.retention.total - g.retention.correct} 道 · 未复测 {g.conditions!.soloNew.correct - g.retention.total} 道
          </p>}
          {transfer && <TransferEvidence result={transfer} go={nav.go} />}
          {(!transfer || transfer.state === 'met' || follow?.lastMissAt) &&
          <p className="text-sm text-ink-soft">{stage.state === 'reproduced' && follow?.lastMissAt
            ? '两组新材料都已达标，重做时仍有错题。可以先核对判断依据。' : tip}</p>}
          {follow && follow.missed > 0 && <div className="space-y-2 rounded-lg bg-surface-dim p-3 text-sm">
            <p>首答错题 {follow.missed} 道 · 跨日独立重做 {follow.tested} 道</p>
            <p>已答对 {follow.corrected} 道 · 仍错 {follow.tested - follow.corrected} 道 · 待复测 {follow.missed - follow.tested} 道</p>
            {next && <>
              <p className="text-xs text-ink-muted">最早可计入复测的开卷时间为 {formatCheckTime(next.eligibleAt)}。</p>
              <Button size="sm" variant="outline" disabled={nav.open.isPending} onClick={() =>
                bundled ? nav.check(next.paperId) : nav.start({ mode: 'practice', requestId: generateId('retry'), origins: [next.originId] })}>
                {bundled ? '重做原卷' : '重练原题'}
              </Button>
            </>}
          </div>}
          {example && !sameExample && <Button size="sm" variant="outline" onClick={() => nav.go(example.paperId, example.ordinal)}>
            {recent.correct < recent.total ? '核对最近错题' : '查看原题'}</Button>}
          {example && <FocusPractice scope={scope} target={example} flow={flow} review={() => nav.go(null)} />}
        </li>;
      })}
    </ul>
  </section>;
}
