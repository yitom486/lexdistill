import { useState } from 'react';
import { generateId } from '@lexdistill/shared';
import { CoachResultSchema, type AssessmentPaper, type CoachRequest, type ReadingCoachContext } from '@lexdistill/protocol';
import { useUserProfileStore } from '../../stores/useUserProfileStore.js';
import { useCoachPreview } from '../../queries/assessment-coach.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';
import { Button } from '../ui/button.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { FirstReadingBreakdown } from './FirstReadingBreakdown.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';

export const factNames = {
  round: '本次交卷', first: '自报独立首答', repeat: '独立重做', assisted: '借助帮助', unknown: '条件未确认',
  familiar: '熟悉材料', delayedNew: '跨日新材料', delayedSame: '跨日同题',
};
const conditions = { 'declared-solo': '独立作答', assisted: '借助帮助', unknown: '条件未确认' };

export function CoachPanel({ paper }: { paper: AssessmentPaper }) {
  const goal = useUserProfileStore(s => s.profile.studyGoal);
  if (paper.status !== 'submitted' || paper.mode !== 'check' || paper.language !== 'en' ||
    !paper.items.some(item => item.state === 'approved')) return null;
  return <CoachConsent key={JSON.stringify([paper.id, goal, paper.items.map(item => item.state)])} paper={paper} />;
}

function CoachConsent({ paper }: { paper: AssessmentPaper }) {
  const { preview, dismiss } = useCoachPreview(paper, paper.id);
  return <section className="surface-card space-y-4 rounded-2xl p-5" aria-label="个性化复盘">
    <h3 className="text-lg font-semibold">为下一次独立判断做准备</h3>
    {!preview.isSuccess && <div className="space-y-3">
      <p className="text-sm leading-6 text-ink-muted">可选的 AI 复盘。先在本机查看学情摘要，确认后仅用于这一次建议。答题和评分都已在本机完成。</p>
      <Button variant="outline" disabled={preview.isPending} onClick={() => { dismiss.reset(); preview.mutate(); }}>
        {preview.isPending ? '正在核对本机证据…' : '预览助教学情'}
      </Button>
      {preview.isError && <p role="alert" className="text-sm text-destructive">{preview.error.message}</p>}
      {dismiss.isError && <p role="alert" className="text-sm text-destructive">本页已收起。网关未确认撤销，未使用的预览会在 5 分钟后失效。</p>}
    </div>}
    {preview.isSuccess && <ConsentDetails paper={paper} token={preview.data.token} context={preview.data.context}
      closing={dismiss.isPending} close={() => dismiss.mutate()} />}
  </section>;
}

function ConsentDetails({ paper, token, context, close, closing }: {
  paper: AssessmentPaper; token: string; context: ReadingCoachContext; close: () => void; closing: boolean;
}) {
  const [raw, setRaw] = useState(false);
  const model = useTaskModel();
  const { start, status, task, check } = useAssessmentTask(paper, 'coach', (raw: unknown) => CoachResultSchema.parse(raw));
  const send = () => {
    if (!model.selection) return;
    const input: CoachRequest = {
      requestId: generateId('coach'), token, paperId: paper.id, consent: true, model: model.selection,
    };
    start(input);
  };
  return <div className="space-y-4 text-sm leading-6">
    <div className="space-y-2 rounded-xl bg-surface-dim p-4">
      <h4 className="font-semibold">本轮发送的学习数据</h4>
      <p className="text-ink-soft">英语阅读 · 辨别反驳与信息不足 · 学习目标 {context.goal} · 本卷{conditions[context.assistance]}</p>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        {context.evidence.map(e => <div key={e.key} className="flex justify-between gap-2">
          <dt className="text-ink-muted">{factNames[e.key]}</dt><dd className="tabular-nums">{e.correct} / {e.total} 题正确</dd>
        </div>)}
      </dl>
      {context.breakdown && <FirstReadingBreakdown data={context.breakdown} />}
      <Button size="sm" variant="ghost" aria-expanded={raw} onClick={() => setRaw(!raw)}>{raw ? '收起字段' : '查看原始字段'}</Button>
      {raw && <pre aria-label="本轮学习数据" className="overflow-x-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(context, null, 2)}</pre>}
    </div>
    {task.isIdle && <>
      <p className="text-ink-muted">使用独立的临时会话。不会附带姓名、账号、题目和原答。预览有效期 5 分钟，发送可能消耗额度。停止能中断本轮，已发送的数据无法收回。</p>
      <ModelPicker value={model} disabled={closing} />
    </>}
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止并弃用建议" />
    {task.isSuccess && <div className="space-y-2 break-words border-l-2 border-line-accent pl-4">
      <p className="font-medium text-accent-ink">AI 建议 · {task.variables.model.modelId}</p>
      <p>{task.data.method}</p>
      <p>{task.data.nextExercise}</p>
      <p className="text-xs text-ink-muted">参考了 {task.data.evidenceKeys.map(k => factNames[k]).join('、')}。建议不影响评分。建议正文只在本页显示，离开后学习库仅保留生成回执。</p>
    </div>}
    <div className="flex flex-wrap justify-end gap-2">
      {!task.isPending && <Button variant="ghost" disabled={closing} onClick={close}>
        {task.isSuccess ? '收起本次建议' : '关闭预览'}</Button>}
      {task.isIdle && <Button aria-label="仅本次发送并获取建议" disabled={closing || !model.selection} onClick={send}>仅本次发送并获取建议</Button>}
    </div>
  </div>;
}
