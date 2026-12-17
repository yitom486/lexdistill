import { readingExcerpts } from '@lexdistill/protocol';
import type { AssessmentScope } from '../../queries/assessment.js';
import { Button } from '../ui/button.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';
import { PendingReview, useReviewQueue } from './PendingReview.js';
import { assessmentLanguage, questionKind } from './assessment-labels.js';
import type { useMaterialAnalysis } from './useMaterialAnalysis.js';

type Analysis = ReturnType<typeof useMaterialAnalysis>;

function ConfirmMaterial({ analysis }: { analysis: Analysis }) {
  const model = useTaskModel();
  const { preview, task, status, check, busy, blocked, confirm } = analysis;
  if (!preview.isSuccess) return null;
  const { language, material } = preview.data;
  const texts = readingExcerpts(material);
  const label = '确认分析并生成 ' + texts.length + ' 题';
  return <section className="space-y-3 rounded-xl bg-surface-dim p-4" aria-label="本次发送内容">
    <h4 className="font-semibold">{assessmentLanguage[language]} · 阅读细节 · {questionKind[material.type]} {texts.length} 题</h4>
    <ol className="max-h-60 space-y-3 overflow-y-auto">
      {texts.map((text, i) => <li key={i}>
        {texts.length > 1 && <span className="text-xs text-ink-muted">选段 {i + 1}</span>}
        <p className="whitespace-pre-wrap break-words font-serif leading-7">{text}</p>
      </li>)}
    </ol>
    <p className="text-sm leading-6 text-ink-muted">将发送以上原文和出题要求。来源信息与学习记录留在本机。请确认有权将原文交给所选模型处理，可能消耗额度。</p>
    <ModelPicker value={model} disabled={busy} />
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止生成" />
    {!task.isPending && <Button aria-label={label} disabled={!model.selection || blocked}
      onClick={() => confirm(model.selection)}>{label}</Button>}
  </section>;
}

export function MaterialAnalysis({ scope, analysis }: { scope: AssessmentScope; analysis: Analysis }) {
  const { pending, review, decide } = useReviewQueue(scope);
  const { preview, task } = analysis;
  const reviewed = task.isSuccess && review.isSuccess && task.data.versionIds.includes(review.data.versionId);
  return <div className="space-y-4">
    {preview.isError && <p role="alert" className="text-sm text-destructive">{preview.error.message}</p>}
    {preview.isSuccess && !task.isSuccess && <ConfirmMaterial analysis={analysis} />}
    {task.isSuccess && !reviewed && <p role="status" className="text-sm text-accent-ink">已生成 {task.data.versionIds.length} 题，请逐题核对待审核列表。</p>}
    {reviewed && <p role="status" className="text-sm text-accent-ink">
      {review.data.state === 'approved' ? '已收录，可前往题库练习。' : '已弃用此题。'}</p>}
    <PendingReview scope={scope} form={{ pending, review, decide, busy: review.isPending || analysis.busy }} />
  </div>;
}
