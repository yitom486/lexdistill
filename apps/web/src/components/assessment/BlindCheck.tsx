import { blindSummary } from './assessment-labels.js';
import { useState } from 'react';
import { generateId } from '@lexdistill/shared';
import { BlindReceiptSchema, type AssessmentModelRequest, type BlindState } from '@lexdistill/protocol';
import type { AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';
import { ModelPicker, useTaskModel } from '../TaskModelPicker.js';
import { Button } from '../ui/button.js';
import { ModelTaskStatus } from './ModelTaskStatus.js';

export function useBlindReview(scope: AssessmentScope) {
  const [opened, setOpened] = useState<string | null>(null);
  const { task, status, start, check } = useAssessmentTask(scope, 'blind-check', (data, input: AssessmentModelRequest) => {
    const receipt = BlindReceiptSchema.parse(data);
    if (receipt.versionId !== input.token || receipt.modelId !== input.model.modelId) throw new Error('盲答回执不符，请刷新待审列表。');
    return receipt;
  });
  const busy = task.isPending || status.isPending;
  const toggle = (id: string) => {
    if (busy) return;
    setOpened(id === opened ? null : id);
    task.reset();
    status.reset();
  };
  return { opened, toggle, busy, task, status, start, check };
}

type Review = ReturnType<typeof useBlindReview>;

function Consent({ review, versionId, busy }: { review: Review; versionId: string; busy: boolean }) {
  const model = useTaskModel();
  const { task, status, check } = review;
  const confirm = () => {
    if (!model.selection || busy) return;
    review.start({ requestId: generateId('blind'), token: versionId, consent: true, model: model.selection });
  };
  return <div className="space-y-2 rounded-xl border p-3">
    <p>仅发送本题的语种、原文、题干和选项。模型会独立作答，看不到参考答案、引文标注或解析。可能消耗额度。</p>
    <ModelPicker value={model} disabled={busy} />
    <ModelTaskStatus task={task} status={status} check={check} stopLabel="停止盲答" />
    {!busy && <div className="flex flex-wrap gap-2">
      <Button variant="ghost" onClick={() => review.toggle(versionId)}>收起</Button>
      <Button aria-label="确认发送并盲答" disabled={!model.selection || task.isSuccess ||
        (task.isError && !['failed', 'cancelled'].includes(status.data?.status ?? ''))} onClick={confirm}>确认发送并盲答</Button>
    </div>}
  </div>;
}

export function BlindCheck({ check, versionId, result, reference, busy, refresh }: {
  check: Review; versionId: string; result: BlindState | null; reference: string; busy: boolean; refresh: () => void;
}) {
  const open = check.opened === versionId;
  const retryable = !result || result.verdict === 'failed' || result.verdict === 'cancelled';
  return <div className="space-y-2">
    {result && <p role="status" className={result.verdict === 'agree' ? 'text-accent-ink' : 'text-ink-soft'}>
      {'modelId' in result && result.modelId + ' · '}{blindSummary(result, reference)}
    </p>}
    {result?.verdict === 'running' && !check.busy && <Button size="sm" variant="outline" onClick={refresh}>刷新盲答</Button>}
    {retryable && (open ? <Consent review={check} versionId={versionId} busy={busy} /> :
      <Button variant="outline" size="sm" disabled={busy} onClick={() => check.toggle(versionId)}>独立盲答</Button>)}
  </div>;
}
